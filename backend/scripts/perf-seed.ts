/**
 * Seeds a database for scripts/perf-graphql.ts. Not used outside the performance check.
 *
 * Each client gets a Shopify, a Meta and a Klaviyo integration, `days` of daily rows on all three,
 * and a handful of alerts, so the dashboard queries read realistic shapes rather than empty tables.
 * Rows are written with createMany in chunks: the point is the read path, not the import pipeline.
 */
import type { PrismaClient } from '../generated/client.js';
import { addDays, storeDate } from '../src/services/shopify-daily.js';
import { ATTRIBUTION_KEY } from '../src/services/meta-metric-mapping.js';

export interface SeedOptions { clients: number; days: number; adminId: string }

const CHUNK = 2_000;

// Values are decimal-scaled exactly as the connectors store them.
const MONEY = 6;
const scaled = (value: number) => BigInt(Math.round(value * 10 ** MONEY));

export interface SeededIds {
  /** The last seeded client, its integrations and an email campaign, for the single-client queries. */
  lastClientId: string; lastShopifyId: string; lastMetaId: string;
}

export async function seedPerfData(
  prisma: PrismaClient,
  { clients, days, adminId }: SeedOptions,
): Promise<{ metricRows: number; alertRows: number; ids: SeededIds }> {
  const organizationId = 'perf-org';
  await prisma.user.create({ data: { id: adminId, email: 'admin@perf.test', passwordHash: 'unused', role: 'ADMIN' } });
  await prisma.organization.create({ data: { id: organizationId, name: 'Perf Agency' } });
  await prisma.organizationMembership.create({ data: { userId: adminId, organizationId, role: 'OWNER' } });

  const today = storeDate(Date.now(), 'UTC');
  // The window ends yesterday, so every seeded day is a closed day.
  const lastDay = addDays(today, -1);
  const firstDay = addDays(lastDay, -(days - 1));
  const dates = Array.from({ length: days }, (_, index) => addDays(firstDay, index));

  let metricRows = 0;
  let alertRows = 0;
  for (let index = 0; index < clients; index++) {
    const suffix = String(index).padStart(4, '0');
    const clientId = `perf-client-${suffix}`;
    const shopId = `perf-shop-${suffix}`;
    const metaId = `perf-meta-${suffix}`;
    const emailId = `perf-email-${suffix}`;
    await prisma.client.create({ data: {
      id: clientId, organizationId, name: `Perf Client ${suffix}`, reportingTimezone: 'UTC',
    } });
    await prisma.clientMembership.create({ data: { userId: adminId, clientId } });
    await prisma.integration.createMany({ data: [
      { id: shopId, clientId, platform: 'shopify', sourceAccountId: `${suffix}.myshopify.com`,
        sourceTimezone: 'UTC', currency: 'USD', enabled: true },
      { id: metaId, clientId, platform: 'meta_ads', sourceAccountId: `act_${suffix}`,
        sourceTimezone: 'UTC', currency: 'USD', enabled: true },
      { id: emailId, clientId, platform: 'klaviyo', sourceAccountId: `KLV_${suffix}`,
        sourceTimezone: 'UTC', currency: 'USD', enabled: true },
    ] });
    await prisma.emailCredential.create({ data: {
      integrationId: emailId, encryptedApiKey: 'perf-fixture', accountName: `Brand ${suffix}` } });

    // A stable, slightly varying series so the totals differ per day and per client.
    const rows: Array<Record<string, unknown>> = [];
    // `start` is a UTC midnight instant; event rows pass the event's own timestamp.
    const dayRow = (integrationId: string, metricKey: string, granularity: string, sourceKey: string,
      start: string, endDate: string | null, attributionKey: string, valueScaled: bigint,
      scale: number, unit: string, currency: string) => ({
      integrationId, metricKey, granularity, sourceKey, attributionKey, valueScaled, scale, unit, currency,
      isMock: false, periodStart: new Date(start),
      ...(endDate ? { periodEnd: new Date(endDate) } : {}),
    });
    for (const [dayIndex, date] of dates.entries()) {
      const wave = 1 + Math.sin((dayIndex + index) / 7) * 0.15;
      const nextDay = addDays(date, 1);
      // Meta: spend, impressions, clicks and the attributed purchase value.
      const spend = 120 * wave;
      const revenue = spend * (2.2 + (index % 5) * 0.1);
      rows.push(
        dayRow(metaId, 'ad_spend', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'none', scaled(spend), MONEY, 'money', 'USD'),
        dayRow(metaId, 'impressions', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'none',
          BigInt(Math.round(15000 * wave)), 0, 'count', ''),
        dayRow(metaId, 'clicks', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'none',
          BigInt(Math.round(400 * wave)), 0, 'count', ''),
        dayRow(metaId, 'conversions', 'day', 'day:' + date, midnight(date), midnight(nextDay), ATTRIBUTION_KEY,
          scaled(6 * wave), MONEY, 'count', ''),
        dayRow(metaId, 'conversion_value', 'day', 'day:' + date, midnight(date), midnight(nextDay), ATTRIBUTION_KEY,
          scaled(revenue), MONEY, 'money', 'USD'),
      );
      // Shopify: closed-day totals as the ShopifyQL sync stores them.
      const netSales = 300 * wave;
      rows.push(
        dayRow(shopId, 'net_sales', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'none', scaled(netSales), MONEY, 'money', 'USD'),
        dayRow(shopId, 'orders', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'none', BigInt(Math.round(10 * wave)), 0, 'count', ''),
        dayRow(shopId, 'sessions', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'none', BigInt(Math.round(500 * wave)), 0, 'count', ''),
      );
      // Shopify: two order events a day, so the event path has rows as well as the daily one.
      for (let order = 0; order < 2; order++) {
        const orderKey = `order:${index}${String(dayIndex).padStart(3, '0')}${order}`;
        const at = date + 'T' + String(12 + order * 4).padStart(2, '0') + ':00:00Z';
        rows.push(
          dayRow(shopId, 'order_revenue', 'event', orderKey, at, null, 'none', scaled(netSales / 2), MONEY, 'money', 'USD'),
          dayRow(shopId, 'order_count', 'event', orderKey, at, null, 'none', 1n, 0, 'count', ''),
        );
      }
      // Email: a daily attributed total per vendor day.
      rows.push(
        dayRow(emailId, 'email_revenue', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'total', scaled(40 * wave), MONEY, 'money', 'USD'),
        dayRow(emailId, 'email_orders', 'day', 'day:' + date, midnight(date), midnight(nextDay), 'total', scaled(wave), MONEY, 'count', ''),
      );
    }
    // One window total per campaign, as the email sync writes them.
    rows.push(
      dayRow(emailId, 'email_revenue', 'window', 'window:' + days + 'd', midnight(firstDay), midnight(nextDay(lastDay)),
        'campaign:C1', scaled(1200), MONEY, 'money', 'USD'),
      dayRow(emailId, 'email_orders', 'window', 'window:' + days + 'd', midnight(firstDay), midnight(nextDay(lastDay)),
        'campaign:C1', scaled(30), MONEY, 'count', ''),
    );
    for (let start = 0; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK);
      await prisma.metric.createMany({ data: chunk as never });
      metricRows += chunk.length;
    }
    await prisma.emailActivity.create({ data: {
      id: `perf-send-${suffix}`, integrationId: emailId, kind: 'campaign', sourceId: 'C1',
      name: 'Perf campaign', sentAt: new Date(addDays(lastDay, -3) + 'T15:00:00Z'),
    } });

    // Alerts: a few unresolved ones per client, so the feed and the open counts have work to do.
    const alerts = ['inventory', 'business_health'];
    await prisma.notification.createMany({ data: alerts.map((metricType, alertIndex) => ({
      organizationId, clientId, severity: alertIndex ? 'WARNING' as const : 'CRITICAL' as const,
      title: `Perf alert ${alertIndex} for ${suffix}`,
      message: 'A metric crossed its threshold.',
      metricType, metricKey: alertIndex ? 'break_even_roas' : 'stock_units',
      subjectKey: alertIndex ? null : `gid://shopify/ProductVariant/${suffix}`,
      currentValue: BigInt(alertIndex ? 12 : 2), valueScale: 0, currency: null,
      thresholdValue: BigInt(alertIndex ? 15 : 5), thresholdOperator: 'lt',
      sourceAt: new Date(lastDay + 'T06:00:00Z'), dedupeKey: `perf-alert-${alertIndex}`,
    })) });
    alertRows += alerts.length;
    // A stock rule keeps the client eligible for the stock check, as a real workspace would be.
    await prisma.stockAlertRule.create({ data: { clientId, type: 'STOCK_UNITS', productKey: '', thresholdUnits: 5 } });

    if ((index + 1) % 50 === 0) console.log(`  seeded ${index + 1}/${clients} clients`);
  }
  // The metrics index is what the overview queries scan by; keep the planner's statistics fresh.
  await prisma.$executeRawUnsafe('ANALYZE');
  const last = String(clients - 1).padStart(4, '0');
  return { metricRows, alertRows, ids: {
    lastClientId: `perf-client-${last}`, lastShopifyId: `perf-shop-${last}`, lastMetaId: `perf-meta-${last}`,
  } };
}

const nextDay = (date: string) => addDays(date, 1);
/** A day's UTC midnight instant, which is what the connectors store. */
const midnight = (date: string) => date + 'T00:00:00Z';
