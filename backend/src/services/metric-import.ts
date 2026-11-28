import { prisma } from '../prisma.js';
import { boundedText } from '../access.js';

const definitions = {
  order_revenue: { platform: 'shopify', unit: 'money', scale: 6 },
  order_count: { platform: 'shopify', unit: 'count', scale: 0 },
  discount_amount: { platform: 'shopify', unit: 'money', scale: 6 },
  refund_amount: { platform: 'shopify', unit: 'money', scale: 6 },
  // Daily store totals from ShopifyQL. net_sales alone can go below zero (refunds exceed sales that day).
  gross_sales: { platform: 'shopify', unit: 'money', scale: 6 },
  discounts: { platform: 'shopify', unit: 'money', scale: 6 },
  returns: { platform: 'shopify', unit: 'money', scale: 6 },
  net_sales: { platform: 'shopify', unit: 'money', scale: 6, signed: true },
  orders: { platform: 'shopify', unit: 'count', scale: 0 },
  units_sold: { platform: 'shopify', unit: 'count', scale: 0 },
  sessions: { platform: 'shopify', unit: 'count', scale: 0 },
  // Daily Meta account totals. `attributed` metrics carry the attribution configuration.
  ad_spend: { platform: 'meta_ads', unit: 'money', scale: 6 },
  impressions: { platform: 'meta_ads', unit: 'count', scale: 0 },
  clicks: { platform: 'meta_ads', unit: 'count', scale: 0 },
  link_clicks: { platform: 'meta_ads', unit: 'count', scale: 0 },
  // Unique people per day: never add days together.
  reach: { platform: 'meta_ads', unit: 'count', scale: 0 },
  landing_page_views: { platform: 'meta_ads', unit: 'count', scale: 0 },
  content_views: { platform: 'meta_ads', unit: 'count', scale: 6, attributed: true },
  adds_to_cart: { platform: 'meta_ads', unit: 'count', scale: 6, attributed: true },
  checkouts_initiated: { platform: 'meta_ads', unit: 'count', scale: 6, attributed: true },
  conversions: { platform: 'meta_ads', unit: 'count', scale: 6, attributed: true },
  conversion_value: { platform: 'meta_ads', unit: 'money', scale: 6, attributed: true },
  // Email-attributed orders and their revenue. attributionKey is `total` (daily, all email),
  // or `campaign:<id>` / `automation:<id>` (window totals, see docs/email-connector.md).
  email_revenue: { platform: ['klaviyo', 'omnisend'], unit: 'money', scale: 6, attributed: true },
  email_orders: { platform: ['klaviyo', 'omnisend'], unit: 'count', scale: 6, attributed: true },
  // Window totals per campaign or automation only, keyed by the same attributionKey.
  email_recipients: { platform: ['klaviyo', 'omnisend'], unit: 'count', scale: 6, attributed: true },
  email_clicks: { platform: ['klaviyo', 'omnisend'], unit: 'count', scale: 6, attributed: true },
  // Unique opens, like recipients and clicks: no row when the provider does not report them.
  email_opens: { platform: ['klaviyo', 'omnisend'], unit: 'count', scale: 6, attributed: true },
} as const;

export type MetricKey = keyof typeof definitions;

export function isAttributed(metricKey: MetricKey): boolean {
  return 'attributed' in definitions[metricKey];
}

// This is an internal connector contract, not a public GraphQL input.
export interface MetricObservation {
  metricKey: MetricKey;
  granularity: 'event' | 'day' | 'window';
  sourceKey: string;
  periodStart: string;
  periodEnd?: string;
  attributionKey: string;
  value: string; // Decimal text: do not pass money through JavaScript Number.
  currency?: string;
  // Shopify refund events only: the refunded order, as order:<numeric id>.
  parentKey?: string;
}
export interface MetricBatch {
  integrationId: string;
  platform: 'shopify' | 'meta_ads' | 'klaviyo' | 'omnisend';
  sourceAccountId: string;
  isMock: boolean;
  observations: MetricObservation[];
  /**
   * Shopify only: the stored (encrypted) token the sync read with, or null for a store with no
   * installation (demo data). The write is refused unless the store still has exactly that token.
   */
  shopifyToken?: string | null;
}

const maxInt64 = (1n << 63n) - 1n;
export function scaledDecimal(value: string, scale: number, signed = false): bigint {
  if (typeof value !== 'string' || !(signed ? /^-?\d+(?:\.\d+)?$/ : /^\d+(?:\.\d+)?$/).test(value) || value.length > 40) {
    throw new Error(signed ? 'Metric values must be decimal strings' : 'Metric values must be nonnegative decimal strings');
  }
  const negative = value.startsWith('-');
  const [whole, fractional = ''] = value.replace('-', '').split('.');
  if (fractional.length > scale) throw new Error('Unsupported decimal precision');
  const magnitude = BigInt(whole) * 10n ** BigInt(scale) + BigInt(fractional.padEnd(scale, '0') || '0');
  const result = negative ? -magnitude : magnitude;
  if (result > maxInt64 || result < -maxInt64) throw new Error('Metric exceeds SQLite signed 64-bit range');
  return result;
}

function instant(text: string): Date {
  if (typeof text !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new Error('Metric timestamps require an explicit timezone');
  }
  const date = new Date(text);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid metric timestamp');
  return date;
}

function localMidnight(date: Date, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(part => [part.type, part.value]));
  if (parts.hour !== '00' || parts.minute !== '00' || parts.second !== '00' || date.getUTCMilliseconds()) {
    throw new Error('Daily boundaries must be source-local midnight');
  }
  return [parts.year, parts.month, parts.day].join('-');
}

function normalize(row: MetricObservation, sourceTimezone: string, platform: string) {
  if (!Object.hasOwn(definitions, row.metricKey)) throw new Error('Unsupported metric key');
  const definition = definitions[row.metricKey];
  if (!([] as string[]).concat(definition.platform).includes(platform)) throw new Error('Metric does not belong to this platform');
  const sourceKey = boundedText(row.sourceKey, 'sourceKey');
  const attributionKey = boundedText(row.attributionKey, 'attributionKey');
  const currency = row.currency ?? '';
  if (definition.unit === 'money' ? !/^[A-Z]{3}$/.test(currency) : currency !== '') {
    throw new Error('Money needs an uppercase currency code; counts need no currency');
  }
  if (isAttributed(row.metricKey) ? attributionKey === 'none' : attributionKey !== 'none') {
    throw new Error('Only attributed conversion metrics use an attribution configuration');
  }
  const parentKey = row.parentKey ?? null;
  if (parentKey !== null && !(platform === 'shopify' && row.metricKey === 'refund_amount' && /^order:[1-9]\d{0,19}$/.test(parentKey))) {
    throw new Error('Only a Shopify refund names its order, as order:<id>');
  }
  const periodStart = instant(row.periodStart);
  let periodEnd: Date | null = null;
  if (row.granularity === 'day') {
    if (row.metricKey === 'refund_amount') throw new Error('Refunds must remain separately dated events');
    periodEnd = instant(row.periodEnd!);
    const day = localMidnight(periodStart, sourceTimezone);
    const nextDay = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    // Calendar days, not a fixed 24 hours: this also handles ordinary DST transitions.
    if (sourceKey !== 'day:' + day || localMidnight(periodEnd, sourceTimezone) !== nextDay || periodEnd <= periodStart) {
      throw new Error('Daily identity and interval must describe the same source day');
    }
  } else if (row.granularity === 'event' && platform === 'shopify') {
    const prefix = row.metricKey === 'refund_amount' ? 'refund:' : 'order:';
    if (!sourceKey.startsWith(prefix) || sourceKey.length <= prefix.length || row.periodEnd != null) {
      throw new Error('Event identity requires a stable order/refund ID and no periodEnd');
    }
  } else if (row.granularity === 'window' && (platform === 'klaviyo' || platform === 'omnisend')) {
    // A total over whole source days, named by its length: window:<n>d.
    periodEnd = instant(row.periodEnd!);
    const first = localMidnight(periodStart, sourceTimezone);
    const days = Math.round((Date.parse(localMidnight(periodEnd, sourceTimezone)) - Date.parse(first)) / 86400000);
    if (days < 1 || sourceKey !== `window:${days}d`) {
      throw new Error('Window identity must name its length in source days');
    }
  } else {
    throw new Error('Unsupported granularity for platform');
  }
  return {
    metricKey: row.metricKey, granularity: row.granularity, sourceKey, attributionKey, parentKey,
    periodStart, periodEnd, currency, valueScaled: scaledDecimal(row.value, definition.scale, 'signed' in definition),
    scale: definition.scale, unit: definition.unit,
  };
}

/**
 * Called only by a trusted backend connector after fetching its configured account.
 * All observations commit together. Re-sync replaces values; it never adds to them
 * or deletes missing rows. Completeness/deletion policy remains connector-specific.
 */
export async function importMetrics(batch: MetricBatch): Promise<{ imported: number }> {
  if (typeof batch.isMock !== 'boolean' || !Array.isArray(batch.observations)
      || batch.observations.length < 1 || batch.observations.length > 500) {
    throw new Error('Import requires explicit mock status and 1..500 observations');
  }
  return prisma.$transaction(async db => {
    const integration = await db.integration.findUnique({ where: { id: batch.integrationId } });
    if (!integration?.enabled || integration.platform !== batch.platform
        || integration.sourceAccountId !== batch.sourceAccountId) {
      throw new Error('Disabled integration or mismatched source account');
    }
    // Shopify data belongs to one installation: an erasure, uninstall or reconnect since the fetch
    // replaced or cleared the token, and the fetched data must not be written back.
    if (batch.platform === 'shopify') {
      const credential = await db.shopifyCredential.findUnique({ where: { integrationId: integration.id }, select: { encryptedAccessToken: true } });
      if (batch.shopifyToken === undefined || batch.shopifyToken !== (credential?.encryptedAccessToken ?? null)) {
        throw new Error('Shopify installation changed during the sync');
      }
    }
    const rows = batch.observations.map(row => normalize(row, integration.sourceTimezone, integration.platform));
    const seen = new Set<string>();
    for (const row of rows) {
      const identity = {
        integrationId: integration.id, metricKey: row.metricKey, granularity: row.granularity,
        sourceKey: row.sourceKey, attributionKey: row.attributionKey, currency: row.currency, isMock: batch.isMock,
      };
      const key = JSON.stringify(identity);
      if (seen.has(key)) throw new Error('Duplicate observation within import batch');
      seen.add(key);
      // One authoritative grain per metric series prevents event+daily double counting.
      const incompatible = await db.metric.findFirst({ where: {
        integrationId: integration.id, metricKey: row.metricKey,
        attributionKey: row.attributionKey, isMock: batch.isMock,
        granularity: { not: row.granularity },
      }, select: { id: true } });
      if (incompatible) throw new Error('Metric series already uses a different granularity');
      await db.metric.upsert({
        where: { metricIdentity: identity },
        create: { ...identity, ...row },
        update: { valueScaled: row.valueScaled, periodStart: row.periodStart,
          periodEnd: row.periodEnd, importedAt: new Date(), ...(row.parentKey ? { parentKey: row.parentKey } : {}) },
      });
    }
    return { imported: rows.length };
  }, { timeout: 15000 });
}
