import { prisma } from '../prisma.js';
import { decimalText } from '../shopify-resolvers.js';
import { decryptSecret } from './secret-box.js';
import { KLAVIYO_REVISION, type EmailPlatform } from './email-platforms.js';
import { importMetrics, scaledDecimal, type MetricObservation } from './metric-import.js';
import { addDays, closedDayRange, localMidnightInstant, storeDate } from './shopify-daily.js';
import { guessStyle, productHandles } from './email-style.js';

// Email-attributed revenue and orders from Klaviyo and Omnisend: daily totals for every
// closed day in the window, plus one window total per campaign and per automation.
// The key is read here, sent only in a header, and never logged or put in an error.

export const OMNISEND_VERSION = '2026-03-15';
// Omnisend analytics request limits (api-docs.omnisend.com/reference/reports, "Request limits").
const DAILY_QUERY_DAYS = 60;
const QUERIES_PER_REQUEST = 4;
const SCALE = 6;
// A 429 asking us to wait longer than this fails the integration for tonight instead.
const MAX_RETRY_WAIT_S = 60;
const labels: Record<EmailPlatform, string> = { klaviyo: 'Klaviyo', omnisend: 'Omnisend' };

export type ActivityKind = 'campaign' | 'automation';
// recipients, unique opens and unique clicks stay null when the provider does not report them.
interface ActivityStats { revenue: bigint; orders: bigint; recipients?: bigint; opens?: bigint; clicks?: bigint }
export interface ActivityTotal {
  kind: ActivityKind; id: string; name?: string; revenue: bigint; orders: bigint;
  recipients: bigint | null; opens: bigint | null; clicks: bigint | null; messageIds: string[];
}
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
    return typeof text === 'string' && text ? ': ' + text.replaceAll(apiKey, '[redacted]').slice(0, 200) : '';
  } catch {
    return '';
  }
}

/** One provider call. A 429 waits for Retry-After (up to a minute) and tries again, `retries` times at most. */
async function providerRequest<T>(platform: EmailPlatform, apiKey: string, url: string, init: {
  method?: 'GET' | 'POST'; headers: Record<string, string>; body?: unknown; retries: number;
}): Promise<T> {
  const target = new URL(url);
  const origin = platform === 'klaviyo' ? 'https://a.klaviyo.com' : 'https://api.omnisend.com';
  if (target.origin !== origin) throw new Error('Unexpected email provider URL');
  const where = `${labels[platform]} ${init.method ?? 'GET'} ${target.pathname}`;
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(target, {
        redirect: 'error',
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

function addActivity(totals: Map<string, ActivityTotal>, kind: ActivityKind, id: unknown, stats: ActivityStats, name?: unknown, messageId?: unknown) {
  if (typeof id !== 'string' || !id) throw new Error(`Provider returned a ${kind} without an ID`);
  const key = kind + ':' + id;
  const total = totals.get(key) ?? { kind, id, revenue: 0n, orders: 0n, recipients: null, opens: null, clicks: null, messageIds: [] };
  total.revenue += stats.revenue;
  total.orders += stats.orders;
  if (stats.recipients != null) total.recipients = (total.recipients ?? 0n) + stats.recipients;
  if (stats.opens != null) total.opens = (total.opens ?? 0n) + stats.opens;
  if (stats.clicks != null) total.clicks = (total.clicks ?? 0n) + stats.clicks;
  if (typeof name === 'string' && name) total.name = name;
  if (typeof messageId === 'string' && messageId && !total.messageIds.includes(messageId)) total.messageIds.push(messageId);
  totals.set(key, total);
}

/** A count the provider may leave out: undefined (not zero) when missing. */
const optionalCount = (value: unknown, what: string) => (value == null ? undefined : scaled(value, what));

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
    statistics: ['conversions', 'conversion_value', 'recipients', 'opens_unique', 'clicks_unique'], conversion_metric_id: metricId,
    timeframe: { start: `${since}T00:00:00+00:00`, end: `${until}T23:59:59+00:00` },
    filter: 'equals(send_channel,"email")',
  };
  const activities = new Map<string, ActivityTotal>();
  const campaigns = await klaviyoValuesReport(apiKey, 'campaign', { data: { type: 'campaign-values-report', attributes: {
    ...attributes, group_by: ['campaign_id', 'campaign_message_id'],
  } } });
  const stats = (statistics: Record<string, number | null>): ActivityStats => ({
    revenue: scaled(statistics.conversion_value, 'revenue'), orders: scaled(statistics.conversions, 'order count'),
    recipients: optionalCount(statistics.recipients, 'recipient count'), opens: optionalCount(statistics.opens_unique, 'open count'),
    clicks: optionalCount(statistics.clicks_unique, 'click count'),
  });
  for (const { groupings, statistics } of campaigns) {
    addActivity(activities, 'campaign', groupings.campaign_id, stats(statistics), undefined, groupings.campaign_message_id);
  }
  const flows = await klaviyoValuesReport(apiKey, 'flow', { data: { type: 'flow-values-report', attributes: {
    ...attributes, group_by: ['flow_id', 'flow_message_id', 'flow_name'],
  } } });
  for (const { groupings, statistics } of flows) {
    addActivity(activities, 'automation', groupings.flow_id, stats(statistics), groupings.flow_name, groupings.flow_message_id);
  }
  return { days, activities: [...activities.values()] };
}

// Read once per email after its report numbers are stored. html is set only when the content was read.
interface ActivityDetails { name?: string; sentAt?: string; audiences?: string[]; html?: string }
const MESSAGE_SEPARATOR = '\n<hr style="margin:32px 0">\n';

/**
 * Campaign name, earliest message send time and included list/segment IDs, 50 campaigns per request.
 * Audiences and messages are separate resources since revision 2026-10-15, so they come back as includes.
 */
async function klaviyoCampaigns(apiKey: string, ids: string[]) {
  const campaigns = new Map<string, { name?: string; sentAt?: string; audienceIds: string[] }>();
  for (let i = 0; i < ids.length; i += 50) {
    const url = 'https://a.klaviyo.com/api/campaigns?' + new URLSearchParams({
      filter: `any(id,${JSON.stringify(ids.slice(i, i + 50))})`, 'page[size]': '50',
      include: 'campaign-audiences,campaign-messages', 'fields[campaign]': 'definition.name',
      'fields[campaign-audience]': 'definition.included', 'fields[campaign-message]': 'definition.send_options.send_time',
    });
    const page = await providerRequest<{
      data: { id: string; attributes: { definition?: { name?: string }; name?: string }; relationships?: Record<string, { data?: { id: string }[] }> }[];
      included?: { type: string; id: string; attributes: { definition?: { included?: string[]; send_options?: { send_time?: string | null } } } }[];
    }>('klaviyo', apiKey, url, { headers: klaviyoHeaders(apiKey), retries: 2 });
    const included = new Map((page.included ?? []).map(item => [item.type + ':' + item.id, item.attributes.definition]));
    for (const campaign of page.data) {
      // Relationships are named in the plural; included resources carry the singular type.
      const related = (type: string) => (campaign.relationships?.[type + 's']?.data ?? []).map(ref => included.get(type + ':' + ref.id));
      const sendTimes = related('campaign-message').map(message => message?.send_options?.send_time).filter((t): t is string => !!t).sort();
      campaigns.set(campaign.id, {
        name: campaign.attributes.definition?.name ?? campaign.attributes.name, sentAt: sendTimes[0],
        audienceIds: related('campaign-audience').flatMap(audience => audience?.included ?? []),
      });
    }
  }
  return campaigns;
}

/** List and segment names by ID. Both endpoints return at most 10 per page. */
async function klaviyoAudienceNames(apiKey: string, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const [path, type] of [['lists', 'list'], ['segments', 'segment']]) {
    for (let i = 0; i < ids.length; i += 10) {
      const url = `https://a.klaviyo.com/api/${path}?` + new URLSearchParams({
        filter: `any(id,${JSON.stringify(ids.slice(i, i + 10))})`, [`fields[${type}]`]: 'name',
      });
      const page = await providerRequest<{ data: { id: string; attributes: { name?: string } }[] }>(
        'klaviyo', apiKey, url, { headers: klaviyoHeaders(apiKey), retries: 2 });
      for (const item of page.data) if (item.attributes.name) names.set(item.id, item.attributes.name);
    }
  }
  return names;
}

/** One message's template HTML; empty when the message or its template no longer exists. */
async function klaviyoMessageHtml(apiKey: string, kind: ActivityKind, messageId: string): Promise<string> {
  const url = `https://a.klaviyo.com/api/${kind === 'campaign' ? 'campaign' : 'flow'}-messages/${encodeURIComponent(messageId)}/template?`
    + new URLSearchParams({ 'fields[template]': 'html' });
  try {
    // Flow messages allow 3/s and 60/min: wait out a few 429s rather than give up.
    const body = await providerRequest<{ data?: { attributes?: { html?: string | null } } | null }>(
      'klaviyo', apiKey, url, { headers: klaviyoHeaders(apiKey), retries: 5 });
    return body.data?.attributes?.html ?? '';
  } catch (error) {
    if (error instanceof Error && error.message.includes('HTTP 404')) return '';
    throw error;
  }
}

async function klaviyoDetails(apiKey: string, pending: Pending[], messageIds: Map<string, string[]>) {
  const details = new Map<string, ActivityDetails>();
  const campaigns = await klaviyoCampaigns(apiKey, pending.filter(a => a.kind === 'campaign').map(a => a.sourceId));
  const names = await klaviyoAudienceNames(apiKey, [...new Set([...campaigns.values()].flatMap(c => c.audienceIds))]);
  for (const [id, campaign] of campaigns) {
    details.set('campaign:' + id, { name: campaign.name, sentAt: campaign.sentAt, audiences: campaign.audienceIds.map(a => names.get(a) ?? a) });
  }
  await readContent(pending, details, async key => {
    const parts: string[] = [];
    for (const messageId of messageIds.get(key) ?? []) parts.push(await klaviyoMessageHtml(apiKey, key.split(':')[0] as ActivityKind, messageId));
    // A flow (or an A/B campaign) has several messages; the preview shows them one after another.
    return parts.filter(Boolean).join(MESSAGE_SEPARATOR);
  });
  return details;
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
 * Daily totals in 60-day queries plus one row per campaign or automation, four queries per
 * analytics request (the brand allows 55 a day). Omnisend groups these by the day a message was sent.
 */
export async function fetchOmnisendReport(apiKey: string, timeZone: string, since: string, until: string): Promise<EmailReport> {
  // Omnisend asks for one offset on both ends; it is taken at the end of the window.
  const offset = utcOffset(addDays(until, 1), timeZone);
  const dateRange = (from: string, to: string) => ({ interval: 'custom', from: `${from}T00:00:00${offset}`, to: `${to}T00:00:00${offset}` });
  const metrics = [{ name: 'attributedRevenue' }, { name: 'attributedOrders' }];
  const filters = [{ name: 'messageChannel', operator: 'in', values: ['Email'] }];
  // A day-granularity query may cover at most 60 days, so the daily totals are split into 60-day queries.
  const dailyAliases: string[] = [];
  const queries = [];
  for (let from = since; from <= until; from = addDays(from, DAILY_QUERY_DAYS)) {
    const to = addDays(from, DAILY_QUERY_DAYS) < addDays(until, 1) ? addDays(from, DAILY_QUERY_DAYS) : addDays(until, 1);
    const alias = 'daily-' + dailyAliases.length;
    dailyAliases.push(alias);
    queries.push({ alias, metrics, dimensions: [{ name: 'timestamp', granularity: 'day' }], dateRange: dateRange(from, to), filters });
  }
  queries.push({ alias: 'activities', metrics: [...metrics, { name: 'sent' }, { name: 'openedUnique' }, { name: 'clickedUnique' }],
    dimensions: [{ name: 'marketingActivityType' }, { name: 'marketingActivityID' }], dateRange: dateRange(since, addDays(until, 1)), filters });
  // At most 4 queries per request: a 365-day window takes 2 of the brand's 55 requests a day.
  const reports: { alias: string; rows: Record<string, string | number | null>[] }[] = [];
  for (let i = 0; i < queries.length; i += QUERIES_PER_REQUEST) {
    const body = await providerRequest<{ reports: typeof reports }>('omnisend', apiKey, 'https://api.omnisend.com/api/analytics/reports', {
      method: 'POST', headers: omnisendHeaders(apiKey), retries: 1, body: { queries: queries.slice(i, i + QUERIES_PER_REQUEST) },
    });
    reports.push(...(body.reports ?? []));
  }
  const report = (alias: string) => {
    const found = reports.find(r => r.alias === alias);
    if (!found) throw new Error(`Omnisend did not return the ${alias} report`);
    return found.rows ?? [];
  };

  const days = emptyDays(since, until);
  for (const row of dailyAliases.flatMap(report)) {
    const totals = days.get(String(row.timestamp).slice(0, 10));
    if (!totals) continue;
    totals.revenue += scaled(row.attributedRevenue, 'revenue');
    totals.orders += scaled(row.attributedOrders, 'order count');
  }
  const activities = new Map<string, ActivityTotal>();
  for (const row of report('activities')) {
    const kind = row.marketingActivityType === 'Campaign' ? 'campaign' : row.marketingActivityType === 'Automation' ? 'automation' : null;
    if (!kind) continue;
    addActivity(activities, kind, row.marketingActivityID, {
      revenue: scaled(row.attributedRevenue, 'revenue'), orders: scaled(row.attributedOrders, 'order count'),
      recipients: optionalCount(row.sent, 'sent count'), opens: optionalCount(row.openedUnique, 'open count'),
      clicks: optionalCount(row.clickedUnique, 'click count'),
    });
  }
  return { days, activities: [...activities.values()] };
}

/** A GET that returns undefined on 404, for campaigns, automations, segments or content deleted since they were sent. */
async function omnisendGet<T>(apiKey: string, path: string): Promise<T | undefined> {
  try {
    return await providerRequest<T>('omnisend', apiKey, 'https://api.omnisend.com/api/' + path, { headers: omnisendHeaders(apiKey), retries: 2 });
  } catch (error) {
    if (error instanceof Error && error.message.includes('HTTP 404')) return undefined;
    throw error;
  }
}

/** Every content ID in a campaign (including A/B variants) or automation (including split branches). */
function contentIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(contentIds);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => (key === 'contentID' && typeof item === 'string' ? [item] : contentIds(item)));
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// Readers for Omnisend's loosely typed content JSON.
const obj = (value: unknown) => (value && typeof value === 'object' ? value as Record<string, unknown> : {});
const str = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
const list = (value: unknown) => (Array.isArray(value) ? value : []);

// Image sources are either full URLs or paths on Omnisend's own image host.
const OMNISEND_IMAGE_HOST = 'https://app.omnisend.com';
const imageUrl = (source: unknown) => {
  const path = str(source);
  return /^https?:\/\//.test(path) ? path : path.startsWith('/') ? OMNISEND_IMAGE_HOST + path : '';
};

/** A CSS value that cannot close the style attribute or add a declaration. */
const cssValue = (value: unknown) => str(value).replace(/[";<>]/g, '');
/** Omnisend style properties as inline CSS (camelCase to kebab-case; names CSS does not know are ignored by the browser). */
const css = (style: unknown) => Object.entries(obj(style))
  .map(([key, value]) => [key === 'alignment' ? 'text-align' : key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), cssValue(value)])
  .filter(([, value]) => value)
  .map(([key, value]) => key + ':' + value).join(';');

const link = (href: string, inner: string) => (href ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner);
const img = (source: unknown, alt: unknown) =>
  `<img src="${escapeHtml(imageUrl(source))}" alt="${escapeHtml(str(alt))}" style="max-width:100%;display:block;margin:0 auto">`;

function omnisendBlock(block: Record<string, unknown>, settings: Record<string, unknown>): string {
  const image = obj(block.image), button = obj(block.button), product = obj(block.product);
  const inner = (() => {
    switch (block.type) {
      case 'text': return str(block.text);
      case 'image': return link(str(image.link), img(image.source, image.altText));
      case 'logo': return link(str(obj(block.logo).link), img(obj(settings.logo).source, 'logo'));
      case 'video': return link(str(obj(block.video).link), img(obj(obj(block.video).image).source, 'video'));
      case 'button': return `<a href="${escapeHtml(str(button.link))}" style="display:inline-block;padding:12px 24px;background:#383838;color:#fff;text-decoration:none">${escapeHtml(str(button.text))}</a>`;
      case 'product': return link(str(product.link), img(product.imageUrl, product.title)) +
        `<p><strong>${escapeHtml(str(product.title))}</strong> ${escapeHtml(str(product.price))}</p>`;
      case 'htmlCode': return `<style>${str(obj(block.htmlCode).style)}</style>${str(obj(block.htmlCode).body)}`;
      case 'lineSpace': return '<hr>';
      default: return list(block.components).map(part => omnisendBlock(obj(part), settings)).join('');
    }
  })();
  return inner ? `<div style="${css(block.styleProperties)}">${inner}</div>` : '';
}

/**
 * Omnisend content is JSON (sections > rows > columns > blocks), not HTML, and its API has no rendered
 * version. This lays the blocks out as the email does, so the preview looks like the email and the
 * style rules can read it. Social icons, discount and order blocks are left out.
 */
function contentAsHtml(value: unknown): string {
  const content = obj(value), settings = obj(content.generalSettings), page = obj(settings.content);
  const sections = list(content.sections).map(section => `<div style="${css(obj(section).styleProperties)}">` +
    list(obj(section).rows).map(row => '<table width="100%" cellpadding="0" cellspacing="0"><tr>' +
      list(obj(row).columns).map(column => `<td valign="top" style="width:${cssValue(obj(column).width)}">` +
        list(obj(column).blocks).map(block => omnisendBlock(obj(block), settings)).join('') + '</td>').join('') +
      '</tr></table>').join('') + '</div>').join('');
  if (!sections) return '';
  return `<div style="background:${cssValue(obj(settings.body).backgroundColor) || '#fff'};padding:16px 0">` +
    `<div style="max-width:${cssValue(page.width) || '600px'};margin:0 auto;${css({ ...page, width: '' })}">${sections}</div></div>`;
}

async function omnisendDetails(apiKey: string, pending: Pending[]) {
  const details = new Map<string, ActivityDetails>();
  const bodies = new Map<string, unknown>();
  const segmentNames = new Map<string, string>();
  for (const activity of pending) {
    const key = activity.kind + ':' + activity.sourceId;
    const body = await omnisendGet<{ name?: string; startedAt?: string; sendingSettings?: { scheduledAt?: string }; audience?: { includedSegmentIDs?: string[] } }>(
      apiKey, `${activity.kind === 'campaign' ? 'campaigns' : 'automations'}/${encodeURIComponent(activity.sourceId)}`);
    if (!body) continue;
    bodies.set(key, body);
    const found: ActivityDetails = { name: body.name || undefined };
    if (activity.kind === 'campaign') {
      found.sentAt = body.startedAt ?? body.sendingSettings?.scheduledAt;
      const ids = body.audience?.includedSegmentIDs ?? [];
      for (const id of ids.filter(id => !segmentNames.has(id))) {
        segmentNames.set(id, (await omnisendGet<{ name?: string }>(apiKey, 'segments/' + encodeURIComponent(id)))?.name || id);
      }
      // No included segment means the whole subscriber list.
      found.audiences = ids.length ? ids.map(id => segmentNames.get(id)!) : ['All subscribers'];
    }
    details.set(key, found);
  }
  await readContent(pending.filter(a => bodies.has(a.kind + ':' + a.sourceId)), details, async key => {
    const parts: string[] = [];
    for (const id of new Set(contentIds(bodies.get(key)))) parts.push(contentAsHtml(await omnisendGet(apiKey, 'email-content/' + encodeURIComponent(id))));
    return parts.filter(Boolean).join(MESSAGE_SEPARATOR);
  });
  return details;
}

// ---- Storage ----

const OBSERVATIONS_PER_BATCH = 500;

// Stored emails still missing a name, or whose content has not been read yet.
interface Pending { kind: string; sourceId: string; contentCheckedAt: Date | null }

/**
 * Reads the content of each pending email not yet read. A failure (such as a key without
 * template access, or a long rate limit) stops reading for this sync; the next sync carries on.
 */
async function readContent(pending: Pending[], details: Map<string, ActivityDetails>, read: (key: string) => Promise<string>) {
  for (const activity of pending.filter(a => !a.contentCheckedAt)) {
    const key = activity.kind + ':' + activity.sourceId;
    try {
      details.set(key, { ...details.get(key), html: await read(key) });
    } catch (error) {
      console.warn(`Email content not read: ${error instanceof Error ? error.message : error}`);
      return;
    }
  }
}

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
    if (activity.recipients != null) observations.push({ ...window, attributionKey, metricKey: 'email_recipients', value: decimalText(activity.recipients, SCALE) });
    if (activity.opens != null) observations.push({ ...window, attributionKey, metricKey: 'email_opens', value: decimalText(activity.opens, SCALE) });
    if (activity.clicks != null) observations.push({ ...window, attributionKey, metricKey: 'email_clicks', value: decimalText(activity.clicks, SCALE) });
  }
  let imported = 0;
  for (let i = 0; i < observations.length; i += OBSERVATIONS_PER_BATCH) {
    imported += (await importMetrics({ integrationId: integration.id, sourceAccountId: integration.sourceAccountId,
      platform, isMock: false, observations: observations.slice(i, i + OBSERVATIONS_PER_BATCH) })).imported;
  }
  const current = report.activities.map(activity => `${activity.kind}:${activity.id}`);
  // Also drops rows from an earlier window length, which would otherwise double up.
  await prisma.metric.deleteMany({ where: { integrationId: integration.id, granularity: 'window', isMock: false,
    OR: [{ attributionKey: { notIn: current } }, { sourceKey: { not: window.sourceKey } }] } });

  // Names, send times, audiences and content last, so a failed lookup never costs the report request already spent.
  for (const activity of report.activities) {
    const where = { integrationId_kind_sourceId: { integrationId: integration.id, kind: activity.kind, sourceId: activity.id } };
    await prisma.emailActivity.upsert({ where, create: { ...where.integrationId_kind_sourceId, name: activity.name ?? null },
      update: activity.name ? { name: activity.name } : {} });
  }
  const pending = await prisma.emailActivity.findMany({
    where: { integrationId: integration.id, sourceId: { in: report.activities.map(a => a.id) }, OR: [{ name: null }, { contentCheckedAt: null }] },
    select: { kind: true, sourceId: true, contentCheckedAt: true },
  });
  const details = platform === 'klaviyo'
    ? await klaviyoDetails(apiKey, pending, new Map(report.activities.map(a => [a.kind + ':' + a.id, a.messageIds])))
    : await omnisendDetails(apiKey, pending);
  let named = 0;
  for (const [key, found] of details) {
    const [kind, ...rest] = key.split(':');
    const style = found.html ? guessStyle(found.html) : null;
    const data = {
      ...(found.name ? { name: found.name } : {}),
      ...(found.sentAt ? { sentAt: new Date(found.sentAt) } : {}),
      ...(found.audiences ? { audiences: JSON.stringify(found.audiences) } : {}),
      ...(found.html != null ? { contentCheckedAt: new Date(), contentHtml: found.html || null, linkHandles: JSON.stringify(productHandles(found.html)) } : {}),
    };
    const where = { integrationId: integration.id, kind, sourceId: rest.join(':') };
    await prisma.emailActivity.updateMany({ where, data });
    // The rule guess never replaces Claude's suggestion. Not { not: 'claude' }: in SQL, NULL != 'claude' is not true,
    // so that would also skip the rows with no suggestion yet.
    if (style) {
      await prisma.emailActivity.updateMany({ where: { ...where, OR: [{ suggestedBy: null }, { suggestedBy: 'rules' }] },
        data: { suggestedFormat: style.format, suggestedIntent: style.intent, suggestedBy: 'rules' } });
    }
    if (found.name) named++;
  }
  return { days: report.days.size, campaigns: report.activities.filter(a => a.kind === 'campaign').length,
    automations: report.activities.filter(a => a.kind === 'automation').length, metricsImported: imported, namesFetched: named };
}
