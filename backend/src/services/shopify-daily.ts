import type { MetricBatch, MetricKey, MetricObservation } from './metric-import.js';
import { shopifyGraphql } from './shopify-orders.js';

export interface BatchContext { integrationId: string; sourceAccountId: string; isMock: boolean }
type DayValues = Partial<Record<MetricKey, unknown>>;

// Our metric key -> ShopifyQL `sales` column. Discounts and returns are stored as positive
// amounts taken off sales; net_sales keeps its sign.
const SALES_COLUMNS = [
  ['gross_sales', 'gross_sales'], ['discounts', 'discounts'], ['returns', 'net_returns'],
  ['net_sales', 'net_sales'], ['orders', 'orders'], ['units_sold', 'net_items_sold'],
] as const satisfies ReadonlyArray<readonly [MetricKey, string]>;
const POSITIVE_ONLY = new Set<MetricKey>(['discounts', 'returns']);
const MONEY = new Set<MetricKey>(['gross_sales', 'discounts', 'returns', 'net_sales']);

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(ms: number, timeZone: string) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  return Object.fromEntries(formatter.formatToParts(new Date(ms)).map(part => [part.type, Number(part.value)]));
}

export const addDays = (day: string, days: number) =>
  new Date(Date.parse(day + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

/** The store's calendar date (YYYY-MM-DD) at an instant. */
export function storeDate(ms: number, timeZone: string): string {
  const p = wallClock(ms, timeZone);
  return [String(p.year).padStart(4, '0'), String(p.month).padStart(2, '0'), String(p.day).padStart(2, '0')].join('-');
}

/** The UTC instant at which `day` (YYYY-MM-DD) starts in `timeZone`, as an ISO string. */
export function localMidnightInstant(day: string, timeZone: string): string {
  const target = Date.parse(day + 'T00:00:00Z');
  const offset = (ms: number) => {
    const p = wallClock(ms, timeZone);
    // setUTCFullYear also handles years 00 through 99.
    const local = new Date(0);
    local.setUTCFullYear(p.year, p.month - 1, p.day);
    local.setUTCHours(p.hour, p.minute, p.second);
    return local.getTime() - ms;
  };
  const candidates = [-86_400_000, 86_400_000].map(delta => target - offset(target + delta)).sort((a, b) => a - b);
  for (const instant of candidates) {
    if (instant + offset(instant) === target) return new Date(instant).toISOString();
  }
  // A forward jump skipped midnight. Find the first instant after the gap.
  let [before, after] = candidates;
  while (after - before > 1000) {
    const middle = Math.floor((before + after) / 2000) * 1000;
    if (storeDate(middle, timeZone) < day) before = middle;
    else after = middle;
  }
  return new Date(after).toISOString();
}

/** The last `days` days that have fully ended in the store's timezone: today is never included. */
export function closedDayRange(nowMs: number, timeZone: string, days: number): { since: string; until: string } {
  const today = storeDate(nowMs, timeZone);
  return { since: addDays(today, -days), until: addDays(today, -1) };
}

interface QlResult { tableData: { rows: Array<Record<string, unknown>> } | null; parseErrors: string[] }
interface DailyResponse { shop: { currencyCode: string }; sales: QlResult; traffic: QlResult }

const DAILY_QUERY = `#graphql
  query DailyStats($sales: String!, $traffic: String!) {
    shop { currencyCode }
    sales: shopifyqlQuery(query: $sales) { tableData { rows } parseErrors }
    traffic: shopifyqlQuery(query: $traffic) { tableData { rows } parseErrors }
  }`;

/** ShopifyQL values for each closed store day, keyed by our metric key, plus the store currency. */
export async function fetchClosedDays(integrationId: string, timeZone: string, days: number, nowMs = Date.now()) {
  const { since, until } = closedDayRange(nowMs, timeZone, days);
  const range = `SINCE ${since} UNTIL ${until}`;
  const data = await shopifyGraphql<DailyResponse>(integrationId, DAILY_QUERY, {
    sales: `FROM sales SHOW ${SALES_COLUMNS.map(([, column]) => column).join(', ')} TIMESERIES day ${range}`,
    traffic: `FROM sessions SHOW sessions TIMESERIES day ${range}`,
  });
  for (const result of [data.sales, data.traffic]) {
    if (result.parseErrors.length || !result.tableData) throw new Error('ShopifyQL query failed: ' + result.parseErrors.join('; '));
  }
  const byDay = new Map<string, DayValues>();
  const merge = (rows: Array<Record<string, unknown>>, columns: ReadonlyArray<readonly [MetricKey, string]>) => {
    for (const row of rows) {
      const day = String(row.day).slice(0, 10);
      if (day > until) continue; // Do not rely on the query range to exclude the still-open day.
      byDay.set(day, { ...byDay.get(day), ...Object.fromEntries(columns.map(([key, column]) => [key, row[column]])) });
    }
  };
  merge(data.sales.tableData!.rows, SALES_COLUMNS);
  merge(data.traffic.tableData!.rows, [['sessions', 'sessions']]);
  return { currency: data.shop.currencyCode, byDay };
}

/** Day-grain rows for closed days. A value Shopify did not report is left out, never stored as zero. */
export function shopifyDailyBatch(
  context: BatchContext, timeZone: string, currency: string, byDay: Map<string, DayValues>,
): MetricBatch {
  const observations: MetricObservation[] = [];
  for (const [day, values] of byDay) {
    for (const [metricKey, raw] of Object.entries(values) as Array<[MetricKey, unknown]>) {
      if (raw == null || raw === '') continue;
      let value = String(raw).replace(/\.0+$/, '');
      if (POSITIVE_ONLY.has(metricKey)) value = value.replace('-', '');
      observations.push({
        metricKey, value, granularity: 'day', sourceKey: 'day:' + day, attributionKey: 'none',
        currency: MONEY.has(metricKey) ? currency : '',
        periodStart: localMidnightInstant(day, timeZone), periodEnd: localMidnightInstant(addDays(day, 1), timeZone),
      });
    }
  }
  return { integrationId: context.integrationId, sourceAccountId: context.sourceAccountId,
    platform: 'shopify', isMock: context.isMock, observations };
}

interface Refund { id: string; createdAt: string; totalRefundedSet: { shopMoney: { amount: string; currencyCode: string } }; orderId?: string }
interface RefundsResponse { orders: {
  nodes: Array<{ id?: string; refunds: Refund[] }>;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
} }

const REFUNDS_QUERY = `#graphql
  query Refunds($first: Int!, $after: String, $search: String) {
    orders(first: $first, after: $after, query: $search, sortKey: UPDATED_AT) {
      nodes { id refunds { id createdAt totalRefundedSet { shopMoney { amount currencyCode } } } }
      pageInfo { hasNextPage endCursor }
    }
  }`;

/** One page of refunds made since `since`, found through the orders updated since then. */
export async function fetchRefundsPage(integrationId: string, since: string, after: string | null) {
  const { orders } = await shopifyGraphql<RefundsResponse>(integrationId, REFUNDS_QUERY, {
    first: 50, after, search: `updated_at:>='${since}'`,
  });
  const refunds = orders.nodes.flatMap(order => order.refunds.map(refund => ({ ...refund, orderId: order.id })))
    .filter(refund => refund.createdAt >= since);
  return { refunds, nextCursor: orders.pageInfo.hasNextPage ? orders.pageInfo.endCursor : null };
}

/** Each refund is its own dated `refund:<id>` event, never folded into the day of the order it refunds. */
export function shopifyRefundBatches(context: BatchContext, refunds: Refund[]): MetricBatch[] {
  const observations: MetricObservation[] = refunds.map(refund => ({
    metricKey: 'refund_amount', granularity: 'event', attributionKey: 'none', periodStart: refund.createdAt,
    sourceKey: 'refund:' + refund.id.split('/').pop(),
    value: refund.totalRefundedSet.shopMoney.amount, currency: refund.totalRefundedSet.shopMoney.currencyCode,
    ...(refund.orderId && /^gid:\/\/shopify\/Order\/[1-9]\d{0,19}$/.test(refund.orderId) ? { parentKey: 'order:' + refund.orderId.split('/').pop() } : {}),
  }));
  const batches: MetricBatch[] = [];
  for (let i = 0; i < observations.length; i += 500) {
    batches.push({ integrationId: context.integrationId, sourceAccountId: context.sourceAccountId,
      platform: 'shopify', isMock: context.isMock, observations: observations.slice(i, i + 500) });
  }
  return batches;
}
