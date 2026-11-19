import { badInput } from '../access.js';
import { prisma } from '../prisma.js';
import { decimalText } from '../shopify-resolvers.js';
import { addDays, localMidnightInstant, storeDate } from './shopify-daily.js';

import { isBusinessHealthSnapshotStale } from './client-business-health.js';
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
  days: ClientOverviewDay[];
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
  return { daysCount, prevFrom, prevTo };
}

export function generateDateRange(from: string, to: string): string[] {
  const dates: string[] = [];
  let current = from;
  while (current <= to) {
    dates.push(current);
    current = addDays(current, 1);
  }
  return dates;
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
  lastDataAtByIntegration: Map<string, string | null>;
}): ClientOverviewResult {
  const metaIntegrations = params.integrations.filter(i => i.platform === 'meta_ads');
  const shopifyIntegrations = params.integrations.filter(i => i.platform === 'shopify');
  const hasShopify = shopifyIntegrations.length > 0;
  const hasMeta = metaIntegrations.length > 0;

  let anyMockUsed = false;
  const shopifyCurrencies = new Set<string>();
  const metaCurrencies = new Set<string>();

  for (const i of params.integrations) {
    if (i.currency && i.currency.trim()) {
      if (i.platform === 'shopify') shopifyCurrencies.add(i.currency.trim());
      else if (i.platform === 'meta_ads') metaCurrencies.add(i.currency.trim());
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

  const allCurrencies = new Set([...shopifyCurrencies, ...metaCurrencies]);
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
    currency = shopifyCurrencies.size > 0 ? [...shopifyCurrencies][0] : [...metaCurrencies][0];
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
    days,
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

  const [metaRows, shopifyDailyRows, shopifyEventRows] = await Promise.all([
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

    const clientStartMs = Date.parse(localMidnightInstant(prevFrom, client.reportingTimezone));
    const clientEndMs = Date.parse(localMidnightInstant(addDays(to, 1), client.reportingTimezone));

    for (const integration of clientIntegrations) {
      const mRows = metaRowsByIntegrationId.get(integration.id);
      if (mRows) clientMetaRows.push(...mRows);

      const dRows = shopifyDailyRowsByIntegrationId.get(integration.id);
      if (dRows) clientShopifyDailyRows.push(...dRows);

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
      comparisonAvailable: true, lowRunwayCount: true, belowBreakEven: true, isEstimate: true,
    },
  });
  const byClient = new Map(snapshots.map(snapshot => [snapshot.clientId, snapshot]));
  return clients.map(client => {
    const snapshot = byClient.get(client.id);
    const stale = snapshot && (snapshot.reportingTimezone !== client.reportingTimezone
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
