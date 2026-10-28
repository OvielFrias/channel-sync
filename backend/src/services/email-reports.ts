import { prisma } from '../prisma.js';
import { decimalText } from '../shopify-resolvers.js';
import { decryptSecret } from './secret-box.js';
import { KLAVIYO_REVISION, type EmailPlatform } from './email-platforms.js';
import { importMetrics, scaledDecimal, type MetricObservation } from './metric-import.js';
import { addDays, closedDayRange, localMidnightInstant, storeDate } from './shopify-daily.js';

// Email-attributed revenue and orders from Klaviyo and Omnisend: daily totals for every
// closed day in the window, plus one window total per campaign and per automation.
// The key is read here, sent only in a header, and never logged or put in an error.

export const OMNISEND_VERSION = '2026-03-15';
const SCALE = 6;
// A 429 asking us to wait longer than this fails the integration for tonight instead.
const MAX_RETRY_WAIT_S = 60;
const labels: Record<EmailPlatform, string> = { klaviyo: 'Klaviyo', omnisend: 'Omnisend' };

export type ActivityKind = 'campaign' | 'automation';
export interface ActivityTotal { kind: ActivityKind; id: string; name?: string; revenue: bigint; orders: bigint }
export interface EmailReport {
  // Every closed day in the window, scaled by 10^6.
  days: Map<string, { revenue: bigint; orders: bigint }>;
  activities: ActivityTotal[];
}
interface EmailIntegration { id: string; platform: string; sourceAccountId: string; sourceTimezone: string; currency: string | null }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function retryAfterSeconds(header: string | null): number {
  if (header == null || header.trim() === '') return 30;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : 30;
}

// Provider error text helps debugging, but it is cut short and never carries the key.
async function errorDetail(response: Response, apiKey: string): Promise<string> {
  try {
    const body = await response.json() as { errors?: { detail?: string; title?: string }[]; error?: string };
    const text = body.errors?.[0]?.detail ?? body.errors?.[0]?.title ?? body.error;
    return typeof text === 'string' && text ? ': ' + text.slice(0, 200).replaceAll(apiKey, '[redacted]') : '';
  } catch {
    return '';
  }
}

/** One provider call. A 429 waits for Retry-After (up to a minute) and tries again, `retries` times at most. */
async function providerRequest<T>(platform: EmailPlatform, apiKey: string, url: string, init: {
  method?: 'GET' | 'POST'; headers: Record<string, string>; body?: unknown; retries: number;
}): Promise<T> {
  const where = `${labels[platform]} ${init.method ?? 'GET'} ${new URL(url).pathname}`;
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method ?? 'GET', headers: init.headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error(`${where} could not be reached`);
    }
    if (response.status === 429 && attempt < init.retries) {
      const wait = retryAfterSeconds(response.headers.get('Retry-After'));
      if (wait <= MAX_RETRY_WAIT_S) {
        await sleep(wait * 1000);
        continue;
      }
    }
    if (!response.ok) {
      const limited = response.status === 429 ? ' (rate limited)' : '';
      throw new Error(`${where} returned HTTP ${response.status}${limited}${await errorDetail(response, apiKey)}`);
    }
    return await response.json() as T;
  }
}

/** A provider number as a nonnegative decimal scaled by 10^6. Missing values count as zero. */
function scaled(value: unknown, what: string): bigint {
  if (value == null) return 0n;
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0) throw new Error(`Unexpected ${what} value from the provider`);
  return scaledDecimal(number.toFixed(SCALE), SCALE);
}

function emptyDays(since: string, until: string) {
  const days = new Map<string, { revenue: bigint; orders: bigint }>();
  for (let day = since; day <= until; day = addDays(day, 1)) days.set(day, { revenue: 0n, orders: 0n });
  return days;
}

function addActivity(totals: Map<string, ActivityTotal>, kind: ActivityKind, id: unknown, revenue: bigint, orders: bigint, name?: unknown) {
  if (typeof id !== 'string' || !id) throw new Error(`Provider returned a ${kind} without an ID`);
  const key = kind + ':' + id;
  const total = totals.get(key) ?? { kind, id, revenue: 0n, orders: 0n };
  total.revenue += revenue;
  total.orders += orders;
  if (typeof name === 'string' && name) total.name = name;
  totals.set(key, total);
}

// ---- Klaviyo ----

const klaviyoHeaders = (apiKey: string) => ({
  Authorization: 'Klaviyo-API-Key ' + apiKey, revision: KLAVIYO_REVISION,
  Accept: 'application/vnd.api+json', 'Content-Type': 'application/vnd.api+json',
});
// Reporting endpoints allow 1/s burst, 2/min and 225/day per account: one retry after Retry-After.
const KLAVIYO_REPORT_RETRIES = 2;

interface KlaviyoReport { data: { attributes: { results: { groupings: Record<string, string>; statistics: Record<string, number | null> }[] } }; links?: { next?: string | null } }

/** The account's Placed Order metric, which Klaviyo's conversion reports need. Prefers Shopify's if there are several. */
async function klaviyoPlacedOrderMetric(apiKey: string): Promise<string> {
  const found: { id: string; integration?: string }[] = [];
  let next: string | null | undefined = 'https://a.klaviyo.com/api/metrics?' + new URLSearchParams({ 'fields[metric]': 'name,integration' });
  while (next) {
    const page: { data: { id: string; attributes: { name?: string; integration?: { name?: string } | null } }[]; links?: { next?: string | null } } =
      await providerRequest('klaviyo', apiKey, next, { headers: klaviyoHeaders(apiKey), retries: 2 });
    for (const metric of page.data) {
      if (metric.attributes.name === 'Placed Order') found.push({ id: metric.id, integration: metric.attributes.integration?.name });
    }
    next = page.links?.next;
  }
  const metric = found.find(m => m.integration === 'Shopify') ?? found[0];
  if (!metric) throw new Error('Klaviyo account has no Placed Order metric');
  return metric.id;
}

async function klaviyoValuesReport(apiKey: string, type: 'campaign' | 'flow', body: unknown) {
  const results: KlaviyoReport['data']['attributes']['results'] = [];
  let next: string | null | undefined = `https://a.klaviyo.com/api/${type}-values-reports`;
  while (next) {
    const page: KlaviyoReport = await providerRequest('klaviyo', apiKey, next, {
      method: 'POST', headers: klaviyoHeaders(apiKey), body, retries: KLAVIYO_REPORT_RETRIES,
    });
    results.push(...page.data.attributes.results);
    next = page.links?.next;
  }
  return results;
}

const KNOWN_CHANNELS = new Set(['', 'email', 'sms', 'push-notification', 'push', 'whatsapp']);

export async function fetchKlaviyoReport(apiKey: string, timeZone: string, since: string, until: string): Promise<EmailReport> {
  const metricId = await klaviyoPlacedOrderMetric(apiKey);

  // Daily totals: Placed Order events by day, grouped by the channel Klaviyo attributed them to.
  const aggregate = await providerRequest<{ data: { attributes: {
    dates: string[]; data: { dimensions: string[]; measurements: { count?: number[]; sum_value?: number[] } }[];
  } } }>('klaviyo', apiKey, 'https://a.klaviyo.com/api/metric-aggregates', {
    method: 'POST', headers: klaviyoHeaders(apiKey), retries: 2, body: { data: { type: 'metric-aggregate', attributes: {
      metric_id: metricId, measurements: ['count', 'sum_value'], interval: 'day', by: ['$attributed_channel'],
      filter: [`greater-or-equal(datetime,${since}T00:00:00)`, `less-than(datetime,${addDays(until, 1)}T00:00:00)`],
      timezone: timeZone, page_size: 500,
    } } },
  });
  const { dates, data: rows } = aggregate.data.attributes;
  const email = rows.find(row => (row.dimensions[0] ?? '').toLowerCase() === 'email');
  // Without an email row, every other row must be a channel we know, or the grouping changed under us.
  const unknown = rows.find(row => !KNOWN_CHANNELS.has((row.dimensions[0] ?? '').toLowerCase()));
  if (!email && unknown) throw new Error('Klaviyo returned an unexpected attributed channel grouping');
  const days = emptyDays(since, until);
  dates.forEach((date, i) => {
    const day = /(?:Z|[+-]\d{2}:\d{2})$/.test(date) ? storeDate(Date.parse(date), timeZone) : date.slice(0, 10);
    const totals = days.get(day);
    if (!totals || !email) return;
    totals.revenue += scaled(email.measurements.sum_value?.[i], 'revenue');
    totals.orders += scaled(email.measurements.count?.[i], 'order count');
  });

  // The offset is ignored: Klaviyo reads these in the account timezone, which is ours.
  const attributes = {
    statistics: ['conversions', 'conversion_value'], conversion_metric_id: metricId,
    timeframe: { start: `${since}T00:00:00+00:00`, end: `${until}T23:59:59+00:00` },
    filter: 'equals(send_channel,"email")',
  };
  const activities = new Map<string, ActivityTotal>();
  const campaigns = await klaviyoValuesReport(apiKey, 'campaign', { data: { type: 'campaign-values-report', attributes: {
    ...attributes, group_by: ['campaign_id', 'campaign_message_id'],
  } } });
  for (const { groupings, statistics } of campaigns) {
    addActivity(activities, 'campaign', groupings.campaign_id,
      scaled(statistics.conversion_value, 'revenue'), scaled(statistics.conversions, 'order count'));
  }
  const flows = await klaviyoValuesReport(apiKey, 'flow', { data: { type: 'flow-values-report', attributes: {
    ...attributes, group_by: ['flow_id', 'flow_message_id', 'flow_name'],
  } } });
  for (const { groupings, statistics } of flows) {
    addActivity(activities, 'automation', groupings.flow_id,
      scaled(statistics.conversion_value, 'revenue'), scaled(statistics.conversions, 'order count'), groupings.flow_name);
  }
  return { days, activities: [...activities.values()] };
}

/** Campaign names by ID, 50 per request. */
async function klaviyoCampaignNames(apiKey: string, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const url = 'https://a.klaviyo.com/api/campaigns?' + new URLSearchParams({
      filter: `any(id,${JSON.stringify(chunk)})`, 'fields[campaign]': 'definition.name', 'page[size]': '50',
    });
    const page = await providerRequest<{ data: { id: string; attributes: { definition?: { name?: string }; name?: string } }[] }>(
      'klaviyo', apiKey, url, { headers: klaviyoHeaders(apiKey), retries: 2 });
    for (const campaign of page.data) {
      const name = campaign.attributes.definition?.name ?? campaign.attributes.name;
      if (name) names.set(campaign.id, name);
    }
  }
  return names;
}

// ---- Omnisend ----

const omnisendHeaders = (apiKey: string) => ({
  Authorization: 'Omnisend-API-Key ' + apiKey, 'Omnisend-Version': OMNISEND_VERSION,
  Accept: 'application/json', 'Content-Type': 'application/json',
});

/** `+HH:MM` offset of `timeZone` at local midnight starting `day`. */
function utcOffset(day: string, timeZone: string): string {
  const minutes = Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(localMidnightInstant(day, timeZone))) / 60000);
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/**
 * One analytics request with two queries (the brand allows 55 a day): daily totals and one
 * row per campaign or automation. Omnisend groups these by the day a message was sent.
 */
export async function fetchOmnisendReport(apiKey: string, timeZone: string, since: string, until: string): Promise<EmailReport> {
  // Omnisend asks for one offset on both ends; it is taken at the end of the window.
  const offset = utcOffset(addDays(until, 1), timeZone);
  const dateRange = { interval: 'custom', from: `${since}T00:00:00${offset}`, to: `${addDays(until, 1)}T00:00:00${offset}` };
  const metrics = [{ name: 'attributedRevenue' }, { name: 'attributedOrders' }];
  const filters = [{ name: 'messageChannel', operator: 'in', values: ['Email'] }];
  const body = await providerRequest<{ reports: { alias: string; rows: Record<string, string | number | null>[] }[] }>(
    'omnisend', apiKey, 'https://api.omnisend.com/api/analytics/reports', {
      method: 'POST', headers: omnisendHeaders(apiKey), retries: 1, body: { queries: [
        { alias: 'daily', metrics, dimensions: [{ name: 'timestamp', granularity: 'day' }], dateRange, filters },
        { alias: 'activities', metrics, dimensions: [{ name: 'marketingActivityType' }, { name: 'marketingActivityID' }], dateRange, filters },
      ] },
    });
  const report = (alias: string) => {
    const found = body.reports?.find(r => r.alias === alias);
    if (!found) throw new Error(`Omnisend did not return the ${alias} report`);
    return found.rows ?? [];
  };

  const days = emptyDays(since, until);
  for (const row of report('daily')) {
    const totals = days.get(String(row.timestamp).slice(0, 10));
    if (!totals) continue;
    totals.revenue += scaled(row.attributedRevenue, 'revenue');
    totals.orders += scaled(row.attributedOrders, 'order count');
  }
  const activities = new Map<string, ActivityTotal>();
  for (const row of report('activities')) {
    const kind = row.marketingActivityType === 'Campaign' ? 'campaign' : row.marketingActivityType === 'Automation' ? 'automation' : null;
    if (!kind) continue;
    addActivity(activities, kind, row.marketingActivityID,
      scaled(row.attributedRevenue, 'revenue'), scaled(row.attributedOrders, 'order count'));
  }
  return { days, activities: [...activities.values()] };
}

/** One name per request; a campaign or automation that no longer exists keeps its ID as its label. */
async function omnisendName(apiKey: string, kind: ActivityKind, id: string): Promise<string | undefined> {
  const url = `https://api.omnisend.com/api/${kind === 'campaign' ? 'campaigns' : 'automations'}/${encodeURIComponent(id)}`;
  try {
    const body = await providerRequest<{ name?: string }>('omnisend', apiKey, url, { headers: omnisendHeaders(apiKey), retries: 2 });
    return body.name || undefined;
  } catch (error) {
    if (error instanceof Error && error.message.includes('HTTP 404')) return undefined;
    throw error;
  }
}

// ---- Storage ----

const OBSERVATIONS_PER_BATCH = 500;

/**
 * Pulls the last `days` closed days for one Klaviyo or Omnisend integration and stores them.
 * Re-running replaces values. Window rows for campaigns or automations that left the window are deleted.
 */
export async function syncEmailReportsFor(integration: EmailIntegration, days: number, nowMs = Date.now()) {
  if (integration.platform !== 'klaviyo' && integration.platform !== 'omnisend') throw new Error('Not an email integration');
  const platform = integration.platform;
  if (!integration.currency) throw new Error(`${labels[platform]} integration has no currency: reconnect it to read the account currency`);
  const credential = await prisma.emailCredential.findUnique({ where: { integrationId: integration.id } });
  if (!credential) throw new Error(`${labels[platform]} integration has no stored API key`);
  const apiKey = decryptSecret(credential.encryptedApiKey);
  const timeZone = integration.sourceTimezone;
  const { since, until } = closedDayRange(nowMs, timeZone, days);

  const report = platform === 'klaviyo'
    ? await fetchKlaviyoReport(apiKey, timeZone, since, until)
    : await fetchOmnisendReport(apiKey, timeZone, since, until);

  const currency = integration.currency;
  const observations: MetricObservation[] = [];
  for (const [day, totals] of report.days) {
    const period = { granularity: 'day' as const, sourceKey: 'day:' + day, attributionKey: 'total',
      periodStart: localMidnightInstant(day, timeZone), periodEnd: localMidnightInstant(addDays(day, 1), timeZone) };
    observations.push({ ...period, metricKey: 'email_revenue', value: decimalText(totals.revenue, SCALE), currency });
    observations.push({ ...period, metricKey: 'email_orders', value: decimalText(totals.orders, SCALE) });
  }
  const window = { granularity: 'window' as const, sourceKey: `window:${days}d`,
    periodStart: localMidnightInstant(since, timeZone), periodEnd: localMidnightInstant(addDays(until, 1), timeZone) };
  for (const activity of report.activities) {
    const attributionKey = `${activity.kind}:${activity.id}`;
    observations.push({ ...window, attributionKey, metricKey: 'email_revenue', value: decimalText(activity.revenue, SCALE), currency });
    observations.push({ ...window, attributionKey, metricKey: 'email_orders', value: decimalText(activity.orders, SCALE) });
  }
  let imported = 0;
  for (let i = 0; i < observations.length; i += OBSERVATIONS_PER_BATCH) {
    imported += (await importMetrics({ integrationId: integration.id, sourceAccountId: integration.sourceAccountId,
      platform, isMock: false, observations: observations.slice(i, i + OBSERVATIONS_PER_BATCH) })).imported;
  }
  const current = report.activities.map(activity => `${activity.kind}:${activity.id}`);
  await prisma.metric.deleteMany({ where: { integrationId: integration.id, granularity: 'window', isMock: false,
    attributionKey: { notIn: current } } });

  // Names last, so a failed name lookup never costs the report request already spent.
  for (const activity of report.activities) {
    const where = { integrationId_kind_sourceId: { integrationId: integration.id, kind: activity.kind, sourceId: activity.id } };
    await prisma.emailActivity.upsert({ where, create: { ...where.integrationId_kind_sourceId, name: activity.name ?? null },
      update: activity.name ? { name: activity.name } : {} });
  }
  const unnamed = await prisma.emailActivity.findMany({
    where: { integrationId: integration.id, name: null, sourceId: { in: report.activities.map(a => a.id) } },
    select: { kind: true, sourceId: true },
  });
  let named = 0;
  if (platform === 'klaviyo') {
    const ids = unnamed.filter(a => a.kind === 'campaign').map(a => a.sourceId);
    for (const [sourceId, name] of await klaviyoCampaignNames(apiKey, ids)) {
      named += (await prisma.emailActivity.updateMany({ where: { integrationId: integration.id, kind: 'campaign', sourceId }, data: { name } })).count;
    }
  } else {
    for (const activity of unnamed) {
      const name = await omnisendName(apiKey, activity.kind as ActivityKind, activity.sourceId);
      if (name) named += (await prisma.emailActivity.updateMany({ where: { integrationId: integration.id, kind: activity.kind, sourceId: activity.sourceId }, data: { name } })).count;
    }
  }
  return { days: report.days.size, campaigns: report.activities.filter(a => a.kind === 'campaign').length,
    automations: report.activities.filter(a => a.kind === 'automation').length, metricsImported: imported, namesFetched: named };
}
