import { prisma } from './prisma.js';
import type { Context } from './context.js';
import { actor, badInput, clientScope, dayRange, forbidden, managedClient, managedClientScope, managedOrganization } from './access.js';
import { importMetrics } from './services/metric-import.js';
import { getMetaAdsInsights } from './services/meta-ads.js';
import { fetchDailyInsights, linkMetaAdAccount, listMetaAdAccounts, saveMetaToken } from './services/meta-insights.js';
import { buildMetaAuthorizeUrl } from './services/meta-oauth.js';
import { safeIntegration } from './client-resolvers.js';
import { ATTRIBUTION_KEY, META_METRICS, metaDailyBatch, type MetaDailyInput, type MetaDayValues } from './services/meta-metric-mapping.js';
import { addDays, closedDayRange, localMidnightInstant, storeDate } from './services/shopify-daily.js';
import { decimalText } from './shopify-resolvers.js';
import { startFirstSync } from './sync-scheduler.js';
import { invalidateBusinessHealthReads } from './services/client-business-health.js';

// Re-pulling the last 7 closed days lets late-credited conversions update the days they belong to.
const DEFAULT_SYNC_DAYS = 30;
const MAX_SYNC_DAYS = 60;
// 45 days x 11 metrics stays under importMetrics' 500-observation batch cap.
const DAYS_PER_BATCH = 45;
// Today is read live on every dashboard load, so cache it briefly to keep Graph API use low.
const TODAY_CACHE_MS = 5 * 60_000;

const num = (text?: string) => (text == null || text === '' ? null : Number(text));
export const ratio = (top: number | null, bottom: number | null, times = 1) => (top != null && bottom ? (top / bottom) * times : null);

/** One day's values as decimal text, plus ratios calculated here and never stored. Null when a divisor is missing or zero. */
function dayStats(day: string, currency: string | null, values: MetaDayValues, isPartial: boolean) {
  const spend = num(values.spend), impressions = num(values.impressions), linkClicks = num(values.linkClicks);
  return {
    day, currency, isPartial, ...values,
    roas: ratio(num(values.conversionValue), spend), cpa: ratio(spend, num(values.conversions)),
    ctr: ratio(linkClicks, impressions), cpc: ratio(spend, linkClicks), cpm: ratio(spend, impressions, 1000),
    frequency: ratio(impressions, num(values.reach)),
    costPerAddToCart: ratio(spend, num(values.addsToCart)), costPerCheckout: ratio(spend, num(values.checkoutsInitiated)),
  };
}
/** Stored real (non-mock) closed days for one Meta integration, with ratios calculated on read. Caller checks access and the range. */
export async function storedMetaDays(integration: { id: string; currency: string | null }, from: string, to: string) {
  const rows = await prisma.metric.findMany({
    where: { integrationId: integration.id, granularity: 'day', isMock: false,
      metricKey: { in: META_METRICS.map(([key]) => key) }, attributionKey: { in: [ATTRIBUTION_KEY, 'none'] },
      currency: { in: ['', integration.currency ?? ''] }, sourceKey: { gte: 'day:' + from, lte: 'day:' + to } },
    orderBy: { sourceKey: 'asc' }, take: META_METRICS.length * 367,
  });
  const fieldFor = new Map<string, keyof MetaDayValues>(META_METRICS);
  const days = new Map<string, MetaDayValues>();
  for (const row of rows) {
    const day = row.sourceKey.slice('day:'.length);
    days.set(day, { ...days.get(day), [fieldFor.get(row.metricKey)!]: decimalText(row.valueScaled, row.scale) });
  }
  return [...days].map(([day, values]) => dayStats(day, integration.currency, values, false));
}

const todayCache = new Map<string, { day: string; at: number; stats: ReturnType<typeof dayStats> }>();

// Members of the integration's client, or admins, may read it.
async function readableIntegration(ctx: Context, integrationId: string) {
  const user = await actor(ctx);
  const integration = await prisma.integration.findFirst({
    where: { id: integrationId, platform: 'meta_ads', client: clientScope(user) },
    select: { id: true, enabled: true, sourceTimezone: true, currency: true },
  });
  return integration ?? forbidden();
}

const INSIGHT_METRICS = [
  ['ad_spend', 'spend'], ['impressions', 'impressions'], ['clicks', 'clicks'],
  ['conversions', 'conversions'], ['conversion_value', 'conversionValue'],
] as const;
type InsightValues = Record<(typeof INSIGHT_METRICS)[number][1], number>;
const insightField = new Map<string, keyof InsightValues>(INSIGHT_METRICS);

function emptyInsightValues(): InsightValues {
  return { spend: 0, impressions: 0, clicks: 0, conversions: 0, conversionValue: 0 };
}

/** Stored day rows in the legacy MetaAdsInsight shape: one row per day, real data preferred over mock. */
async function storedInsights(integrationId: string) {
  const rows = await prisma.metric.findMany({
    where: {
      integrationId, granularity: 'day', sourceKey: { startsWith: 'day:' },
      metricKey: { in: INSIGHT_METRICS.map(([metric]) => metric) },
      attributionKey: { in: [ATTRIBUTION_KEY, 'none'] },
    },
    orderBy: [{ sourceKey: 'asc' }, { id: 'asc' }], take: 5000,
  });
  const days = new Map<string, { values: InsightValues; isMock: boolean }>();
  for (const row of rows) {
    const day = row.sourceKey.slice('day:'.length);
    let entry = days.get(day);
    if (!entry) {
      entry = { values: emptyInsightValues(), isMock: row.isMock };
      days.set(day, entry);
    } else if (entry.isMock && !row.isMock) {
      // A real sync supersedes mock fixtures for the same day.
      entry.values = emptyInsightValues();
      entry.isMock = false;
    } else if (!entry.isMock && row.isMock) {
      continue;
    }
    entry.values[insightField.get(row.metricKey)!] = Number(decimalText(row.valueScaled, row.scale));
  }
  return [...days]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, { values, isMock }]) => ({
      date, ...values, isMock,
      roas: values.spend === 0 ? 0 : values.conversionValue / values.spend,
      cpa: values.conversions === 0 ? 0 : values.spend / values.conversions,
    }));
}


export const metaQueries = {
  // Stored day totals for one integration, or the legacy fixture set scoped to a
  // viewer who can see at least one Meta ad account.
  metaAdsInsights: async (_: unknown, args: { integrationId?: string | null }, ctx: Context) => {
    const user = await actor(ctx);
    if (args.integrationId) {
      const integration = await prisma.integration.findFirst({
        where: { id: args.integrationId, platform: 'meta_ads', client: clientScope(user) },
        select: { id: true },
      });
      if (!integration) return forbidden();
      return storedInsights(integration.id);
    }
    const visible = await prisma.integration.findFirst({
      where: { platform: 'meta_ads', client: clientScope(user) }, select: { id: true },
    });
    // Overview/Trends ask without an integration id for every viewer; an empty
    // result is a normal "no Meta account" state, not an authorization error.
    if (!visible) return [];
    return getMetaAdsInsights();
  },

  // Whether the organization's token is set, and as whom. Never returns the token.
  metaConnection: async (_: unknown, args: { organizationId?: string }, ctx: Context) => {
    const organization = await managedOrganization(ctx, args.organizationId);
    const connection = await prisma.metaConnection.findUnique({
      where: { organizationId: organization.id }, select: { name: true, updatedAt: true, expiresAt: true },
    });
    return {
      connected: !!connection, name: connection?.name ?? null,
      updatedAt: connection?.updatedAt.toISOString() ?? null, expiresAt: connection?.expiresAt?.toISOString() ?? null,
    };
  },

  // Ad accounts the organization's token can read, for linking to its clients.
  metaAdAccounts: async (_: unknown, args: { organizationId?: string }, ctx: Context) => {
    const organization = await managedOrganization(ctx, args.organizationId);
    return listMetaAdAccounts(organization.id);
  },

  // Stored closed days for a date range (account dates, inclusive).
  metaDailyStats: async (_: unknown, args: { integrationId: string; from: string; to: string }, ctx: Context) => {
    const integration = await readableIntegration(ctx, args.integrationId);
    dayRange(args.from, args.to);
    return storedMetaDays(integration, args.from, args.to);
  },

  // Today's numbers straight from Meta. Never written to the database: today keeps changing until it ends.
  metaTodayInsights: async (_: unknown, args: { integrationId: string }, ctx: Context) => {
    const integration = await readableIntegration(ctx, args.integrationId);
    if (!integration.enabled) return forbidden();
    const day = storeDate(Date.now(), integration.sourceTimezone);
    const cached = todayCache.get(integration.id);
    if (cached && cached.day === day && Date.now() - cached.at < TODAY_CACHE_MS) return cached.stats;
    const live = (await fetchDailyInsights(integration.id, day, day)).find(row => row.date === day);
    if (live && integration.currency && live.currency !== integration.currency) {
      throw new Error(`Meta reported ${live.currency} but the integration is ${integration.currency}`);
    }
    const stats = dayStats(day, live?.currency ?? integration.currency, live?.values ?? {}, true);
    todayCache.set(integration.id, { day, at: Date.now(), stats });
    return stats;
  },
};

export const metaMutations = {
  // The Facebook login dialog URL. The browser is sent to it, and Facebook returns to /meta/callback,
  // which stores the token for the organization recorded with the state.
  startMetaOAuth: async (_: unknown, args: { organizationId?: string }, ctx: Context) => {
    const organization = await managedOrganization(ctx, args.organizationId);
    return buildMetaAuthorizeUrl(ctx.userId!, organization.id);
  },

  // Write-only: the token is checked with Meta, stored encrypted, and never read back.
  connectMeta: async (_: unknown, args: { accessToken: string; organizationId?: string }, ctx: Context) => {
    const organization = await managedOrganization(ctx, args.organizationId);
    const token = args.accessToken.trim();
    if (!token || token.length > 1000) return badInput('Paste the system user token');
    const connection = await saveMetaToken(ctx.userId!, organization.id, token);
    return { connected: true, name: connection.name, updatedAt: connection.updatedAt.toISOString(), expiresAt: null };
  },

  // Linked ad accounts stay linked, but nothing syncs until the organization connects again.
  disconnectMeta: async (_: unknown, args: { organizationId?: string }, ctx: Context) => {
    const organization = await managedOrganization(ctx, args.organizationId);
    await prisma.metaConnection.deleteMany({ where: { organizationId: organization.id } });
    return true;
  },

  // Uses the token of the client's own organization, which the caller must manage. An organization
  // without a connection can link nothing, and no organization can use another's token.
  linkMetaAdAccount: async (_: unknown, args: { clientId: string; adAccountId: string }, ctx: Context) => {
    const client = await managedClient(ctx, args.clientId);
    const integration = await linkMetaAdAccount(client, args.adAccountId);
    void startFirstSync([integration.id]);
    return prisma.integration.findUniqueOrThrow({ where: { id: integration.id }, select: safeIntegration });
  },

  // Stores the last N closed account days (today is never stored). Returns the number of metric rows written.
  syncMetaInsights: async (_: unknown, args: { integrationId: string; isMock?: boolean; days?: number }, ctx: Context) => {
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'meta_ads', enabled: true, client: managedClientScope(user) },
      select: { id: true, clientId: true, sourceAccountId: true, sourceTimezone: true, currency: true },
    });
    if (!integration) return forbidden();
    const days = args.days ?? DEFAULT_SYNC_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > MAX_SYNC_DAYS) return badInput(`days must be 1..${MAX_SYNC_DAYS}`);
    return syncMetaInsightsFor(integration, days, args.isMock ?? true);
  },
};

// Callers check access and bound `days`; the sync scheduler calls this without a user.
export async function syncMetaInsightsFor(
  integration: { id: string; clientId: string; sourceAccountId: string; sourceTimezone: string; currency: string | null },
  days: number, isMock: boolean, now = new Date(), reportingTimezone = integration.sourceTimezone,
) {
  const range = closedDayRange(now.getTime(), reportingTimezone, days);
  // Account-day labels can still be open when the client's reporting day closes.
  // Import the closed portion now and pick up the remaining days on the next run.
  const accountThrough = addDays(storeDate(now.getTime(), integration.sourceTimezone), -1);
  if (accountThrough < range.until) range.until = accountThrough;
  const saveCoverage = async (succeeded: boolean, inputs: MetaDailyInput[]) => {
    // A returned spend row with no purchase action represents zero purchase revenue.
    // When Meta reported purchases but omitted revenue, the day's comparison is incomplete.
    const days = Object.fromEntries(inputs.flatMap(day => {
      if (!day.spend || (!day.conversionValue && Number(day.conversions ?? 0) !== 0)) return [];
      return [[day.date, { spend: day.spend, revenue: day.conversionValue ?? '0' }]];
    }));
    const data = { from: range.since, to: range.until, succeeded, days };
    await prisma.businessHealthMetaSync.upsert({
      where: { integrationId: integration.id },
      create: { integrationId: integration.id, ...data },
      update: data,
    });
    invalidateBusinessHealthReads(integration.clientId);
  };
  const result = await importMetaInsights(integration, isMock, range).catch(async error => {
    if (!isMock) await saveCoverage(false, []);
    throw error;
  });
  if (!isMock) await saveCoverage(true, result.inputs);
  return result.imported;
}

async function importMetaInsights(
  integration: { id: string; sourceAccountId: string; sourceTimezone: string; currency: string | null },
  isMock: boolean, { since, until }: { since: string; until: string },
) {
  const timeZone = integration.sourceTimezone;
  const toInput = (date: string, values: MetaDayValues): MetaDailyInput => ({
    date, periodStart: localMidnightInstant(date, timeZone), periodEnd: localMidnightInstant(addDays(date, 1), timeZone), ...values,
  });

  let currency: string, inputs: MetaDailyInput[];
  if (isMock) {
    currency = integration.currency ?? 'USD';
    inputs = (await getMetaAdsInsights()).map(day => toInput(day.date, {
      spend: day.spend.toFixed(2), impressions: String(day.impressions), clicks: String(day.clicks),
      conversions: String(day.conversions), conversionValue: day.conversionValue.toFixed(2),
    }));
  } else {
    if (!integration.currency) throw new Error('Meta integration has no currency: register it with meta:register');
    currency = integration.currency;
    // Do not rely on the requested range to exclude the still-open day.
    const fetched = (await fetchDailyInsights(integration.id, since, until)).filter(day => day.date >= since && day.date <= until);
    const mismatch = fetched.find(day => day.currency !== currency);
    if (mismatch) throw new Error(`Meta reported ${mismatch.currency} but the integration is ${currency}`);
    inputs = fetched.map(day => toInput(day.date, day.values));
  }

  const context = { integrationId: integration.id, sourceAccountId: integration.sourceAccountId,
    currency, attributionKey: ATTRIBUTION_KEY, isMock };
  let imported = 0;
  for (let i = 0; i < inputs.length; i += DAYS_PER_BATCH) {
    const batch = metaDailyBatch(context, inputs.slice(i, i + DAYS_PER_BATCH));
    if (batch.observations.length) imported += (await importMetrics(batch)).imported;
  }
  return { imported, inputs };
}
