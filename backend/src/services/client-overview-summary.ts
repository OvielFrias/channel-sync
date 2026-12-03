import { prisma } from '../prisma.js';
import { Prisma } from '../../generated/client.js';
import { ATTRIBUTION_KEY } from './meta-metric-mapping.js';
import { emailPlatforms } from './email-platforms.js';
import { addDays, localMidnightInstant, storeDate } from './shopify-daily.js';
import {
  computeTotals, scaledToNumber, type ClientOverviewSummary, type EnabledIntegration,
} from './client-overview.js';

// The portfolio table sums a handful of series per client over two periods. Reading those rows and
// adding them in JavaScript is what made `clientsOverview` take seconds: at 500 clients the 60-day
// window holds a few hundred thousand Metric rows, and the libsql adapter spends most of the time
// turning each one into an object. The sums here are taken in SQL, grouped per client, so only the
// buckets come back.
//
// The answer has to stay identical to the per-day path in services/client-overview.ts, so that
// path's rules are reproduced here rather than approximated:
//   - a real row supersedes mock rows for the whole integration *day*, even for another metric, so
//     `real_days` holds every integration day with a real row and mock rows on those days are
//     dropped;
//   - Shopify daily rows win over order events, and events only fill days without them. Events are
//     bucketed into the client's reporting timezone, which SQLite cannot do, so they are read and
//     bucketed here, and only for integrations whose daily rows miss a day of the window;
//   - email rows in a currency other than the integration's current one are skipped;
//   - the currency sets are filled in the same order, because a mixed-currency client reports the
//     first currency seen: the integrations' own currencies, then the rows'.
// Sums stay exact integers until the final conversion, so a total differs from the old float
// accumulation only below the sixth decimal, which `cleanNum` rounds away either way.

const META_KEYS = ['ad_spend', 'impressions', 'clicks', 'conversions', 'conversion_value'] as const;
const META_CURRENCY_KEYS = new Set(['ad_spend', 'conversion_value']);
const SHOPIFY_DAILY_KEYS = ['net_sales', 'orders', 'sessions', 'gross_sales'] as const;
const SHOPIFY_CURRENCY_KEYS = new Set(['net_sales', 'gross_sales']);
const SHOPIFY_EVENT_KEYS = ['order_revenue', 'order_count', 'refund_amount'] as const;
const SHOPIFY_EVENT_CURRENCY_KEYS = new Set(['order_revenue', 'refund_amount']);
const EMAIL_KEYS = ['email_revenue', 'email_orders'] as const;
const EMAIL_CURRENCY_KEYS = new Set(['email_revenue']);

/** Clients per statement, well below SQLite's bound-variable limit. */
const CLIENTS_PER_QUERY = 200;

/** The values a client's totals need, per period. A null session count means no row said otherwise. */
interface PeriodSums {
  spend: number;
  metaRevenue: number;
  metaConversions: number;
  impressions: number;
  clicks: number;
  revenue: number;
  orders: number;
  sessions: number | null;
  emailRevenue: number | null;
  emailOrders: number | null;
}

function emptySums(): PeriodSums {
  return {
    spend: 0, metaRevenue: 0, metaConversions: 0, impressions: 0, clicks: 0,
    revenue: 0, orders: 0, sessions: null, emailRevenue: null, emailOrders: null,
  };
}

/** Adds one stored sum, already converted to its decimal value, to the period it belongs to. */
function addSum(sums: PeriodSums, metricKey: string, value: number) {
  switch (metricKey) {
    case 'ad_spend': sums.spend += value; break;
    case 'impressions': sums.impressions += value; break;
    case 'clicks': sums.clicks += value; break;
    case 'conversions': sums.metaConversions += value; break;
    case 'conversion_value': sums.metaRevenue += value; break;
    case 'net_sales': sums.revenue += value; break;
    case 'orders': sums.orders += value; break;
    case 'sessions': sums.sessions = (sums.sessions ?? 0) + value; break;
    case 'email_revenue': sums.emailRevenue = (sums.emailRevenue ?? 0) + value; break;
    case 'email_orders': sums.emailOrders = (sums.emailOrders ?? 0) + value; break;
  }
}

/** One grouped row: a client's stored sums for one metric, scale and currency. */
interface SumRow {
  clientId: string;
  metricKey: string;
  scale: unknown;
  currency: string;
  /** Null when the group has no row in that period, which is how "no sessions stored" differs from 0. */
  currentValue: unknown | null;
  previousValue: unknown | null;
  sawMock: unknown;
  /**
   * `integrationId|sourceKey|id` of the group's earliest row, which is the order the per-day path
   * reads rows in and therefore the order currencies enter its sets.
   */
  firstAt: string;
}

/**
 * Per-client sums for one platform over both periods in a single pass. When the scope can hold mock
 * rows, `real_days` names the integration days that have a real row and the mock rows on those days
 * are dropped, which is the per-day path's real-over-mock rule.
 */
function platformSums(clientIds: string[], scope: {
  platform: string;
  metricKeys: readonly string[];
  attributionKeys?: readonly string[];
  prevFrom: string;
  from: string;
  to: string;
  hasMockRows: boolean;
}) {
  const startKey = 'day:' + scope.prevFrom;
  const splitKey = 'day:' + scope.from;
  const endKey = 'day:' + scope.to;
  const attribution = scope.attributionKeys
    ? Prisma.sql`AND m."attributionKey" IN (${Prisma.join([...scope.attributionKeys])})`
    : Prisma.empty;
  const realDays = Prisma.sql`
    WITH real_days AS (
      SELECT DISTINCT m."integrationId" AS "integrationId", m."sourceKey" AS "sourceKey"
      FROM "Metric" m
      JOIN "Integration" i ON i."id" = m."integrationId"
      WHERE i."clientId" IN (${Prisma.join(clientIds)})
        AND i."platform" = ${scope.platform} AND i."enabled" = 1
        AND m."granularity" = 'day'
        AND m."metricKey" IN (${Prisma.join([...scope.metricKeys])})
        ${attribution}
        AND m."sourceKey" >= ${startKey} AND m."sourceKey" <= ${endKey}
        AND m."isMock" = 0
    )`;
  const skipMock = Prisma.sql`
    LEFT JOIN real_days rd ON rd."integrationId" = m."integrationId" AND rd."sourceKey" = m."sourceKey"`;
  return Prisma.sql`
    ${scope.hasMockRows ? realDays : Prisma.empty}
    SELECT i."clientId" AS "clientId",
           m."metricKey" AS "metricKey",
           m."scale" AS "scale",
           m."currency" AS "currency",
           SUM(CASE WHEN m."sourceKey" < ${splitKey} THEN m."valueScaled" ELSE NULL END) AS "previousValue",
           SUM(CASE WHEN m."sourceKey" >= ${splitKey} THEN m."valueScaled" ELSE NULL END) AS "currentValue",
           MAX(CASE WHEN m."isMock" = 1 THEN 1 ELSE 0 END) AS "sawMock",
           MIN(i."id" || '|' || m."sourceKey" || '|' || m."id") AS "firstAt"
    FROM "Metric" m
    JOIN "Integration" i ON i."id" = m."integrationId"
    ${scope.hasMockRows ? skipMock : Prisma.empty}
    WHERE i."clientId" IN (${Prisma.join(clientIds)})
      AND i."platform" = ${scope.platform} AND i."enabled" = 1
      AND m."granularity" = 'day'
      AND m."metricKey" IN (${Prisma.join([...scope.metricKeys])})
      ${attribution}
      AND m."sourceKey" >= ${startKey} AND m."sourceKey" <= ${endKey}
      ${scope.hasMockRows ? Prisma.sql`AND (m."isMock" = 0 OR rd."integrationId" IS NULL)` : Prisma.empty}
    GROUP BY i."clientId", m."metricKey", m."scale", m."currency"
    ORDER BY i."clientId", m."metricKey", m."currency"`;
}

/** Email day totals: never mock, and only in the currency the account currently reports. */
function emailSums(clientIds: string[], prevFrom: string, from: string, to: string) {
  const startKey = 'day:' + prevFrom;
  const splitKey = 'day:' + from;
  const endKey = 'day:' + to;
  return Prisma.sql`
    SELECT i."clientId" AS "clientId",
           m."metricKey" AS "metricKey",
           m."scale" AS "scale",
           m."currency" AS "currency",
           SUM(CASE WHEN m."sourceKey" < ${splitKey} THEN m."valueScaled" ELSE NULL END) AS "previousValue",
           SUM(CASE WHEN m."sourceKey" >= ${splitKey} THEN m."valueScaled" ELSE NULL END) AS "currentValue",
           MAX(0) AS "sawMock",
           MIN(i."id" || '|' || m."sourceKey" || '|' || m."id") AS "firstAt"
    FROM "Metric" m
    JOIN "Integration" i ON i."id" = m."integrationId"
    WHERE i."clientId" IN (${Prisma.join(clientIds)})
      AND i."platform" IN (${Prisma.join([...emailPlatforms])}) AND i."enabled" = 1
      AND m."granularity" = 'day' AND m."attributionKey" = 'total' AND m."isMock" = 0
      AND m."metricKey" IN (${Prisma.join([...EMAIL_KEYS])})
      AND m."sourceKey" >= ${startKey} AND m."sourceKey" <= ${endKey}
      AND (m."currency" = '' OR m."currency" = i."currency")
    GROUP BY i."clientId", m."metricKey", m."scale", m."currency"
    ORDER BY i."clientId", m."metricKey", m."currency"`;
}

/** The Shopify integrations whose daily rows do not name every day of the two periods. */
async function shopifyDailyGaps(clientIds: string[], prevFrom: string, to: string, expectedDays: number) {
  return prisma.$queryRaw<Array<{ integrationId: string }>>(Prisma.sql`
    SELECT i."id" AS "integrationId"
    FROM "Integration" i
    LEFT JOIN (
      SELECT m."integrationId" AS "integrationId", COUNT(DISTINCT m."sourceKey") AS "days"
      FROM "Metric" m
      JOIN "Integration" s ON s."id" = m."integrationId"
      WHERE s."clientId" IN (${Prisma.join(clientIds)})
        AND s."enabled" = 1 AND s."platform" = 'shopify'
        AND m."granularity" = 'day'
        AND m."metricKey" IN (${Prisma.join([...SHOPIFY_DAILY_KEYS])})
        AND m."sourceKey" >= ${'day:' + prevFrom} AND m."sourceKey" <= ${'day:' + to}
      GROUP BY m."integrationId"
    ) covered ON covered."integrationId" = i."id"
    WHERE i."clientId" IN (${Prisma.join(clientIds)})
      AND i."enabled" = 1 AND i."platform" = 'shopify'
      AND COALESCE(covered."days", 0) < ${expectedDays}`);
}

/** The days, in `YYYY-MM-DD`, an integration has daily rows for inside the window. */
async function shopifyDailyDays(integrationIds: string[], prevFrom: string, to: string) {
  const rows = await prisma.$queryRaw<Array<{ integrationId: string; sourceKey: string }>>(Prisma.sql`
    SELECT m."integrationId" AS "integrationId", m."sourceKey" AS "sourceKey"
    FROM "Metric" m
    WHERE m."integrationId" IN (${Prisma.join(integrationIds)})
      AND m."granularity" = 'day'
      AND m."metricKey" IN (${Prisma.join([...SHOPIFY_DAILY_KEYS])})
      AND m."sourceKey" >= ${'day:' + prevFrom} AND m."sourceKey" <= ${'day:' + to}
    GROUP BY m."integrationId", m."sourceKey"`);
  const byIntegration = new Map<string, Set<string>>();
  for (const row of rows) {
    const days = byIntegration.get(row.integrationId) ?? new Set<string>();
    days.add(row.sourceKey.slice('day:'.length));
    byIntegration.set(row.integrationId, days);
  }
  return byIntegration;
}

interface EventRow {
  integrationId: string;
  metricKey: string;
  periodStart: Date;
  valueScaled: unknown;
  scale: unknown;
  currency: string;
  isMock: unknown;
  id: string;
}

/** Order and refund events of the given integrations, oldest first, inside the given instants. */
function shopifyEvents(integrationIds: string[], fromMs: number, toMs: number) {
  return prisma.$queryRaw<EventRow[]>(Prisma.sql`
    SELECT m."integrationId" AS "integrationId",
           m."metricKey" AS "metricKey",
           m."periodStart" AS "periodStart",
           m."valueScaled" AS "valueScaled",
           m."scale" AS "scale",
           m."currency" AS "currency",
           m."isMock" AS "isMock",
           m."id" AS "id"
    FROM "Metric" m
    WHERE m."integrationId" IN (${Prisma.join(integrationIds)})
      AND m."granularity" = 'event'
      AND m."metricKey" IN (${Prisma.join([...SHOPIFY_EVENT_KEYS])})
      AND m."periodStart" >= ${new Date(fromMs)} AND m."periodStart" < ${new Date(toMs)}
    ORDER BY m."periodStart" ASC, m."id" ASC`);
}

/** Currencies in the order they were first seen, with the sort key that decides that order. */
type CurrencyOrder = Map<string, string>;

interface ClientTotals {
  current: PeriodSums;
  previous: PeriodSums;
  metaCurrencies: CurrencyOrder;
  shopifyCurrencies: CurrencyOrder;
  emailCurrencies: CurrencyOrder;
  isMock: boolean;
}

function noteCurrency(order: CurrencyOrder, currency: string, firstAt: string) {
  if (!currency) return;
  if (!order.has(currency)) order.set(currency, firstAt);
}

function totalsOf(sums: PeriodSums) {
  // The per-day path rounds each day and then the total. Every stored value carries at most six
  // decimals, so these sums are exact to six decimals and rounding once gives the same numbers.
  return computeTotals([{
    date: '', spend: sums.spend, metaRevenue: sums.metaRevenue, metaConversions: sums.metaConversions,
    impressions: sums.impressions, clicks: sums.clicks, revenue: sums.revenue, orders: sums.orders,
    sessions: sums.sessions, emailRevenue: sums.emailRevenue, emailOrders: sums.emailOrders,
    emailSends: null,
  }]);
}

/** The reported currency: the only one in use, else the first platform's first currency. */
function reportedCurrency(totals: ClientTotals) {
  // The per-day path keeps three sets and merges them in this order, so a client mixing currencies
  // reports Shopify's first, then Meta's, then the email account's.
  const all = [...new Set([
    ...totals.shopifyCurrencies.keys(), ...totals.metaCurrencies.keys(), ...totals.emailCurrencies.keys(),
  ])];
  if (all.length === 0) return { currency: null, mixedCurrency: false };
  return { currency: all[0]!, mixedCurrency: all.length > 1 };
}

function latestDataAt(integrations: EnabledIntegration[], lastByIntegration: Map<string, string>) {
  let latest: string | null = null;
  let latestMs = -Infinity;
  for (const integration of integrations) {
    const at = lastByIntegration.get(integration.id);
    if (!at) continue;
    const ms = Date.parse(at);
    if (ms > latestMs) {
      latestMs = ms;
      latest = at;
    }
  }
  return latest;
}

/**
 * Adds the order and refund events that stand in for a missing daily row, exactly as the per-day
 * path does: chosen per *integration* and reporting-timezone day (real rows superseding mock ones),
 * and only on days of the window where that integration has no daily row.
 */
function addEventFallback(params: {
  totals: ClientTotals;
  events: EventRow[];
  reportingTimezone: string;
  from: string;
  to: string;
  prevFrom: string;
  dailyDays: Map<string, Set<string>>;
}) {
  const { totals, events, reportingTimezone, from, to, prevFrom, dailyDays } = params;
  const byIntegrationDay = new Map<string, EventRow[]>();
  for (const event of events) {
    const day = storeDate(event.periodStart.getTime(), reportingTimezone);
    if (day < prevFrom || day > to) continue;
    const key = event.integrationId + ':' + day;
    const rows = byIntegrationDay.get(key) ?? [];
    rows.push(event);
    byIntegrationDay.set(key, rows);
  }
  for (const [key, rows] of byIntegrationDay) {
    const integrationId = key.slice(0, key.indexOf(':'));
    const day = key.slice(key.indexOf(':') + 1);
    if (dailyDays.get(integrationId)?.has(day)) continue;
    const real = rows.filter(row => !row.isMock);
    if (real.length === 0) totals.isMock = true;
    const sums = day < from ? totals.previous : totals.current;
    for (const row of real.length > 0 ? real : rows) {
      if (SHOPIFY_EVENT_CURRENCY_KEYS.has(row.metricKey)) {
        noteCurrency(totals.shopifyCurrencies, row.currency, row.periodStart.toISOString() + '|' + row.id);
      }
      const value = scaledToNumber(BigInt(row.valueScaled as bigint), Number(row.scale));
      if (row.metricKey === 'order_revenue') sums.revenue += value;
      else if (row.metricKey === 'refund_amount') sums.revenue -= value;
      else if (row.metricKey === 'order_count') sums.orders += value;
    }
  }
}

/**
 * The dashboard summary of every given client, read as grouped SQL sums instead of one row per
 * metric-and-day.
 */
export async function fetchClientsOverview(params: {
  clients: Array<{ id: string; reportingTimezone: string }>;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
}): Promise<ClientOverviewSummary[]> {
  const { clients, from, to, prevFrom, prevTo } = params;
  if (clients.length === 0) return [];

  const expectedDays = Math.round(
    (Date.parse(to + 'T00:00:00Z') - Date.parse(prevFrom + 'T00:00:00Z')) / 86_400_000,
  ) + 1;
  const summaries = new Map<string, ClientOverviewSummary>();

  for (let start = 0; start < clients.length; start += CLIENTS_PER_QUERY) {
    const chunk = clients.slice(start, start + CLIENTS_PER_QUERY);
    const clientIds = chunk.map(client => client.id);

    const integrations: Array<EnabledIntegration & { clientId: string }> = await prisma.integration.findMany({
      where: { clientId: { in: clientIds }, enabled: true },
      select: { id: true, clientId: true, platform: true, sourceAccountId: true, sourceTimezone: true, currency: true },
      orderBy: { id: 'asc' },
    });
    const integrationIds = integrations.map(integration => integration.id);
    const byClient = new Map<string, Array<EnabledIntegration & { clientId: string }>>(chunk.map(client => [client.id, []]));
    for (const integration of integrations) byClient.get(integration.clientId)?.push(integration);

    // The per-day path's last-data read: a real row wins over mock rows for an integration. One
    // grouped pass answers both halves, which is far cheaper than two separate groupBys over every
    // stored row of these integrations.
    const lastRows = integrationIds.length === 0 ? [] : await prisma.$queryRaw<Array<{
      integrationId: string; realAt: Date | null; anyAt: Date | null;
    }>>(Prisma.sql`
      SELECT m."integrationId" AS "integrationId",
             MAX(CASE WHEN m."isMock" = 0 THEN m."periodStart" ELSE NULL END) AS "realAt",
             MAX(m."periodStart") AS "anyAt"
      FROM "Metric" m
      WHERE m."integrationId" IN (${Prisma.join(integrationIds)})
      GROUP BY m."integrationId"`);
    const lastByIntegration = new Map<string, string>();
    for (const row of lastRows) {
      // The per-day path reads the mock maximum, then overwrites it with the real maximum when
      // there is one, so a real row wins even against a newer mock row.
      const at = row.realAt ?? row.anyAt;
      if (at) lastByIntegration.set(row.integrationId, new Date(at).toISOString());
    }

    const totals = new Map<string, ClientTotals>(clientIds.map(clientId => [clientId, {
      current: emptySums(), previous: emptySums(),
      metaCurrencies: new Map(), shopifyCurrencies: new Map(), emailCurrencies: new Map(), isMock: false,
    }]));

    // Mock rows only need the real-over-mock join above when this scope has any at all.
    const hasMockRows = integrationIds.length > 0 && (await prisma.metric.findFirst({
      where: { integrationId: { in: integrationIds }, isMock: true }, select: { id: true },
    })) !== null;

    // The integrations' own currencies are seen first, exactly as the per-day path adds them before
    // reading any row.
    for (const client of chunk) {
      const sum = totals.get(client.id)!;
      for (const integration of byClient.get(client.id)!) {
        const currency = integration.currency?.trim();
        if (!currency) continue;
        if (integration.platform === 'meta_ads') noteCurrency(sum.metaCurrencies, currency, '');
        else if (integration.platform === 'shopify') noteCurrency(sum.shopifyCurrencies, currency, '');
        else if ((emailPlatforms as readonly string[]).includes(integration.platform)) noteCurrency(sum.emailCurrencies, currency, '');
      }
    }

    const [metaRows, shopifyRows, emailRows] = await Promise.all([
      prisma.$queryRaw<SumRow[]>(platformSums(clientIds, {
        platform: 'meta_ads', metricKeys: META_KEYS, attributionKeys: [ATTRIBUTION_KEY, 'none'], prevFrom, from, to, hasMockRows,
      })),
      prisma.$queryRaw<SumRow[]>(platformSums(clientIds, {
        platform: 'shopify', metricKeys: SHOPIFY_DAILY_KEYS, prevFrom, from, to, hasMockRows,
      })),
      prisma.$queryRaw<SumRow[]>(emailSums(clientIds, prevFrom, from, to)),
    ]);

    const record = (rows: SumRow[], currencyKeys: Set<string> | null, order: (client: ClientTotals) => CurrencyOrder) => {
      // The per-day path adds rows in `integrationId, sourceKey, id` order, so that is the order
      // currencies enter its sets. The groups arrive sorted by metric, so they are re-sorted here.
      const byFirstSeen = [...rows].sort((a, b) => (a.firstAt < b.firstAt ? -1 : a.firstAt > b.firstAt ? 1 : 0));
      for (const row of rows) {
        const client = totals.get(row.clientId);
        if (!client) continue;
        const scale = Number(row.scale);
        if (row.currentValue !== null) addSum(client.current, row.metricKey, scaledToNumber(BigInt(row.currentValue as bigint), scale));
        if (row.previousValue !== null) addSum(client.previous, row.metricKey, scaledToNumber(BigInt(row.previousValue as bigint), scale));
        if (Number(row.sawMock) !== 0) client.isMock = true;
      }
      for (const row of byFirstSeen) {
        const client = totals.get(row.clientId);
        // Only the money series carry a currency.
        if (client && currencyKeys?.has(row.metricKey)) noteCurrency(order(client), row.currency, row.firstAt);
      }
    };
    record(metaRows, META_CURRENCY_KEYS, client => client.metaCurrencies);
    record(shopifyRows, SHOPIFY_CURRENCY_KEYS, client => client.shopifyCurrencies);
    record(emailRows, EMAIL_CURRENCY_KEYS, client => client.emailCurrencies);

    await addShopifyEvents({
      chunk, totals, integrations, from, to, prevFrom, expectedDays,
    });

    for (const client of chunk) {
      const sum = totals.get(client.id)!;
      const clientIntegrations = byClient.get(client.id)!;
      summaries.set(client.id, {
        ...reportedCurrency(sum),
        clientId: client.id,
        isMock: sum.isMock,
        hasShopify: clientIntegrations.some(integration => integration.platform === 'shopify'),
        hasMeta: clientIntegrations.some(integration => integration.platform === 'meta_ads'),
        totals: totalsOf(sum.current),
        previousTotals: totalsOf(sum.previous),
        lastDataAt: latestDataAt(clientIntegrations, lastByIntegration),
      });
    }
  }

  return clients.map(client => summaries.get(client.id)!);
}

/**
 * Reads the order events of the Shopify integrations whose daily rows miss a day, and lets them
 * fill the days those integrations' own rows do not cover.
 */
async function addShopifyEvents(params: {
  chunk: Array<{ id: string; reportingTimezone: string }>;
  totals: Map<string, ClientTotals>;
  integrations: Array<EnabledIntegration & { clientId: string }>;
  from: string;
  to: string;
  prevFrom: string;
  expectedDays: number;
}) {
  const { chunk, totals, integrations, from, to, prevFrom, expectedDays } = params;
  const gaps = await shopifyDailyGaps(chunk.map(client => client.id), prevFrom, to, expectedDays);
  if (gaps.length === 0) return;

  const gapIntegrationIds = gaps.map(row => row.integrationId);
  const gapSet = new Set(gapIntegrationIds);
  const days = await shopifyDailyDays(gapIntegrationIds, prevFrom, to);

  // The widest instant window any of these clients can bucket an event into.
  let fromMs = Infinity;
  let toMs = -Infinity;
  for (const integration of integrations) {
    if (!gapSet.has(integration.id)) continue;
    const client = chunk.find(candidate => candidate.id === integration.clientId)!;
    fromMs = Math.min(fromMs, Date.parse(localMidnightInstant(prevFrom, client.reportingTimezone)));
    toMs = Math.max(toMs, Date.parse(localMidnightInstant(addDays(to, 1), client.reportingTimezone)));
  }
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return;

  const events = await shopifyEvents(gapIntegrationIds, fromMs, toMs);
  if (events.length === 0) return;
  const eventsByIntegration = new Map<string, EventRow[]>();
  for (const event of events) {
    const rows = eventsByIntegration.get(event.integrationId) ?? [];
    rows.push(event);
    eventsByIntegration.set(event.integrationId, rows);
  }

  for (const client of chunk) {
    const clientIntegrationIds = integrations
      .filter(integration => integration.clientId === client.id)
      .map(integration => integration.id);
    const relevant = clientIntegrationIds.flatMap(id => eventsByIntegration.get(id) ?? []);
    if (relevant.length === 0) continue;
    addEventFallback({
      totals: totals.get(client.id)!,
      events: relevant,
      reportingTimezone: client.reportingTimezone,
      from, to, prevFrom,
      dailyDays: days,
    });
  }
}
