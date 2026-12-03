// Seeds the large read-only dataset perf.spec.ts measures. Test-only: it writes
// straight through the backend's Prisma client, into a separate organization so
// the demo workspace keeps its three-client story.
//
// Run with: node --import tsx scripts/seed-perf.ts   (cwd: backend/)
//
// 52 clients x 90 days of Shopify daily totals and Meta day metrics, with flat
// day-over-day values so no client breaches a rule and the overview shows a
// plain large portfolio.
import { prisma } from '../../backend/src/prisma.js';
import { hashPassword } from '../../backend/src/auth.js';
import {
  demoOrganizationId,
  perfAccount,
  perfClientCount,
  perfMetricDays,
  perfOrganizationName,
} from '../support/env.mjs';

const ATTRIBUTION_KEY = 'purchase:7d-click:1d-view:impression-time';
const PERF_ORG_ID = 'org-e2e-perf';

const moneyScale = 6;
const toScaled = (value, scale) => BigInt(Math.round(value * 10 ** scale)).toString();

/** `days` closed UTC days ending yesterday, newest last. */
function closedDays(days, now = new Date()) {
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const out = [];
  for (let i = days; i >= 1; i -= 1) {
    const start = new Date(todayUtc - i * 86_400_000);
    out.push({
      date: start.toISOString().slice(0, 10),
      periodStart: start,
      periodEnd: new Date(start.getTime() + 86_400_000),
    });
  }
  return out;
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed performance data in production');

  const passwordHash = await hashPassword(perfAccount.password);
  const organization = await prisma.organization.upsert({
    where: { id: PERF_ORG_ID },
    create: { id: PERF_ORG_ID, name: perfOrganizationName },
    update: { name: perfOrganizationName },
  });

  const owner = await prisma.user.upsert({
    where: { email: perfAccount.email },
    create: { email: perfAccount.email, passwordHash, role: 'USER' },
    update: { passwordHash, role: 'USER' },
  });
  await prisma.organizationMembership.upsert({
    where: { userId_organizationId: { userId: owner.id, organizationId: organization.id } },
    create: { userId: owner.id, organizationId: organization.id, role: 'OWNER' },
    update: { role: 'OWNER' },
  });

  const days = closedDays(perfMetricDays);
  const clients = [];

  for (let index = 1; index <= perfClientCount; index += 1) {
    const label = String(index).padStart(2, '0');
    const name = `Perf Client ${label}`;

    const client = await prisma.client.upsert({
      where: { id: `perf-client-${label}` },
      create: { id: `perf-client-${label}`, name, reportingTimezone: 'UTC', organizationId: organization.id },
      update: { name, reportingTimezone: 'UTC' },
    });
    const shopify = await prisma.integration.upsert({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: `perf-${label}.myshopify.com` } },
      create: {
        id: `perf-shopify-${label}`,
        clientId: client.id,
        platform: 'shopify',
        sourceAccountId: `perf-${label}.myshopify.com`,
        sourceTimezone: 'UTC',
        currency: 'USD',
      },
      update: { clientId: client.id, enabled: true },
    });
    const meta = await prisma.integration.upsert({
      where: { platform_sourceAccountId: { platform: 'meta_ads', sourceAccountId: `act_perf${label}` } },
      create: {
        id: `perf-meta-${label}`,
        clientId: client.id,
        platform: 'meta_ads',
        sourceAccountId: `act_perf${label}`,
        sourceTimezone: 'UTC',
        currency: 'USD',
      },
      update: { clientId: client.id, enabled: true },
    });
    clients.push({ label, client, shopify, meta });
  }

  // Stable, mildly varied baseline per client so the portfolio has a spread.
  const rows = [];
  for (const { label, client, shopify, meta } of clients) {
    const seed = Number(label);
    const ordersPerDay = 6 + (seed % 7);
    const aov = 62 + (seed % 11) * 4;
    const mer = 2.4 + (seed % 13) * 0.11; // always above the 2.0x floor
    const revenuePerDay = ordersPerDay * aov;
    const spendPerDay = revenuePerDay / mer;
    const impressionsPerDay = 9000 + seed * 120;
    const clicksPerDay = Math.round(impressionsPerDay * 0.014);
    const cpa = spendPerDay / ordersPerDay; // below the $35 ceiling

    for (const day of days) {
      const suffix = `${label}-${day.date}`;
      rows.push(
        {
          id: `perf-m-shopify-net-${suffix}`,
          integrationId: shopify.id,
          metricKey: 'net_sales',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: 'none',
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(toScaled(revenuePerDay, moneyScale)),
          scale: moneyScale,
          unit: 'money',
          currency: 'USD',
          isMock: false,
        },
        {
          id: `perf-m-shopify-orders-${suffix}`,
          integrationId: shopify.id,
          metricKey: 'orders',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: 'none',
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(ordersPerDay),
          scale: 0,
          unit: 'count',
          currency: '',
          isMock: false,
        },
        {
          id: `perf-m-shopify-sessions-${suffix}`,
          integrationId: shopify.id,
          metricKey: 'sessions',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: 'none',
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(clicksPerDay * 6),
          scale: 0,
          unit: 'count',
          currency: '',
          isMock: false,
        },
        {
          id: `perf-m-meta-spend-${suffix}`,
          integrationId: meta.id,
          metricKey: 'ad_spend',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: 'none',
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(toScaled(spendPerDay, moneyScale)),
          scale: moneyScale,
          unit: 'money',
          currency: 'USD',
          isMock: false,
        },
        {
          id: `perf-m-meta-impressions-${suffix}`,
          integrationId: meta.id,
          metricKey: 'impressions',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: 'none',
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(impressionsPerDay),
          scale: 0,
          unit: 'count',
          currency: '',
          isMock: false,
        },
        {
          id: `perf-m-meta-clicks-${suffix}`,
          integrationId: meta.id,
          metricKey: 'clicks',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: 'none',
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(clicksPerDay),
          scale: 0,
          unit: 'count',
          currency: '',
          isMock: false,
        },
        {
          id: `perf-m-meta-conversions-${suffix}`,
          integrationId: meta.id,
          metricKey: 'conversions',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: ATTRIBUTION_KEY,
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(toScaled(spendPerDay / cpa, moneyScale)),
          scale: moneyScale,
          unit: 'count',
          currency: '',
          isMock: false,
        },
        {
          id: `perf-m-meta-value-${suffix}`,
          integrationId: meta.id,
          metricKey: 'conversion_value',
          granularity: 'day',
          sourceKey: `day:${day.date}`,
          attributionKey: ATTRIBUTION_KEY,
          periodStart: day.periodStart,
          periodEnd: day.periodEnd,
          valueScaled: BigInt(toScaled(revenuePerDay, moneyScale)),
          scale: moneyScale,
          unit: 'money',
          currency: 'USD',
          isMock: false,
        },
      );
    }
  }

  // Deterministic ids, so a rerun on a reused database replaces its own rows.
  const integrationIds = clients.flatMap(({ shopify, meta }) => [shopify.id, meta.id]);
  await prisma.metric.deleteMany({ where: { integrationId: { in: integrationIds } } });

  const BATCH = 5000;
  for (let i = 0; i < rows.length; i += BATCH) {
    await prisma.metric.createMany({ data: rows.slice(i, i + BATCH) });
  }

  console.log(
    `[e2e] Perf dataset: ${perfClientCount} clients, ${perfMetricDays} days, ${rows.length} metric rows in "${organization.name}" (demo org "${demoOrganizationId}" untouched)`,
  );
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
