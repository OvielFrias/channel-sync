import { prisma } from './prisma.js';
import type { Context } from './context.js';
import { actor, clientScope, dayRange, forbidden } from './access.js';
import { ratio, storedMetaDays } from './meta-resolvers.js';
import { storedShopifyDays } from './shopify-resolvers.js';

const SUMMED = ['metaSpend', 'metaLinkClicks', 'metaConversions', 'metaConversionValue', 'shopifyNetSales', 'shopifyOrders'] as const;
type Sums = Partial<Record<(typeof SUMMED)[number], number>>;

const num = (text: string | null | undefined) => (text == null ? undefined : Number(text));

// Only values an integration reported are summed: a metric nobody reported stays null, never zero.
function add(target: Sums, values: Sums) {
  for (const key of SUMMED) if (values[key] != null) target[key] = (target[key] ?? 0) + values[key]!;
  return target;
}

// Ratios are calculated from the summed values here and never stored.
function point(day: string | null, sums: Sums) {
  const value = (key: (typeof SUMMED)[number]) => sums[key] ?? null;
  return {
    day, ...Object.fromEntries(SUMMED.map(key => [key, value(key)])),
    roas: ratio(value('metaConversionValue'), value('metaSpend')),
    mer: ratio(value('shopifyNetSales'), value('metaSpend')),
    cpa: ratio(value('metaSpend'), value('metaConversions')),
  };
}

export const trendQueries = {
  // Stored real days across a client's enabled Meta and Shopify integrations, or across every client the
  // caller can read when clientId is null. Money is never summed across currencies: each currency is its
  // own series, so a client whose integrations disagree on currency gets one series per currency.
  clientTrends: async (_: unknown, args: { clientId?: string | null; from: string; to: string }, ctx: Context) => {
    const user = await actor(ctx);
    dayRange(args.from, args.to);
    const client = { ...(args.clientId ? { id: args.clientId } : {}), ...clientScope(user) };
    if (args.clientId && !(await prisma.client.count({ where: client }))) return forbidden();
    const integrations = await prisma.integration.findMany({
      where: { enabled: true, platform: { in: ['meta_ads', 'shopify'] }, client },
      select: { id: true, platform: true, currency: true },
    });
    const days = await Promise.all(integrations.map(async integration => integration.platform === 'meta_ads'
      ? (await storedMetaDays(integration, args.from, args.to)).map(day => ({ day: day.day, currency: day.currency, values: {
        metaSpend: num(day.spend), metaLinkClicks: num(day.linkClicks),
        metaConversions: num(day.conversions), metaConversionValue: num(day.conversionValue) } }))
      : (await storedShopifyDays(integration.id, args.from, args.to)).map(day => ({ day: day.day, currency: day.currency, values: {
        shopifyNetSales: num(day.netSales), shopifyOrders: day.orders ?? undefined } }))));

    const series = new Map<string | null, Map<string, Sums>>();
    for (const { day, currency, values } of days.flat()) {
      const byDay = series.get(currency) ?? series.set(currency, new Map()).get(currency)!;
      byDay.set(day, add(byDay.get(day) ?? {}, values));
    }
    return [...series].sort(([a], [b]) => (a ?? '').localeCompare(b ?? '')).map(([currency, byDay]) => ({
      currency,
      days: [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, sums]) => point(day, sums)),
      total: point(null, [...byDay.values()].reduce(add, {})),
    }));
  },
};
