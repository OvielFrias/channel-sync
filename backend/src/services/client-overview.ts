import { badInput } from '../access.js';
import { prisma } from '../prisma.js';
import { decimalText } from '../shopify-resolvers.js';
import { addDays, localMidnightInstant, storeDate } from './shopify-daily.js';

import { BUSINESS_HEALTH_FORMULA_VERSION, isBusinessHealthSnapshotStale } from './client-business-health.js';
import { emailPlatforms } from './email-platforms.js';
import { ATTRIBUTION_KEY } from './meta-metric-mapping.js';
export { ATTRIBUTION_KEY } from './meta-metric-mapping.js';

export interface EnabledIntegration {
  id: string;
  platform: string;
  sourceAccountId: string;
  sourceTimezone: string;
  currency: string | null;
}

export interface MetricRowData {
  id?: string;
  integrationId: string;
  metricKey: string;
  granularity: string;
  sourceKey: string;
  attributionKey: string;
  periodStart: Date;
  valueScaled: bigint;
  scale: number;
  currency: string;
  isMock: boolean;
}

export interface ClientOverviewDay {
  date: string;
  spend: number;
  metaRevenue: number;
  metaConversions: number;
  impressions: number;
  clicks: number;
  revenue: number;
  orders: number;
  sessions: number | null;
  // Null when the client has no email integration or the vendor stored no row for the day.
  emailRevenue: number | null;
  emailOrders: number | null;
  // Campaigns sent that day in the reporting timezone; null without an email integration.
  emailSends: number | null;
}

export interface ClientOverviewTotals {
  spend: number;
  revenue: number;
  orders: number;
  metaRevenue: number;
  metaConversions: number;
  impressions: number;
  clicks: number;
  sessions: number | null;
  mer: number | null;
  blendedCpa: number | null;
  aov: number | null;
  metaRoas: number | null;
  ctr: number | null;
  cpm: number | null;
  conversionRate: number | null;
  emailRevenue: number | null;
  emailOrders: number | null;
}

/** A campaign send inside the overview range, dated in the client's reporting timezone. */
export interface OverviewEmailSend {
  date: string;
  name: string | null;
  activityId: string;
}

export interface EmailSendRow {
  id: string;
  integrationId: string;
  name: string | null;
  sentAt: Date;
}

export interface ClientChannelSummary {
  integrationId: string;
  platform: string;
  sourceAccountId: string;
  spend: number;
  revenue: number;
  orders: number;
  lastDataAt: string | null;
}

export interface ClientOverviewResult {
  clientId: string;
  from: string;
  to: string;
  currency: string | null;
  mixedCurrency: boolean;
  isMock: boolean;
  hasShopify: boolean;
  hasMeta: boolean;
  hasEmail: boolean;
  days: ClientOverviewDay[];
  emailCampaigns: OverviewEmailSend[];
  totals: ClientOverviewTotals;
  previousTotals: ClientOverviewTotals;
  channels: ClientChannelSummary[];
  lastDataAt: string | null;
}

export interface ClientOverviewSummary {
  clientId: string;
  currency: string | null;
  mixedCurrency: boolean;
  isMock: boolean;
  hasShopify: boolean;
  hasMeta: boolean;
  totals: ClientOverviewTotals;
  previousTotals: ClientOverviewTotals;
  lastDataAt: string | null;
}

export function toClientOverviewSummary(overview: ClientOverviewResult): ClientOverviewSummary {
  return {
    clientId: overview.clientId,
    currency: overview.currency,
    mixedCurrency: overview.mixedCurrency,
    isMock: overview.isMock,
    hasShopify: overview.hasShopify,
    hasMeta: overview.hasMeta,
    totals: overview.totals,
    previousTotals: overview.previousTotals,
    lastDataAt: overview.lastDataAt,
  };
}

function isEmailPlatform(platform: string): boolean {
  return (emailPlatforms as readonly string[]).includes(platform);
}

export function cleanNum(n: number): number {
  return Math.round((n + Number.EPSILON) * 1e6) / 1e6;
}

export function scaledToNumber(scaled: bigint, scale: number): number {
  return Number(decimalText(scaled, scale));
}

export function validateOverviewDates(from: string, to: string): { daysCount: number; prevFrom: string; prevTo: string } {
  const isDate = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text);
  if (!isDate(from) || !isDate(to)) {
    return badInput('from and to must be YYYY-MM-DD dates');
  }
  const fromMs = Date.parse(from + 'T00:00:00Z');
  const toMs = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return badInput('from and to must be valid calendar dates');
  }
  if (new Date(fromMs).toISOString().slice(0, 10) !== from || new Date(toMs).toISOString().slice(0, 10) !== to) {
    return badInput('from and to must be valid calendar dates');
  }
  if (from > to) {
    return badInput('from must be on or before to');
  }
  const daysCount = Math.round((toMs - fromMs) / 86_400_000) + 1;
  if (daysCount > 366) {
    return badInput('Date range cannot exceed 366 days');
  }
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(from, -daysCount);
  // The comparison period and the day after `to` are read too, converted to the client's local
  // midnight, and date arithmetic leaves the four-digit window below 0001 or above 9999
  // (addDays then yields "+010000-01", which neither the range walk nor Prisma can use). So a
  // range has to leave a day on both sides of the calendar the rest of the code can represent.
  if (![...[prevFrom, prevTo, addDays(to, 1)].map(isFourDigitDay)].every(Boolean)
    || prevFrom < '0001-01-02' || to > '9999-12-30') {
    return badInput('Date range must stay between 0001-01-02 and 9999-12-30');
  }
  return { daysCount, prevFrom, prevTo };
}

function isFourDigitDay(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text);
}

export function generateDateRange(from: string, to: string): string[] {
  const fromMs = Date.parse(from + 'T00:00:00Z');
  const toMs = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) return [];
  // The length comes from the timestamps, not from comparing formatted days: addDays leaves the
  // four-digit window past 9999-12-31 and such a day never sorts after `to`, so walking the
  // strings could spin forever. Callers validate the range first, so this is a bounded walk.
  const days = Math.round((toMs - fromMs) / 86_400_000);
  return Array.from({ length: days + 1 }, (_, index) => addDays(from, index));
}

export function computeTotals(days: ClientOverviewDay[]): ClientOverviewTotals {
  let spend = 0;
  let revenue = 0;
  let orders = 0;
  let metaRevenue = 0;
  let metaConversions = 0;
  let impressions = 0;
  let clicks = 0;
  let hasSessions = false;
  let totalSessions = 0;
  let emailRevenue: number | null = null;
  let emailOrders: number | null = null;

  for (const day of days) {
    spend += day.spend;
    revenue += day.revenue;
    orders += day.orders;
    metaRevenue += day.metaRevenue;
    metaConversions += day.metaConversions;
    impressions += day.impressions;
    clicks += day.clicks;
    if (day.sessions !== null) {
      hasSessions = true;
      totalSessions += day.sessions;
    }
    if (day.emailRevenue !== null) emailRevenue = (emailRevenue ?? 0) + day.emailRevenue;
    if (day.emailOrders !== null) emailOrders = (emailOrders ?? 0) + day.emailOrders;
  }

  spend = cleanNum(spend);
  revenue = cleanNum(revenue);
  orders = cleanNum(orders);
  metaRevenue = cleanNum(metaRevenue);
  metaConversions = cleanNum(metaConversions);
  impressions = cleanNum(impressions);
  clicks = cleanNum(clicks);
  const sessions = hasSessions ? cleanNum(totalSessions) : null;

  const mer = spend > 0 ? cleanNum(revenue / spend) : null;
  const blendedCpa = orders > 0 ? cleanNum(spend / orders) : null;
  const aov = orders > 0 ? cleanNum(revenue / orders) : null;
  const metaRoas = spend > 0 ? cleanNum(metaRevenue / spend) : null;
  const ctr = impressions > 0 ? cleanNum((clicks / impressions) * 100) : null;
  const cpm = impressions > 0 ? cleanNum((spend / impressions) * 1000) : null;
  const conversionRate = sessions !== null && sessions > 0 ? cleanNum((orders / sessions) * 100) : null;

  return {
    spend,
    revenue,
    orders,
    metaRevenue,
    metaConversions,
    impressions,
    clicks,
    sessions,
    mer,
    blendedCpa,
    aov,
    metaRoas,
    ctr,
    cpm,
    conversionRate,
    emailRevenue: emailRevenue === null ? null : cleanNum(emailRevenue),
    emailOrders: emailOrders === null ? null : cleanNum(emailOrders),
  };
}

export function buildClientOverview(params: {
  clientId: string;
  reportingTimezone: string;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  integrations: EnabledIntegration[];
  metaRows: MetricRowData[];
  shopifyDailyRows: MetricRowData[];
  shopifyEventRows: MetricRowData[];
  emailRows?: MetricRowData[];
  emailSends?: EmailSendRow[];
  lastDataAtByIntegration: Map<string, string | null>;
}): ClientOverviewResult {
  const metaIntegrations = params.integrations.filter(i => i.platform === 'meta_ads');
  const shopifyIntegrations = params.integrations.filter(i => i.platform === 'shopify');
  const emailIntegrations = params.integrations.filter(i => isEmailPlatform(i.platform));
  const hasShopify = shopifyIntegrations.length > 0;
  const hasMeta = metaIntegrations.length > 0;
  const hasEmail = emailIntegrations.length > 0;

  let anyMockUsed = false;
  const shopifyCurrencies = new Set<string>();
  const metaCurrencies = new Set<string>();
  const emailCurrencies = new Set<string>();

  for (const i of params.integrations) {
    if (i.currency && i.currency.trim()) {
      if (i.platform === 'shopify') shopifyCurrencies.add(i.currency.trim());
      else if (i.platform === 'meta_ads') metaCurrencies.add(i.currency.trim());
      else if (isEmailPlatform(i.platform)) emailCurrencies.add(i.currency.trim());
    }
  }

  // 1. Group Meta rows by integrationId + ':' + day
  const metaRowsByKey = new Map<string, MetricRowData[]>();
  for (const row of params.metaRows) {
    if (row.sourceKey.startsWith('day:')) {
      const day = row.sourceKey.slice(4);
      const key = row.integrationId + ':' + day;
      const arr = metaRowsByKey.get(key) ?? [];
      arr.push(row);
      metaRowsByKey.set(key, arr);
    }
  }

  const metaChosenByKey = new Map<string, MetricRowData[]>();
  const metaIsMockByKey = new Map<string, boolean>();
  for (const [key, rows] of metaRowsByKey) {
    const realRows = rows.filter(r => !r.isMock);
    if (realRows.length > 0) {
      metaChosenByKey.set(key, realRows);
      metaIsMockByKey.set(key, false);
      for (const r of realRows) {
        if (r.currency && ['ad_spend', 'conversion_value'].includes(r.metricKey)) {
          metaCurrencies.add(r.currency);
        }
      }
    } else {
      metaChosenByKey.set(key, rows);
      metaIsMockByKey.set(key, true);
      for (const r of rows) {
        if (r.currency && ['ad_spend', 'conversion_value'].includes(r.metricKey)) {
          metaCurrencies.add(r.currency);
        }
      }
    }
  }

  // 2. Group Shopify daily rows by integrationId + ':' + day
  const shopifyDailyByKey = new Map<string, MetricRowData[]>();
  for (const row of params.shopifyDailyRows) {
    if (row.sourceKey.startsWith('day:')) {
      const day = row.sourceKey.slice(4);
      const key = row.integrationId + ':' + day;
      const arr = shopifyDailyByKey.get(key) ?? [];
      arr.push(row);
      shopifyDailyByKey.set(key, arr);
    }
  }

  const shopifyDailyChosenByKey = new Map<string, MetricRowData[]>();
  const shopifyDailyIsMockByKey = new Map<string, boolean>();
  for (const [key, rows] of shopifyDailyByKey) {
    const realRows = rows.filter(r => !r.isMock);
    if (realRows.length > 0) {
      shopifyDailyChosenByKey.set(key, realRows);
      shopifyDailyIsMockByKey.set(key, false);
      for (const r of realRows) {
        if (r.currency && ['net_sales', 'gross_sales'].includes(r.metricKey)) {
          shopifyCurrencies.add(r.currency);
        }
      }
    } else {
      shopifyDailyChosenByKey.set(key, rows);
      shopifyDailyIsMockByKey.set(key, true);
      for (const r of rows) {
        if (r.currency && ['net_sales', 'gross_sales'].includes(r.metricKey)) {
          shopifyCurrencies.add(r.currency);
        }
      }
    }
  }

  // 3. Group Shopify event rows by integrationId + ':' + day (bucketed in client reporting timezone)
  const shopifyEventsByKey = new Map<string, MetricRowData[]>();
  for (const row of params.shopifyEventRows) {
    const day = storeDate(row.periodStart.getTime(), params.reportingTimezone);
    const key = row.integrationId + ':' + day;
    const arr = shopifyEventsByKey.get(key) ?? [];
    arr.push(row);
    shopifyEventsByKey.set(key, arr);
  }

  const shopifyEventsChosenByKey = new Map<string, MetricRowData[]>();
  const shopifyEventsIsMockByKey = new Map<string, boolean>();
  for (const [key, rows] of shopifyEventsByKey) {
    const realRows = rows.filter(r => !r.isMock);
    if (realRows.length > 0) {
      shopifyEventsChosenByKey.set(key, realRows);
      shopifyEventsIsMockByKey.set(key, false);
      for (const r of realRows) {
        if (r.currency && ['order_revenue', 'refund_amount'].includes(r.metricKey)) {
          shopifyCurrencies.add(r.currency);
        }
      }
    } else {
      shopifyEventsChosenByKey.set(key, rows);
      shopifyEventsIsMockByKey.set(key, true);
      for (const r of rows) {
        if (r.currency && ['order_revenue', 'refund_amount'].includes(r.metricKey)) {
          shopifyCurrencies.add(r.currency);
        }
      }
    }
  }

  // 4. Email day totals (attributionKey 'total', keyed by the vendor's own day) and campaign sends
  // bucketed in the client's reporting timezone. Rows in a currency other than the integration's
  // current one are left over from an earlier account currency and are skipped.
  const emailCurrencyById = new Map(emailIntegrations.map(i => [i.id, i.currency ?? '']));
  const emailByDay = new Map<string, { revenue: number | null; orders: number | null }>();
  for (const row of params.emailRows ?? []) {
    const integrationCurrency = emailCurrencyById.get(row.integrationId);
    if (integrationCurrency === undefined || row.isMock || !row.sourceKey.startsWith('day:')) continue;
    if (row.currency !== '' && row.currency !== integrationCurrency) continue;
    const day = row.sourceKey.slice(4);
    const entry = emailByDay.get(day) ?? { revenue: null, orders: null };
    const val = scaledToNumber(row.valueScaled, row.scale);
    if (row.metricKey === 'email_revenue') entry.revenue = (entry.revenue ?? 0) + val;
    else if (row.metricKey === 'email_orders') entry.orders = (entry.orders ?? 0) + val;
    emailByDay.set(day, entry);
  }
  const emailSendsByDay = new Map<string, OverviewEmailSend[]>();
  const sends = [...(params.emailSends ?? [])].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime() || a.id.localeCompare(b.id));
  for (const send of sends) {
    if (!emailCurrencyById.has(send.integrationId)) continue;
    const date = storeDate(send.sentAt.getTime(), params.reportingTimezone);
    const list = emailSendsByDay.get(date) ?? [];
    list.push({ date, name: send.name, activityId: send.id });
    emailSendsByDay.set(date, list);
  }

  function computeDay(d: string): ClientOverviewDay {
    let spend = 0;
    let metaRevenue = 0;
    let metaConversions = 0;
    let impressions = 0;
    let clicks = 0;
    let revenue = 0;
    let orders = 0;
    let daySessions: number | null = null;

    for (const metaInt of metaIntegrations) {
      const key = metaInt.id + ':' + d;
      const rows = metaChosenByKey.get(key);
      if (rows && rows.length > 0) {
        if (metaIsMockByKey.get(key)) anyMockUsed = true;
        for (const row of rows) {
          const val = scaledToNumber(row.valueScaled, row.scale);
          if (row.metricKey === 'ad_spend') spend += val;
          else if (row.metricKey === 'conversion_value') metaRevenue += val;
          else if (row.metricKey === 'conversions') metaConversions += val;
          else if (row.metricKey === 'impressions') impressions += val;
          else if (row.metricKey === 'clicks') clicks += val;
        }
      }
    }

    for (const shopifyInt of shopifyIntegrations) {
      const key = shopifyInt.id + ':' + d;
      const dailyRows = shopifyDailyChosenByKey.get(key);
      if (dailyRows && dailyRows.length > 0) {
        if (shopifyDailyIsMockByKey.get(key)) anyMockUsed = true;
        for (const row of dailyRows) {
          const val = scaledToNumber(row.valueScaled, row.scale);
          if (row.metricKey === 'net_sales') revenue += val;
          else if (row.metricKey === 'orders') orders += val;
          else if (row.metricKey === 'sessions') {
            daySessions = (daySessions ?? 0) + val;
          }
        }
      } else {
        const eventRows = shopifyEventsChosenByKey.get(key);
        if (eventRows && eventRows.length > 0) {
          if (shopifyEventsIsMockByKey.get(key)) anyMockUsed = true;
          for (const row of eventRows) {
            const val = scaledToNumber(row.valueScaled, row.scale);
            if (row.metricKey === 'order_revenue') revenue += val;
            else if (row.metricKey === 'refund_amount') revenue -= val;
            else if (row.metricKey === 'order_count') orders += val;
          }
        }
      }
    }

    const emailDay = hasEmail ? emailByDay.get(d) : undefined;
    return {
      date: d,
      spend: cleanNum(spend),
      metaRevenue: cleanNum(metaRevenue),
      metaConversions: cleanNum(metaConversions),
      impressions: cleanNum(impressions),
      clicks: cleanNum(clicks),
      revenue: cleanNum(revenue),
      orders: cleanNum(orders),
      sessions: daySessions !== null ? cleanNum(daySessions) : null,
      emailRevenue: emailDay?.revenue != null ? cleanNum(emailDay.revenue) : null,
      emailOrders: emailDay?.orders != null ? cleanNum(emailDay.orders) : null,
      emailSends: hasEmail ? emailSendsByDay.get(d)?.length ?? 0 : null,
    };
  }

  const currentDates = generateDateRange(params.from, params.to);
  const days = currentDates.map(computeDay);
  const totals = computeTotals(days);

  const prevDates = generateDateRange(params.prevFrom, params.prevTo);
  const prevDays = prevDates.map(computeDay);
  const previousTotals = computeTotals(prevDays);

  const channels: ClientChannelSummary[] = params.integrations.map(i => {
    let spend = 0;
    let revenue = 0;
    let orders = 0;

    if (i.platform === 'meta_ads') {
      for (const d of currentDates) {
        const key = i.id + ':' + d;
        const rows = metaChosenByKey.get(key);
        if (rows) {
          for (const row of rows) {
            if (row.metricKey === 'ad_spend') {
              spend += scaledToNumber(row.valueScaled, row.scale);
            }
          }
        }
      }
    } else if (i.platform === 'shopify') {
      for (const d of currentDates) {
        const key = i.id + ':' + d;
        const dailyRows = shopifyDailyChosenByKey.get(key);
        if (dailyRows && dailyRows.length > 0) {
          for (const row of dailyRows) {
            const val = scaledToNumber(row.valueScaled, row.scale);
            if (row.metricKey === 'net_sales') revenue += val;
            else if (row.metricKey === 'orders') orders += val;
          }
        } else {
          const eventRows = shopifyEventsChosenByKey.get(key);
          if (eventRows) {
            for (const row of eventRows) {
              const val = scaledToNumber(row.valueScaled, row.scale);
              if (row.metricKey === 'order_revenue') revenue += val;
              else if (row.metricKey === 'refund_amount') revenue -= val;
              else if (row.metricKey === 'order_count') orders += val;
            }
          }
        }
      }
    }

    return {
      integrationId: i.id,
      platform: i.platform,
      sourceAccountId: i.sourceAccountId,
      spend: cleanNum(spend),
      revenue: cleanNum(revenue),
      orders: cleanNum(orders),
      lastDataAt: params.lastDataAtByIntegration.get(i.id) ?? null,
    };
  });

  let latestLastDataAt: string | null = null;
  let latestMs = -Infinity;
  for (const ch of channels) {
    if (ch.lastDataAt) {
      const ms = Date.parse(ch.lastDataAt);
      if (ms > latestMs) {
        latestMs = ms;
        latestLastDataAt = ch.lastDataAt;
      }
    }
  }

  const allCurrencies = new Set([...shopifyCurrencies, ...metaCurrencies, ...emailCurrencies]);
  let currency: string | null = null;
  let mixedCurrency = false;

  if (allCurrencies.size === 0) {
    currency = null;
    mixedCurrency = false;
  } else if (allCurrencies.size === 1) {
    currency = [...allCurrencies][0];
    mixedCurrency = false;
  } else {
    mixedCurrency = true;
    currency = [...shopifyCurrencies, ...metaCurrencies, ...emailCurrencies][0];
  }

  return {
    clientId: params.clientId,
    from: params.from,
    to: params.to,
    currency,
    mixedCurrency,
    isMock: anyMockUsed,
    hasShopify,
    hasMeta,
    hasEmail,
    days,
    emailCampaigns: currentDates.flatMap(d => emailSendsByDay.get(d) ?? []),
    totals,
    previousTotals,
    channels,
    lastDataAt: latestLastDataAt,
  };
}

export async function fetchClientsOverviewInternal(params: {
  clients: Array<{ id: string; reportingTimezone: string }>;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  integrations?: Array<EnabledIntegration & { clientId: string }>;
}): Promise<ClientOverviewResult[]> {
  const { clients, from, to, prevFrom, prevTo } = params;

  if (clients.length === 0) {
    return [];
  }

  const clientIds = clients.map(c => c.id);

  const allIntegrations: Array<EnabledIntegration & { clientId: string }> =
    params.integrations ??
    (await prisma.integration.findMany({
      where: { clientId: { in: clientIds }, enabled: true },
      select: {
        id: true,
        clientId: true,
        platform: true,
        sourceAccountId: true,
        sourceTimezone: true,
        currency: true,
      },
      orderBy: { id: 'asc' },
    }));

  const integrationsByClientId = new Map<string, Array<EnabledIntegration & { clientId: string }>>();
  for (const client of clients) {
    integrationsByClientId.set(client.id, []);
  }
  for (const integration of allIntegrations) {
    const list = integrationsByClientId.get(integration.clientId);
    if (list) {
      list.push(integration);
    }
  }

  if (allIntegrations.length === 0) {
    return clients.map(client =>
      buildClientOverview({
        clientId: client.id,
        reportingTimezone: client.reportingTimezone,
        from,
        to,
        prevFrom,
        prevTo,
        integrations: [],
        metaRows: [],
        shopifyDailyRows: [],
        shopifyEventRows: [],
        lastDataAtByIntegration: new Map(),
      })
    );
  }

  const integrationIds = allIntegrations.map(i => i.id);

  const [realLastRows, mockLastRows] = await Promise.all([
    prisma.metric.groupBy({
      by: ['integrationId'],
      _max: { periodStart: true },
      where: { integrationId: { in: integrationIds }, isMock: false },
    }),
    prisma.metric.groupBy({
      by: ['integrationId'],
      _max: { periodStart: true },
      where: { integrationId: { in: integrationIds }, isMock: true },
    }),
  ]);

  const lastDataAtMap = new Map<string, string | null>();
  for (const row of mockLastRows) {
    if (row._max.periodStart) {
      lastDataAtMap.set(row.integrationId, row._max.periodStart.toISOString());
    }
  }
  for (const row of realLastRows) {
    if (row._max.periodStart) {
      lastDataAtMap.set(row.integrationId, row._max.periodStart.toISOString());
    }
  }

  const metaIntegrations = allIntegrations.filter(i => i.platform === 'meta_ads');
  const shopifyIntegrations = allIntegrations.filter(i => i.platform === 'shopify');
  const emailIntegrations = allIntegrations.filter(i => isEmailPlatform(i.platform));

  // Campaign sends are bucketed in each client's reporting timezone, so read the widest window.
  let sendStartMs = Infinity;
  let sendEndMs = -Infinity;
  for (const c of clients) {
    if (!integrationsByClientId.get(c.id)?.some(i => isEmailPlatform(i.platform))) continue;
    sendStartMs = Math.min(sendStartMs, Date.parse(localMidnightInstant(from, c.reportingTimezone)));
    sendEndMs = Math.max(sendEndMs, Date.parse(localMidnightInstant(addDays(to, 1), c.reportingTimezone)));
  }

  const clientsWithShopify = clients.filter(c => {
    const ints = integrationsByClientId.get(c.id);
    return ints && ints.some(i => i.platform === 'shopify');
  });

  let minStartMs = Infinity;
  let maxEndMs = -Infinity;
  for (const c of clientsWithShopify) {
    const startMs = Date.parse(localMidnightInstant(prevFrom, c.reportingTimezone));
    const endMs = Date.parse(localMidnightInstant(addDays(to, 1), c.reportingTimezone));
    if (startMs < minStartMs) minStartMs = startMs;
    if (endMs > maxEndMs) maxEndMs = endMs;
  }

  const [metaRows, shopifyDailyRows, shopifyEventRows, emailRows, emailSends] = await Promise.all([
    metaIntegrations.length > 0
      ? prisma.metric.findMany({
          where: {
            integrationId: { in: metaIntegrations.map(i => i.id) },
            granularity: 'day',
            metricKey: { in: ['ad_spend', 'impressions', 'clicks', 'conversions', 'conversion_value'] },
            attributionKey: { in: [ATTRIBUTION_KEY, 'none'] },
            sourceKey: { gte: 'day:' + prevFrom, lte: 'day:' + to },
          },
          orderBy: [{ sourceKey: 'asc' }, { id: 'asc' }],
        })
      : Promise.resolve([]),
    shopifyIntegrations.length > 0
      ? prisma.metric.findMany({
          where: {
            integrationId: { in: shopifyIntegrations.map(i => i.id) },
            granularity: 'day',
            metricKey: { in: ['net_sales', 'orders', 'sessions', 'gross_sales'] },
            sourceKey: { gte: 'day:' + prevFrom, lte: 'day:' + to },
          },
          orderBy: [{ sourceKey: 'asc' }, { id: 'asc' }],
        })
      : Promise.resolve([]),
    shopifyIntegrations.length > 0 && Number.isFinite(minStartMs) && Number.isFinite(maxEndMs)
      ? prisma.metric.findMany({
          where: {
            integrationId: { in: shopifyIntegrations.map(i => i.id) },
            granularity: 'event',
            metricKey: { in: ['order_revenue', 'order_count', 'refund_amount'] },
            periodStart: { gte: new Date(minStartMs), lt: new Date(maxEndMs) },
          },
          orderBy: [{ periodStart: 'asc' }, { id: 'asc' }],
        })
      : Promise.resolve([]),
    emailIntegrations.length > 0
      ? prisma.metric.findMany({
          where: {
            integrationId: { in: emailIntegrations.map(i => i.id) },
            granularity: 'day',
            attributionKey: 'total',
            isMock: false,
            metricKey: { in: ['email_revenue', 'email_orders'] },
            sourceKey: { gte: 'day:' + prevFrom, lte: 'day:' + to },
          },
          orderBy: [{ sourceKey: 'asc' }, { id: 'asc' }],
        })
      : Promise.resolve([]),
    emailIntegrations.length > 0
      ? prisma.emailActivity.findMany({
          where: {
            integrationId: { in: emailIntegrations.map(i => i.id) },
            kind: 'campaign',
            sentAt: { gte: new Date(sendStartMs), lt: new Date(sendEndMs) },
          },
          select: { id: true, integrationId: true, name: true, sentAt: true },
          orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
        })
      : Promise.resolve([]),
  ]);

  const metaRowsByIntegrationId = new Map<string, MetricRowData[]>();
  for (const row of metaRows) {
    let list = metaRowsByIntegrationId.get(row.integrationId);
    if (!list) {
      list = [];
      metaRowsByIntegrationId.set(row.integrationId, list);
    }
    list.push(row);
  }

  const shopifyDailyRowsByIntegrationId = new Map<string, MetricRowData[]>();
  for (const row of shopifyDailyRows) {
    let list = shopifyDailyRowsByIntegrationId.get(row.integrationId);
    if (!list) {
      list = [];
      shopifyDailyRowsByIntegrationId.set(row.integrationId, list);
    }
    list.push(row);
  }

  const emailRowsByIntegrationId = new Map<string, MetricRowData[]>();
  for (const row of emailRows) {
    const list = emailRowsByIntegrationId.get(row.integrationId) ?? [];
    list.push(row);
    emailRowsByIntegrationId.set(row.integrationId, list);
  }

  const emailSendsByIntegrationId = new Map<string, EmailSendRow[]>();
  for (const send of emailSends) {
    if (!send.sentAt) continue;
    const list = emailSendsByIntegrationId.get(send.integrationId) ?? [];
    list.push({ id: send.id, integrationId: send.integrationId, name: send.name, sentAt: send.sentAt });
    emailSendsByIntegrationId.set(send.integrationId, list);
  }

  const shopifyEventRowsByIntegrationId = new Map<string, MetricRowData[]>();
  for (const row of shopifyEventRows) {
    let list = shopifyEventRowsByIntegrationId.get(row.integrationId);
    if (!list) {
      list = [];
      shopifyEventRowsByIntegrationId.set(row.integrationId, list);
    }
    list.push(row);
  }

  return clients.map(client => {
    const clientIntegrations = integrationsByClientId.get(client.id) ?? [];
    if (clientIntegrations.length === 0) {
      return buildClientOverview({
        clientId: client.id,
        reportingTimezone: client.reportingTimezone,
        from,
        to,
        prevFrom,
        prevTo,
        integrations: [],
        metaRows: [],
        shopifyDailyRows: [],
        shopifyEventRows: [],
        lastDataAtByIntegration: lastDataAtMap,
      });
    }

    const clientMetaRows: MetricRowData[] = [];
    const clientShopifyDailyRows: MetricRowData[] = [];
    const clientShopifyEventRows: MetricRowData[] = [];
    const clientEmailRows: MetricRowData[] = [];
    const clientEmailSends: EmailSendRow[] = [];

    const clientStartMs = Date.parse(localMidnightInstant(prevFrom, client.reportingTimezone));
    const clientEndMs = Date.parse(localMidnightInstant(addDays(to, 1), client.reportingTimezone));

    for (const integration of clientIntegrations) {
      const mRows = metaRowsByIntegrationId.get(integration.id);
      if (mRows) clientMetaRows.push(...mRows);

      const dRows = shopifyDailyRowsByIntegrationId.get(integration.id);
      if (dRows) clientShopifyDailyRows.push(...dRows);

      clientEmailRows.push(...(emailRowsByIntegrationId.get(integration.id) ?? []));
      clientEmailSends.push(...(emailSendsByIntegrationId.get(integration.id) ?? []));

      const eRows = shopifyEventRowsByIntegrationId.get(integration.id);
      if (eRows) {
        for (const row of eRows) {
          const t = row.periodStart.getTime();
          if (t >= clientStartMs && t < clientEndMs) {
            clientShopifyEventRows.push(row);
          }
        }
      }
    }

    return buildClientOverview({
      clientId: client.id,
      reportingTimezone: client.reportingTimezone,
      from,
      to,
      prevFrom,
      prevTo,
      integrations: clientIntegrations,
      metaRows: clientMetaRows,
      shopifyDailyRows: clientShopifyDailyRows,
      shopifyEventRows: clientShopifyEventRows,
      emailRows: clientEmailRows,
      emailSends: clientEmailSends,
      lastDataAtByIntegration: lastDataAtMap,
    });
  });
}

export async function fetchClientOverview(params: {
  client: { id: string; reportingTimezone: string };
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  integrations: EnabledIntegration[];
}): Promise<ClientOverviewResult> {
  const integrationsWithClientId = params.integrations.map(i => ({
    ...i,
    clientId: params.client.id,
  }));
  const [result] = await fetchClientsOverviewInternal({
    clients: [params.client],
    from: params.from,
    to: params.to,
    prevFrom: params.prevFrom,
    prevTo: params.prevTo,
    integrations: integrationsWithClientId,
  });
  return result;
}

export async function fetchClientsOverview(params: {
  clients: Array<{ id: string; reportingTimezone: string }>;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
}): Promise<ClientOverviewSummary[]> {
  const results = await fetchClientsOverviewInternal(params);
  return results.map(toClientOverviewSummary);
}

export async function fetchBusinessHealthSignals(
  clients: Array<{ id: string; reportingTimezone: string }>,
  now = new Date(),
) {
  const snapshots = await prisma.businessHealthSnapshot.findMany({
    where: { clientId: { in: clients.map(client => client.id) } },
    select: {
      clientId: true, reportingTimezone: true, computedAt: true, runwayAvailable: true,
      comparisonAvailable: true, formulaVersion: true, lowRunwayCount: true, belowBreakEven: true, isEstimate: true,
    },
  });
  const byClient = new Map(snapshots.map(snapshot => [snapshot.clientId, snapshot]));
  return clients.map(client => {
    const snapshot = byClient.get(client.id);
    const stale = snapshot && (snapshot.formulaVersion !== BUSINESS_HEALTH_FORMULA_VERSION || snapshot.reportingTimezone !== client.reportingTimezone
      || isBusinessHealthSnapshotStale(snapshot.computedAt, now));
    const status = (available?: boolean) => stale ? 'STALE' : available ? 'OK' : 'UNAVAILABLE';
    return {
      clientId: client.id,
      computedAt: snapshot?.computedAt.toISOString() ?? null,
      runwayStatus: status(snapshot?.runwayAvailable),
      breakEvenStatus: status(snapshot?.comparisonAvailable),
      belowBreakEven: !stale && !!snapshot?.belowBreakEven,
      isEstimate: !stale && !!snapshot?.isEstimate,
      lowRunwayCount: stale ? 0 : snapshot?.lowRunwayCount ?? 0,
    };
  });
}
