import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'client-overview.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
after(async () => {
  await server.stop();
  await prisma.$disconnect();
});

async function request(query: string, userId: string | null = null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  assert.equal(response.body.kind, 'single');
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult)) as typeof response.body.singleResult;
}
function noErrors(result: Awaited<ReturnType<typeof request>>) { assert.equal(result.errors, undefined); }
function denied(result: Awaited<ReturnType<typeof request>>) { assert.ok(result.errors?.length); }

await prisma.user.createMany({ data: [
  { id: 'owner-a', email: 'owner-a@example.test', passwordHash: 'x' },
  { id: 'analyst-a', email: 'analyst-a@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
] });
await prisma.organization.createMany({ data: [
  { id: 'org-a', name: 'Org A' },
  { id: 'org-b', name: 'Org B' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'Client A', reportingTimezone: 'America/New_York' },
  { id: 'client-b', organizationId: 'org-b', name: 'Client B', reportingTimezone: 'UTC' },
  { id: 'client-zero', organizationId: 'org-a', name: 'Client Zero', reportingTimezone: 'UTC' },
  { id: 'client-mixed', organizationId: 'org-a', name: 'Client Mixed', reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'client-a' } });

await prisma.integration.createMany({ data: [
  { id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act_a', sourceTimezone: 'America/New_York', currency: 'USD', enabled: true },
  { id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'shop-a.myshopify.com', sourceTimezone: 'America/New_York', currency: 'USD', enabled: true },
  { id: 'disabled-shop', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'disabled.myshopify.com', sourceTimezone: 'America/New_York', currency: 'USD', enabled: false },
  { id: 'meta-b', clientId: 'client-b', platform: 'meta_ads', sourceAccountId: 'act_b', sourceTimezone: 'UTC', currency: 'USD', enabled: true },
  { id: 'mixed-meta', clientId: 'client-mixed', platform: 'meta_ads', sourceAccountId: 'act_mixed', sourceTimezone: 'UTC', currency: 'EUR', enabled: true },
  { id: 'mixed-shop', clientId: 'client-mixed', platform: 'shopify', sourceAccountId: 'mixed.myshopify.com', sourceTimezone: 'UTC', currency: 'USD', enabled: true },
] });

let metricSeq = 1;
async function insertMetric(m: {
  integrationId: string;
  metricKey: string;
  granularity?: string;
  sourceKey: string;
  periodStart: Date | string;
  valueScaled: bigint;
  scale?: number;
  currency?: string;
  attributionKey?: string;
  isMock?: boolean;
}) {
  const periodStart = typeof m.periodStart === 'string' ? new Date(m.periodStart) : m.periodStart;
  await prisma.metric.create({
    data: {
      id: 'm-' + metricSeq++,
      integrationId: m.integrationId,
      metricKey: m.metricKey,
      granularity: m.granularity ?? 'day',
      sourceKey: m.sourceKey,
      periodStart,
      valueScaled: m.valueScaled,
      scale: m.scale ?? 6,
      unit: 'money',
      currency: m.currency ?? 'USD',
      attributionKey: m.attributionKey ?? (['conversions', 'conversion_value'].includes(m.metricKey) ? 'purchase:7d-click:1d-view:impression-time' : 'none'),
      isMock: m.isMock ?? false,
    },
  });
}

const CLIENTS_OVERVIEW_QUERY = `query($from: String!, $to: String!) {
  clientsOverview(from: $from, to: $to) {
    clientId currency mixedCurrency isMock hasShopify hasMeta lastDataAt
    totals { spend revenue orders metaRevenue metaConversions impressions clicks sessions mer blendedCpa aov metaRoas ctr cpm conversionRate emailRevenue emailOrders }
    previousTotals { spend revenue orders metaRevenue metaConversions impressions clicks sessions mer blendedCpa aov metaRoas ctr cpm conversionRate emailRevenue emailOrders }
  }
}`;

const OVERVIEW_QUERY = `query($clientId: ID!, $from: String!, $to: String!) {
  clientOverview(clientId: $clientId, from: $from, to: $to) {
    clientId from to currency mixedCurrency isMock hasShopify hasMeta hasEmail
    days { date spend metaRevenue metaConversions impressions clicks revenue orders sessions emailRevenue emailOrders emailSends }
    emailCampaigns { date name activityId }
    totals { spend revenue orders metaRevenue metaConversions impressions clicks sessions mer blendedCpa aov metaRoas ctr cpm conversionRate emailRevenue emailOrders }
    previousTotals { spend revenue orders metaRevenue metaConversions impressions clicks sessions mer blendedCpa aov metaRoas ctr cpm conversionRate emailRevenue emailOrders }
    channels { integrationId platform sourceAccountId spend revenue orders lastDataAt }
  }
}`;

test('scoping: cross-organization access is forbidden and unauthenticated callers are rejected', async () => {
  // owner-a cannot query client-b (owned by org-b)
  const forbiddenResult = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-b', from: '2026-06-01', to: '2026-06-02' });
  denied(forbiddenResult);
  assert.equal(forbiddenResult.errors?.[0]?.extensions?.code, 'FORBIDDEN');

  // unassigned analyst cannot query client-zero
  const analystForbidden = await request(OVERVIEW_QUERY, 'analyst-a', { clientId: 'client-zero', from: '2026-06-01', to: '2026-06-02' });
  denied(analystForbidden);
  assert.equal(analystForbidden.errors?.[0]?.extensions?.code, 'FORBIDDEN');

  // assigned analyst can query client-a
  const analystOk = await request(OVERVIEW_QUERY, 'analyst-a', { clientId: 'client-a', from: '2026-06-01', to: '2026-06-02' });
  noErrors(analystOk);

  // unauthenticated caller fails
  const unauth = await request(OVERVIEW_QUERY, null, { clientId: 'client-a', from: '2026-06-01', to: '2026-06-02' });
  denied(unauth);
  assert.equal(unauth.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
});

test('validation: rejects non-YYYY-MM-DD dates, inverted ranges, invalid calendar dates, and > 366 days', async () => {
  const badFormat = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-6-1', to: '2026-06-02' });
  denied(badFormat);
  assert.equal(badFormat.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const inverted = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-05', to: '2026-06-01' });
  denied(inverted);
  assert.equal(inverted.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const invalidDate = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-02-31', to: '2026-03-01' });
  denied(invalidDate);
  assert.equal(invalidDate.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const tooLong = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2025-01-01', to: '2026-02-01' });
  denied(tooLong);
  assert.equal(tooLong.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
});

test('zero-filled days and derived ratios return null on zero denominators', async () => {
  const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-zero', from: '2026-05-01', to: '2026-05-03' });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;
  assert.equal(data.clientId, 'client-zero');
  assert.equal(data.from, '2026-05-01');
  assert.equal(data.to, '2026-05-03');
  assert.equal(data.hasShopify, false);
  assert.equal(data.hasMeta, false);
  assert.equal(data.isMock, false);
  assert.equal(data.currency, null);
  assert.equal(data.mixedCurrency, false);
  assert.equal(data.days.length, 3);
  assert.deepEqual(data.days.map((d: any) => d.date), ['2026-05-01', '2026-05-02', '2026-05-03']);

  for (const day of data.days) {
    assert.equal(day.spend, 0);
    assert.equal(day.metaRevenue, 0);
    assert.equal(day.metaConversions, 0);
    assert.equal(day.impressions, 0);
    assert.equal(day.clicks, 0);
    assert.equal(day.revenue, 0);
    assert.equal(day.orders, 0);
    assert.equal(day.sessions, null);
  }

  assert.equal(data.totals.spend, 0);
  assert.equal(data.totals.revenue, 0);
  assert.equal(data.totals.orders, 0);
  assert.equal(data.totals.sessions, null);
  assert.equal(data.totals.mer, null);
  assert.equal(data.totals.blendedCpa, null);
  assert.equal(data.totals.aov, null);
  assert.equal(data.totals.metaRoas, null);
  assert.equal(data.totals.ctr, null);
  assert.equal(data.totals.cpm, null);
  assert.equal(data.totals.conversionRate, null);

  assert.equal(data.previousTotals.spend, 0);
  assert.equal(data.previousTotals.revenue, 0);
  assert.equal(data.previousTotals.mer, null);
  assert.deepEqual(data.channels, []);
});

test('disabled integrations are excluded from days, totals, and channels', async () => {
  await insertMetric({
    integrationId: 'disabled-shop',
    metricKey: 'net_sales',
    sourceKey: 'day:2026-06-01',
    periodStart: '2026-06-01T04:00:00Z',
    valueScaled: 5000_000000n, // $5000
    scale: 6,
  });

  const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-01', to: '2026-06-01' });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;
  assert.equal(data.totals.revenue, 0);
  assert.ok(!data.channels.some((c: any) => c.integrationId === 'disabled-shop'));
});

test('totals, derived ratios, and channel summaries compute accurately with non-zero denominators', async () => {
  // Meta daily data for 2026-06-01
  await insertMetric({ integrationId: 'meta-a', metricKey: 'ad_spend', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 100_000000n, scale: 6 });
  await insertMetric({ integrationId: 'meta-a', metricKey: 'impressions', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 2000n, scale: 0, unit: 'count' });
  await insertMetric({ integrationId: 'meta-a', metricKey: 'clicks', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 50n, scale: 0, unit: 'count' });
  await insertMetric({ integrationId: 'meta-a', metricKey: 'conversion_value', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 300_000000n, scale: 6 });
  await insertMetric({ integrationId: 'meta-a', metricKey: 'conversions', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 6_000000n, scale: 6, unit: 'count' });

  // Shopify daily data for 2026-06-01
  await insertMetric({ integrationId: 'shop-a', metricKey: 'net_sales', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 500_000000n, scale: 6 });
  await insertMetric({ integrationId: 'shop-a', metricKey: 'orders', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 10n, scale: 0, unit: 'count' });
  await insertMetric({ integrationId: 'shop-a', metricKey: 'sessions', sourceKey: 'day:2026-06-01', periodStart: '2026-06-01T04:00:00Z', valueScaled: 200n, scale: 0, unit: 'count' });

  const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-01', to: '2026-06-01' });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;

  assert.equal(data.hasShopify, true);
  assert.equal(data.hasMeta, true);
  assert.equal(data.currency, 'USD');
  assert.equal(data.mixedCurrency, false);
  assert.equal(data.isMock, false);

  const t = data.totals;
  assert.equal(t.spend, 100);
  assert.equal(t.revenue, 500);
  assert.equal(t.orders, 10);
  assert.equal(t.metaRevenue, 300);
  assert.equal(t.metaConversions, 6);
  assert.equal(t.impressions, 2000);
  assert.equal(t.clicks, 50);
  assert.equal(t.sessions, 200);

  // Ratios
  assert.equal(t.mer, 5); // 500 / 100
  assert.equal(t.blendedCpa, 10); // 100 / 10
  assert.equal(t.aov, 50); // 500 / 10
  assert.equal(t.metaRoas, 3); // 300 / 100
  assert.equal(t.ctr, 2.5); // (50 / 2000) * 100
  assert.equal(t.cpm, 50); // (100 / 2000) * 1000
  assert.equal(t.conversionRate, 5); // (10 / 200) * 100

  // Channels
  assert.equal(data.channels.length, 2);
  const metaChan = data.channels.find((c: any) => c.platform === 'meta_ads');
  assert.equal(metaChan.spend, 100);
  assert.equal(metaChan.revenue, 0);
  assert.equal(metaChan.orders, 0);
  assert.ok(metaChan.lastDataAt);

  const shopChan = data.channels.find((c: any) => c.platform === 'shopify');
  assert.equal(shopChan.spend, 0);
  assert.equal(shopChan.revenue, 500);
  assert.equal(shopChan.orders, 10);
  assert.ok(shopChan.lastDataAt);
});

test('timezone bucketing of a Shopify order near midnight', async () => {
  // client-a is America/New_York (EDT = UTC-4)
  // An order created at 2026-06-03T02:30:00Z is 2026-06-02 22:30:00 in New York
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'order_revenue',
    granularity: 'event',
    sourceKey: 'order:1001',
    periodStart: '2026-06-03T02:30:00.000Z',
    valueScaled: 125_500000n, // $125.50
    scale: 6,
  });
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'order_count',
    granularity: 'event',
    sourceKey: 'order:1001',
    periodStart: '2026-06-03T02:30:00.000Z',
    valueScaled: 1n,
    scale: 0,
    unit: 'count',
  });

  // Querying for 2026-06-02 in client's timezone includes this order
  const resultJune2 = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-02', to: '2026-06-02' });
  noErrors(resultJune2);
  const dataJune2 = resultJune2.data?.clientOverview as Record<string, any>;
  assert.equal(dataJune2.totals.revenue, 125.5);
  assert.equal(dataJune2.totals.orders, 1);
  assert.equal(dataJune2.days[0].date, '2026-06-02');
  assert.equal(dataJune2.days[0].revenue, 125.5);
  assert.equal(dataJune2.days[0].orders, 1);

  // Querying for 2026-06-03 does NOT include this order
  const resultJune3 = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-03', to: '2026-06-03' });
  noErrors(resultJune3);
  const dataJune3 = resultJune3.data?.clientOverview as Record<string, any>;
  assert.equal(dataJune3.totals.revenue, 0);
  assert.equal(dataJune3.totals.orders, 0);
});

test('daily net_sales preferred over order events for the same day, with refund deduction', async () => {
  // On 2026-06-04, insert both order events and daily rows
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'order_revenue',
    granularity: 'event',
    sourceKey: 'order:2001',
    periodStart: '2026-06-04T15:00:00.000Z',
    valueScaled: 80_000000n,
    scale: 6,
  });
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'order_count',
    granularity: 'event',
    sourceKey: 'order:2001',
    periodStart: '2026-06-04T15:00:00.000Z',
    valueScaled: 1n,
    scale: 0,
    unit: 'count',
  });
  // Daily rows for the same day
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'net_sales',
    granularity: 'day',
    sourceKey: 'day:2026-06-04',
    periodStart: '2026-06-04T04:00:00.000Z',
    valueScaled: 350_000000n,
    scale: 6,
  });
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'orders',
    granularity: 'day',
    sourceKey: 'day:2026-06-04',
    periodStart: '2026-06-04T04:00:00.000Z',
    valueScaled: 4n,
    scale: 0,
    unit: 'count',
  });

  const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-04', to: '2026-06-04' });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;
  // Should use daily net_sales 350 and orders 4, NOT the event 80 and 1
  assert.equal(data.totals.revenue, 350);
  assert.equal(data.totals.orders, 4);
});

test('order events subtract refunds when no daily rows exist', async () => {
  // On 2026-06-15, order of $100 and refund of $25
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'order_revenue',
    granularity: 'event',
    sourceKey: 'order:3001',
    periodStart: '2026-06-15T16:00:00.000Z',
    valueScaled: 100_000000n,
    scale: 6,
  });
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'order_count',
    granularity: 'event',
    sourceKey: 'order:3001',
    periodStart: '2026-06-15T16:00:00.000Z',
    valueScaled: 1n,
    scale: 0,
    unit: 'count',
  });
  await insertMetric({
    integrationId: 'shop-a',
    metricKey: 'refund_amount',
    granularity: 'event',
    sourceKey: 'refund:3001',
    periodStart: '2026-06-15T18:00:00.000Z',
    valueScaled: 25_000000n,
    scale: 6,
  });

  const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-15', to: '2026-06-15' });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;
  // 100 - 25 = 75
  assert.equal(data.totals.revenue, 75);
  assert.equal(data.totals.orders, 1);
});

test('real-over-mock: real data supersedes mock on the same day; isMock reflects if any mock row was used', async () => {
  // On 2026-06-05, both mock and real Meta ad_spend exist
  await insertMetric({
    integrationId: 'meta-a',
    metricKey: 'ad_spend',
    sourceKey: 'day:2026-06-05',
    periodStart: '2026-06-05T04:00:00Z',
    valueScaled: 999_000000n,
    scale: 6,
    isMock: true,
  });
  await insertMetric({
    integrationId: 'meta-a',
    metricKey: 'ad_spend',
    sourceKey: 'day:2026-06-05',
    periodStart: '2026-06-05T04:00:00Z',
    valueScaled: 45_000000n,
    scale: 6,
    isMock: false,
  });

  const realOnly = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-05', to: '2026-06-05' });
  noErrors(realOnly);
  const dataReal = realOnly.data?.clientOverview as Record<string, any>;
  assert.equal(dataReal.totals.spend, 45); // 45 supersedes 999
  assert.equal(dataReal.isMock, false);

  // On 2026-06-06, only mock data exists
  await insertMetric({
    integrationId: 'meta-a',
    metricKey: 'ad_spend',
    sourceKey: 'day:2026-06-06',
    periodStart: '2026-06-06T04:00:00Z',
    valueScaled: 77_000000n,
    scale: 6,
    isMock: true,
  });

  const mockUsed = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-06-06', to: '2026-06-06' });
  noErrors(mockUsed);
  const dataMock = mockUsed.data?.clientOverview as Record<string, any>;
  assert.equal(dataMock.totals.spend, 77);
  assert.equal(dataMock.isMock, true);
});

test('previousTotals window matches the exact same length immediately before from', async () => {
  // Query 2-day window: 2026-07-22 to 2026-07-23
  // Previous window is 2026-07-20 to 2026-07-21
  await insertMetric({
    integrationId: 'meta-a',
    metricKey: 'ad_spend',
    sourceKey: 'day:2026-07-21',
    periodStart: '2026-07-21T04:00:00Z',
    valueScaled: 60_000000n,
    scale: 6,
  });
  await insertMetric({
    integrationId: 'meta-a',
    metricKey: 'ad_spend',
    sourceKey: 'day:2026-07-22',
    periodStart: '2026-07-22T04:00:00Z',
    valueScaled: 20_000000n,
    scale: 6,
  });

  const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '2026-07-22', to: '2026-07-23' });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;
  assert.equal(data.totals.spend, 20);
  assert.equal(data.previousTotals.spend, 60);
});

test('mixedCurrency reports true and uses Shopify currency when Meta and Shopify currencies differ', async () => {
  // client-mixed has mixed-meta (EUR) and mixed-shop (USD)
  await insertMetric({
    integrationId: 'mixed-meta',
    metricKey: 'ad_spend',
    sourceKey: 'day:2026-07-01',
    periodStart: '2026-07-01T00:00:00Z',
    valueScaled: 50_000000n,
    scale: 6,
    currency: 'EUR',
  });
  await insertMetric({
    integrationId: 'mixed-shop',
    metricKey: 'net_sales',
    sourceKey: 'day:2026-07-01',
    periodStart: '2026-07-01T00:00:00Z',
    valueScaled: 150_000000n,
    scale: 6,
    currency: 'USD',
  });

  const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-mixed', from: '2026-07-01', to: '2026-07-01' });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;
  assert.equal(data.mixedCurrency, true);
  assert.equal(data.currency, 'USD'); // Shopify's currency reported without conversion
});

test('clientsOverview: returns identical totals to clientOverview for all visible clients', async () => {
  const from = '2026-06-01';
  const to = '2026-06-01';

  const batchResult = await request(CLIENTS_OVERVIEW_QUERY, 'owner-a', { from, to });
  noErrors(batchResult);
  const batchSummaries = batchResult.data?.clientsOverview as Array<Record<string, any>>;

  // owner-a sees client-a, client-zero, client-mixed (all in org-a)
  assert.equal(batchSummaries.length, 3);
  const clientIds = batchSummaries.map(s => s.clientId);
  assert.deepEqual(clientIds, ['client-a', 'client-mixed', 'client-zero']);

  for (const summary of batchSummaries) {
    const singleResult = await request(OVERVIEW_QUERY, 'owner-a', { clientId: summary.clientId, from, to });
    noErrors(singleResult);
    const single = singleResult.data?.clientOverview as Record<string, any>;

    assert.equal(summary.currency, single.currency);
    assert.equal(summary.mixedCurrency, single.mixedCurrency);
    assert.equal(summary.isMock, single.isMock);
    assert.equal(summary.hasShopify, single.hasShopify);
    assert.equal(summary.hasMeta, single.hasMeta);
    assert.deepEqual(summary.totals, single.totals);
    assert.deepEqual(summary.previousTotals, single.previousTotals);

    // lastDataAt across channels
    const expectedLastDataAt = single.channels.reduce((latest: string | null, ch: any) => {
      if (!ch.lastDataAt) return latest;
      if (!latest) return ch.lastDataAt;
      return Date.parse(ch.lastDataAt) > Date.parse(latest) ? ch.lastDataAt : latest;
    }, null);
    assert.equal(summary.lastDataAt, expectedLastDataAt);
  }
});

test('clientsOverview scoping: another org clients absent, analyst sees only assigned clients, unauthenticated fails', async () => {
  const from = '2026-06-01';
  const to = '2026-06-02';

  // owner-a sees only org-a clients, NOT client-b (org-b)
  const ownerResult = await request(CLIENTS_OVERVIEW_QUERY, 'owner-a', { from, to });
  noErrors(ownerResult);
  const ownerSummaries = ownerResult.data?.clientsOverview as Array<Record<string, any>>;
  assert.ok(!ownerSummaries.some(s => s.clientId === 'client-b'));
  assert.deepEqual(ownerSummaries.map(s => s.clientId), ['client-a', 'client-mixed', 'client-zero']);

  // analyst-a is assigned only to client-a
  const analystResult = await request(CLIENTS_OVERVIEW_QUERY, 'analyst-a', { from, to });
  noErrors(analystResult);
  const analystSummaries = analystResult.data?.clientsOverview as Array<Record<string, any>>;
  assert.equal(analystSummaries.length, 1);
  assert.equal(analystSummaries[0].clientId, 'client-a');

  // owner-b sees only client-b
  const ownerBResult = await request(CLIENTS_OVERVIEW_QUERY, 'owner-b', { from, to });
  noErrors(ownerBResult);
  const ownerBSummaries = ownerBResult.data?.clientsOverview as Array<Record<string, any>>;
  assert.equal(ownerBSummaries.length, 1);
  assert.equal(ownerBSummaries[0].clientId, 'client-b');

  // unauthenticated fails
  const unauth = await request(CLIENTS_OVERVIEW_QUERY, null, { from, to });
  denied(unauth);
  assert.equal(unauth.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
});

test('clientsOverview: client with no integrations included with zero totals and null lastDataAt', async () => {
  const from = '2026-05-01';
  const to = '2026-05-03';

  const result = await request(CLIENTS_OVERVIEW_QUERY, 'owner-a', { from, to });
  noErrors(result);
  const summaries = result.data?.clientsOverview as Array<Record<string, any>>;
  const zeroClient = summaries.find(s => s.clientId === 'client-zero');
  assert.ok(zeroClient);

  assert.equal(zeroClient.currency, null);
  assert.equal(zeroClient.mixedCurrency, false);
  assert.equal(zeroClient.isMock, false);
  assert.equal(zeroClient.hasShopify, false);
  assert.equal(zeroClient.hasMeta, false);
  assert.equal(zeroClient.lastDataAt, null);

  assert.equal(zeroClient.totals.spend, 0);
  assert.equal(zeroClient.totals.revenue, 0);
  assert.equal(zeroClient.totals.orders, 0);
  assert.equal(zeroClient.totals.metaRevenue, 0);
  assert.equal(zeroClient.totals.metaConversions, 0);
  assert.equal(zeroClient.totals.impressions, 0);
  assert.equal(zeroClient.totals.clicks, 0);
  assert.equal(zeroClient.totals.sessions, null);
  assert.equal(zeroClient.totals.mer, null);
  assert.equal(zeroClient.totals.blendedCpa, null);
  assert.equal(zeroClient.totals.aov, null);
  assert.equal(zeroClient.totals.metaRoas, null);
  assert.equal(zeroClient.totals.ctr, null);
  assert.equal(zeroClient.totals.cpm, null);
  assert.equal(zeroClient.totals.conversionRate, null);

  assert.equal(zeroClient.previousTotals.spend, 0);
  assert.equal(zeroClient.previousTotals.revenue, 0);
  assert.equal(zeroClient.previousTotals.mer, null);
});

test('clientsOverview validation: rejects non-YYYY-MM-DD dates, inverted ranges, invalid calendar dates, and > 366 days', async () => {
  const badFormat = await request(CLIENTS_OVERVIEW_QUERY, 'owner-a', { from: '2026-6-1', to: '2026-06-02' });
  denied(badFormat);
  assert.equal(badFormat.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const inverted = await request(CLIENTS_OVERVIEW_QUERY, 'owner-a', { from: '2026-06-05', to: '2026-06-01' });
  denied(inverted);
  assert.equal(inverted.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const invalidDate = await request(CLIENTS_OVERVIEW_QUERY, 'owner-a', { from: '2026-02-31', to: '2026-03-01' });
  denied(invalidDate);
  assert.equal(invalidDate.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const tooLong = await request(CLIENTS_OVERVIEW_QUERY, 'owner-a', { from: '2025-01-01', to: '2026-02-01' });
  denied(tooLong);
  assert.equal(tooLong.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
});

test('email: per-day totals, campaign sends in the reporting timezone, and totals; null without email', async () => {
  await prisma.user.create({ data: { id: 'owner-email', email: 'owner-email@example.test', passwordHash: 'x' } });
  await prisma.organization.create({ data: { id: 'org-email', name: 'Org Email' } });
  await prisma.organizationMembership.create({ data: { userId: 'owner-email', organizationId: 'org-email', role: 'OWNER' } });
  await prisma.client.createMany({ data: [
    { id: 'client-email', organizationId: 'org-email', name: 'Client Email', reportingTimezone: 'America/Los_Angeles' },
    { id: 'client-email-eur', organizationId: 'org-email', name: 'Client Email EUR', reportingTimezone: 'UTC' },
  ] });
  await prisma.integration.createMany({ data: [
    { id: 'klaviyo-e', clientId: 'client-email', platform: 'klaviyo', sourceAccountId: 'kl-e', sourceTimezone: 'America/New_York', currency: 'USD', enabled: true },
    { id: 'omnisend-e', clientId: 'client-email', platform: 'omnisend', sourceAccountId: 'om-e', sourceTimezone: 'UTC', currency: 'USD', enabled: true },
    { id: 'klaviyo-off', clientId: 'client-email', platform: 'klaviyo', sourceAccountId: 'kl-off', sourceTimezone: 'UTC', currency: 'USD', enabled: false },
    { id: 'klaviyo-eur', clientId: 'client-email-eur', platform: 'klaviyo', sourceAccountId: 'kl-eur', sourceTimezone: 'UTC', currency: 'EUR', enabled: true },
  ] });
  const emailDay = (integrationId: string, metricKey: string, day: string, value: bigint,
    extra: { currency?: string; attributionKey?: string; isMock?: boolean } = {}) => insertMetric({
    integrationId, metricKey, sourceKey: 'day:' + day, periodStart: day + 'T04:00:00Z', valueScaled: value * 1_000_000n / 10n,
    attributionKey: extra.attributionKey ?? 'total', currency: extra.currency ?? (metricKey === 'email_revenue' ? 'USD' : ''),
    isMock: extra.isMock,
  });
  // Values are tenths: 1005n is 100.5.
  await emailDay('klaviyo-e', 'email_revenue', '2026-07-01', 1005n);
  await emailDay('klaviyo-e', 'email_orders', '2026-07-01', 30n);
  await emailDay('omnisend-e', 'email_revenue', '2026-07-01', 200n);
  await emailDay('omnisend-e', 'email_orders', '2026-07-01', 10n);
  // A reported zero day stays 0, not null.
  await emailDay('klaviyo-e', 'email_revenue', '2026-07-02', 0n);
  await emailDay('klaviyo-e', 'email_orders', '2026-07-02', 0n);
  // Skipped: mock rows, rows in a former account currency, per-campaign rows, and disabled integrations.
  await emailDay('klaviyo-e', 'email_revenue', '2026-07-02', 5000n, { isMock: true });
  await emailDay('klaviyo-e', 'email_revenue', '2026-07-03', 9990n, { currency: 'EUR' });
  await emailDay('klaviyo-e', 'email_revenue', '2026-07-01', 7770n, { attributionKey: 'campaign:abc' });
  await emailDay('klaviyo-off', 'email_revenue', '2026-07-01', 10000n);
  // Previous window.
  await emailDay('klaviyo-e', 'email_revenue', '2026-06-29', 400n);
  await emailDay('klaviyo-e', 'email_orders', '2026-06-29', 20n);
  await emailDay('klaviyo-eur', 'email_revenue', '2026-07-01', 500n, { currency: 'EUR' });

  await prisma.emailActivity.createMany({ data: [
    { id: 'send-1', integrationId: 'klaviyo-e', kind: 'campaign', sourceId: 'c1', name: 'Summer launch', sentAt: new Date('2026-07-01T16:00:00Z') },
    // 22:30 on July 1 in Los Angeles, though July 2 in UTC.
    { id: 'send-2', integrationId: 'omnisend-e', kind: 'campaign', sourceId: 'c2', name: 'Late night', sentAt: new Date('2026-07-02T05:30:00Z') },
    { id: 'send-3', integrationId: 'klaviyo-e', kind: 'campaign', sourceId: 'c3', name: null, sentAt: new Date('2026-07-04T03:00:00Z') },
    { id: 'flow-1', integrationId: 'klaviyo-e', kind: 'automation', sourceId: 'a1', name: 'Welcome', sentAt: new Date('2026-07-02T12:00:00Z') },
    { id: 'draft-1', integrationId: 'klaviyo-e', kind: 'campaign', sourceId: 'c4', name: 'Draft', sentAt: null },
    // 23:00 on June 30 in Los Angeles: before the range.
    { id: 'early-1', integrationId: 'klaviyo-e', kind: 'campaign', sourceId: 'c5', name: 'Early', sentAt: new Date('2026-07-01T06:00:00Z') },
    { id: 'off-1', integrationId: 'klaviyo-off', kind: 'campaign', sourceId: 'c6', name: 'Disabled', sentAt: new Date('2026-07-02T18:00:00Z') },
  ] });

  const range = { from: '2026-07-01', to: '2026-07-03' };
  const result = await request(OVERVIEW_QUERY, 'owner-email', { clientId: 'client-email', ...range });
  noErrors(result);
  const data = result.data?.clientOverview as Record<string, any>;
  assert.equal(data.hasEmail, true);
  assert.equal(data.currency, 'USD');
  assert.equal(data.mixedCurrency, false);
  assert.deepEqual(data.days.map((d: any) => [d.date, d.emailRevenue, d.emailOrders, d.emailSends]), [
    ['2026-07-01', 120.5, 4, 2],
    ['2026-07-02', 0, 0, 0],
    ['2026-07-03', null, null, 1],
  ]);
  assert.deepEqual(data.emailCampaigns, [
    { date: '2026-07-01', name: 'Summer launch', activityId: 'send-1' },
    { date: '2026-07-01', name: 'Late night', activityId: 'send-2' },
    { date: '2026-07-03', name: null, activityId: 'send-3' },
  ]);
  assert.equal(data.totals.emailRevenue, 120.5);
  assert.equal(data.totals.emailOrders, 4);
  assert.equal(data.previousTotals.emailRevenue, 40);
  assert.equal(data.previousTotals.emailOrders, 2);
  // Email integrations add no spend or Shopify revenue.
  assert.equal(data.totals.spend, 0);
  assert.equal(data.totals.revenue, 0);

  const summaries = await request(CLIENTS_OVERVIEW_QUERY, 'owner-email', range);
  noErrors(summaries);
  const list = summaries.data?.clientsOverview as Array<Record<string, any>>;
  const summary = list.find(s => s.clientId === 'client-email');
  assert.deepEqual(summary?.totals, data.totals);
  assert.deepEqual(summary?.previousTotals, data.previousTotals);
  const eur = list.find(s => s.clientId === 'client-email-eur');
  assert.equal(eur?.currency, 'EUR');
  assert.equal(eur?.mixedCurrency, false);
  assert.equal(eur?.totals.emailRevenue, 50);

  const noEmail = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', ...range });
  noErrors(noEmail);
  const plain = noEmail.data?.clientOverview as Record<string, any>;
  assert.equal(plain.hasEmail, false);
  assert.deepEqual(plain.emailCampaigns, []);
  for (const day of plain.days) {
    assert.equal(day.emailRevenue, null);
    assert.equal(day.emailOrders, null);
    assert.equal(day.emailSends, null);
  }
  assert.equal(plain.totals.emailRevenue, null);
  assert.equal(plain.previousTotals.emailOrders, null);
});

// Regression: a range at the edge of the four-digit year window used to walk past 9999-12-31
// forever (addDays yields "+010000-01", which never sorts after "to"), exhausting the heap, and
// the comparison period of an early range fell to a year Prisma refuses.
test('a range at the edge of the calendar is refused instead of hanging or failing inside Prisma', async () => {
  const edge = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '9999-12-31', to: '9999-12-31' });
  assert.equal(edge.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  assert.match(edge.errors![0]!.message, /0001-01-02 and 9999-12-30/);

  for (const [from, to] of [['0000-01-01', '0000-06-01'], ['9999-12-31', '9999-12-31'], ['0001-01-01', '0001-12-31']]) {
    const result = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from, to });
    assert.equal(result.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT', `${from}..${to}`);
    assert.doesNotMatch(result.errors![0]!.message, /prisma|Invalid `/, 'a bad day must not surface the query engine');
  }

  // The last range the guard admits answers normally. (The earliest admitted range still needs a
  // comparison period in year 0000, which the local-midnight conversion cannot represent, so the
  // lower bound is the first day whose whole comparison period fits.)
  const last = await request(OVERVIEW_QUERY, 'owner-a', { clientId: 'client-a', from: '9999-12-29', to: '9999-12-30' });
  noErrors(last);
  assert.deepEqual((last.data?.clientOverview as Record<string, any>).days.map((day: { date: string }) => day.date),
    ['9999-12-29', '9999-12-30']);
});
