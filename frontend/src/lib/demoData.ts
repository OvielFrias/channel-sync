// Sample data for presentation mode: three fictional brands with seeded, repeatable numbers.
// Kept free of React and Apollo so it can be tested on its own. Every value for a given
// calendar day comes from a seed of (brand, day), so the same day always shows the same numbers.
// The brands and their daily numbers live in demoBrands; their email accounts in demoEmail.

import type {
  AnalysisJob, AppSettings, Client, ClientNote, ClientOverview, ClientOverviewDay, ClientOverviewSummary,
  ClientOverviewTotals, ConnectedApp, Dataset, Integration, MetaAdAccount, MetaAdsInsight, MetaConnection, Metric, Notification,
  Organization, OrganizationInvite, ShopifyInventoryPage, ShopifyOrder, ShopifySetup, StockAlertRule, ThresholdRules,
} from '@/types';

import {
  defaultInventorySort, filterInventory, joinInventoryRunway, sortInventory, summarizeStockPlans,
  type InventoryFilters, type InventorySortKey,
} from '@/components/views/clients/channels/inventory-table';

import type { ClientBusinessHealth, Expense } from './business-health';
import { closedDateRange, reportingToday } from './date-range';
import {
  BRANDS, CURRENCY, DAY_MS, addDays, brandFor, brandId, cents, dayMs, daysBetween, demoDay, isoDay, metaId, productGid,
  rangeDays, ratio, seededRandom, shopDomain, shopifyId, variantGid, type Brand,
} from './demoBrands';
import { demoEmailAccount, demoEmailIntegration, lastCalendarDay } from './demoEmail';

export { seededRandom } from './demoBrands';

const ORG_ID = 'demo-org';
const brandForIntegration = (integrationId: unknown) =>
  BRANDS.find(brand => integrationId === metaId(brand) || integrationId === shopifyId(brand));
const metaAccountId = (index: number) => `act_9000000000${index + 1}`;

/** The demo brand with a product below its stock threshold, and the sample default threshold. */
const LOW_STOCK_BRAND = 'copperleaf-coffee';
const DEMO_STOCK_THRESHOLD = 12;
const DEMO_PRODUCT_THRESHOLD = 20;
const DEMO_LOW_QUANTITY = 4;

export const demoClients: Client[] = BRANDS.map(brand => ({
  id: brandId(brand), organizationId: ORG_ID, name: brand.name, reportingTimezone: brand.timezone,
  // Only the brand whose inventory sits below the sample threshold carries an open alert.
  openAlertCount: brand.slug === LOW_STOCK_BRAND ? 1 : 0,
}));

/** Low-stock rules for presentation mode: a client default and one product override. */
export function demoStockAlertRules(clientId?: unknown): StockAlertRule[] {
  const brand = brandFor(clientId) ?? BRANDS[0]!;
  const day = (offset: number) => new Date(Date.now() - offset * DAY_MS).toISOString();
  const rule = (name: string, productKey: string, thresholdUnits: number): StockAlertRule => ({
    id: `demo-stock-rule-${brand.slug}-${name}`,
    clientId: brandId(brand),
    productKey,
    thresholdUnits,
    enabled: true,
    createdAt: day(30),
    updatedAt: day(4),
  });
  return [
    rule('default', '', DEMO_STOCK_THRESHOLD),
    rule('product', productGid(brand, 0), DEMO_PRODUCT_THRESHOLD),
  ];
}

/** Open low-stock alerts for presentation mode, matching the sample inventory exactly. */
export function demoStockAlerts(clientId?: unknown, now = Date.now()): Notification[] {
  const brands = clientId == null ? BRANDS : BRANDS.filter(brand => brandId(brand) === clientId);
  return brands.filter(brand => brand.slug === LOW_STOCK_BRAND).map(brand => {
    const low = demoInventory(shopifyId(brand)).items[0]!;
    // The product override is the most specific rule that governs this variant.
    const threshold = DEMO_PRODUCT_THRESHOLD;
    const openedAt = new Date(now - 6 * 3_600_000).toISOString();
    return {
      id: `demo-stock-alert-${brand.slug}-0`,
      clientId: brandId(brand),
      clientName: brand.name,
      severity: 'WARNING',
      title: `Low stock: ${low.productTitle} — ${low.variantTitle}`,
      message: `${DEMO_LOW_QUANTITY} left, below the ${threshold}-unit threshold`,
      metricType: 'inventory',
      metricKey: 'stock_units',
      subjectKey: low.variantId,
      currentValue: String(DEMO_LOW_QUANTITY),
      previousValue: null,
      thresholdValue: String(threshold),
      valueScale: 0,
      currency: null,
      thresholdOperator: 'lt',
      sourceAt: openedAt,
      createdAt: openedAt,
      resolvedAt: null,
    } satisfies Notification;
  });
}

/** The notification center in presentation mode: the open stock alerts, unread, narrowed by a NotificationFilter. */
export function demoNotifications(filter?: Record<string, unknown> | null, now = Date.now()): Notification[] {
  return demoStockAlerts(filter?.clientId ?? undefined, now)
    .map(alert => ({
      ...alert, read: false, readAt: null, dismissed: false,
      destination: { clientId: alert.clientId, path: `/clients/${alert.clientId}` },
    }))
    .filter(n => (filter?.read == null || n.read === filter.read) && filter?.resolved !== true
      && (!Array.isArray(filter?.severity) || filter.severity.includes(n.severity)));
}

function brandIntegrations(brand: Brand, index: number): Integration[] {
  const shared = { clientId: brandId(brand), sourceTimezone: brand.timezone, enabled: true, connectionStatus: 'connected' as const, installUrl: null };
  return [
    { ...shared, id: metaId(brand), platform: 'meta_ads', sourceAccountId: metaAccountId(index), accountName: null },
    { ...shared, id: shopifyId(brand), platform: 'shopify', sourceAccountId: shopDomain(brand), accountName: null },
    { ...shared, ...demoEmailIntegration(brand) },
  ];
}

export const demoIntegrations = (clientId: unknown): Integration[] => {
  const index = BRANDS.findIndex(brand => brandId(brand) === clientId);
  return index < 0 ? [] : brandIntegrations(BRANDS[index], index);
};

export const demoAllIntegrations = (): Integration[] => BRANDS.flatMap(brandIntegrations);

/** A day of the overview: the store and Meta numbers plus what the email account stored for that day. */
function overviewDay(brand: Brand, day: string, now: number): ClientOverviewDay {
  const email = demoEmailAccount(brand, now);
  const stored = email.days.get(day);
  return {
    ...demoDay(brand, day, now),
    // Null outside the synced window and for today, which the nightly sync has not stored yet.
    emailRevenue: stored ? stored.cents / 100 : null,
    emailOrders: stored ? stored.orders : null,
    emailSends: email.campaigns.filter(campaign => campaign.day === day).length,
  };
}

function totalsOf(days: ClientOverviewDay[]): ClientOverviewTotals {
  const sum = (key: Exclude<keyof ClientOverviewDay, 'date'>) => cents(days.reduce((acc, day) => acc + (day[key] ?? 0), 0));
  // Email totals stay null when no day in range has a stored email row, as on the server.
  const reported = (key: 'emailRevenue' | 'emailOrders') => (days.some(day => day[key] != null) ? sum(key) : null);
  const spend = sum('spend'), revenue = sum('revenue'), orders = sum('orders'), metaRevenue = sum('metaRevenue');
  const impressions = sum('impressions'), clicks = sum('clicks'), sessions = sum('sessions');
  return {
    spend, revenue, orders, metaRevenue, metaConversions: sum('metaConversions'), impressions, clicks, sessions,
    mer: ratio(revenue, spend), blendedCpa: ratio(spend, orders), aov: ratio(revenue, orders), metaRoas: ratio(metaRevenue, spend),
    ctr: ratio(clicks, impressions, 100), cpm: ratio(spend, impressions, 1000), conversionRate: ratio(orders, sessions, 100),
    emailRevenue: reported('emailRevenue'), emailOrders: reported('emailOrders'),
  };
}

/** The same number of days immediately before `from`, as the server compares against. */
function previousRange(from: string, to: string): [string, string] {
  const length = Math.max(1, Math.round((dayMs(to) - dayMs(from)) / DAY_MS) + 1);
  return [isoDay(dayMs(from) - length * DAY_MS), isoDay(dayMs(from) - DAY_MS)];
}

const lastDataAt = (now: number) => new Date(now - 2 * 3_600_000).toISOString();

function summaryFor(brand: Brand, from: string, to: string, now: number) {
  const days = rangeDays(from, to, now).map(day => overviewDay(brand, day, now));
  const [prevFrom, prevTo] = previousRange(from, to);
  return {
    days,
    summary: {
      clientId: brandId(brand), currency: CURRENCY, mixedCurrency: false, isMock: false, hasShopify: true, hasMeta: true,
      lastDataAt: lastDataAt(now), totals: totalsOf(days),
      previousTotals: totalsOf(daysBetween(prevFrom, prevTo).map(day => overviewDay(brand, day, now))),
    } satisfies ClientOverviewSummary,
  };
}

export function demoClientOverview(clientId: unknown, from: string, to: string, now = Date.now()): ClientOverview | null {
  const brand = brandFor(clientId);
  if (!brand) return null;
  const { days, summary } = summaryFor(brand, from, to, now);
  const index = BRANDS.indexOf(brand);
  const { lastDataAt: at, ...rest } = summary;
  const inRange = new Set(days.map(day => day.date));
  const email = demoEmailIntegration(brand);
  return {
    ...rest, from, to, days, hasEmail: true,
    emailCampaigns: demoEmailAccount(brand, now).campaigns.filter(campaign => inRange.has(campaign.day!))
      .map(campaign => ({ date: campaign.day!, name: campaign.name, activityId: campaign.activityId })),
    channels: [
      { integrationId: metaId(brand), platform: 'meta_ads', sourceAccountId: metaAccountId(index), spend: summary.totals.spend, revenue: 0, orders: 0, lastDataAt: at },
      { integrationId: shopifyId(brand), platform: 'shopify', sourceAccountId: shopDomain(brand), spend: 0, revenue: summary.totals.revenue, orders: summary.totals.orders, lastDataAt: at },
      // As on the server, an email account carries no spend or store sales here; its revenue is in the email fields.
      { integrationId: email.id, platform: email.platform, sourceAccountId: email.sourceAccountId, spend: 0, revenue: 0, orders: 0, lastDataAt: at },
    ],
  };
}

export const demoClientsOverview = (from: string, to: string, now = Date.now()): ClientOverviewSummary[] =>
  BRANDS.map(brand => summaryFor(brand, from, to, now).summary);

type NotePlan = Pick<ClientNote, 'type' | 'title' | 'body'> & Partial<Pick<ClientNote, 'status' | 'result'>> & { start: string | number; end?: string | number };
// start and end are lines of the email calendar (so promos match their campaigns) or days before today.
const NOTES: Record<string, NotePlan[]> = {
  'northwind-botanicals': [
    { type: 'PROMO', title: 'Black Friday to Cyber Monday: 25% off', body: 'VIP early access on Monday, sitewide from Friday. Email and paid social.', start: 'BF-4', end: 'BF+3' },
    { type: 'OTHER', title: 'Vitamin C Brightening Serum launch', body: 'Launch email to VIPs and engaged subscribers; Meta launch campaign at $300/day for two weeks.', start: '03-05' },
    { type: 'SITE_TEST', title: 'Free shipping threshold $50 to $60', body: 'Test on the cart drawer.', start: 75, end: 47, status: 'completed', result: 'AOV up 6%, conversion rate flat. Kept $60.' },
    { type: 'SITE_TEST', title: 'Product page layout test', body: 'Reviews moved above the fold on Rosehip Face Oil.', start: 9, status: 'running' },
  ],
  'copperleaf-coffee': [
    { type: 'PROMO', title: 'Black Friday: 25% off sitewide', body: 'Subscriber early access on Monday, then sitewide. Cyber Monday: subscriptions 30% off.', start: 'BF-4', end: 'BF+3' },
    { type: 'OTHER', title: 'Holiday Spice Blend back for the season', body: 'Seasonal blend restocked; launch email to VIPs and engaged subscribers.', start: '10-07' },
    { type: 'SITE_TEST', title: 'Subscription page redesign', body: 'New plan picker with delivery frequency up front.', start: 40, end: 12, status: 'completed', result: 'Subscription take rate went from 18% to 23%.' },
    { type: 'OTHER', title: 'Meta creative refresh after ROAS drop', body: 'Prospecting ROAS fell about 30% this month. New UGC creative is live; reviewing in two weeks.', start: 10 },
  ],
  'tidewater-swim': [
    { type: 'PROMO', title: 'Memorial Day sale: 25% off', body: 'VIP early access a day ahead, then sitewide through Monday.', start: 'MEM-4', end: 'MEM+0' },
    { type: 'PROMO', title: 'Summer sale: up to 30% off', body: 'Markdowns on bikini tops and bottoms; final markdowns two weeks in.', start: '08-06', end: '08-31' },
    { type: 'OTHER', title: 'Off-season budget', body: 'Prospecting cut 40% through winter; retargeting and email carry the season.', start: '10-01' },
    { type: 'SITE_TEST', title: 'Size quiz on product pages', body: 'Fit quiz shown to half of product page visitors.', start: 21, status: 'running' },
  ],
};

/** clientNotes: the brand's notes overlapping from..to (starting before to, and open or ending on or after from). */
export function demoClientNotes(clientId: unknown, from?: string | null, to?: string | null, now = Date.now()): ClientNote[] {
  const brand = brandFor(clientId);
  if (!brand) return [];
  const at = (when: string | number) => `${typeof when === 'number' ? isoDay(now - when * DAY_MS) : lastCalendarDay(when, now)}T00:00:00.000Z`;
  const notes = NOTES[brand.slug].map(({ start, end, ...plan }, index): ClientNote => {
    const startDate = at(start);
    // An end that lands before its start (the promo is running now) is the end of this run, a few days on.
    const endDate = end == null ? null : at(end) >= startDate ? at(end) : `${addDays(startDate.slice(0, 10), 3)}T00:00:00.000Z`;
    return {
      id: `demo-note-${brand.slug}-${index}`, clientId: brandId(brand), url: null, status: null, result: null, ...plan, startDate, endDate,
      createdBy: 'demo-presenter', createdAt: startDate, updatedAt: endDate ?? startDate,
    };
  });
  const fromMs = from ? Date.parse(from) : -Infinity, toMs = to ? Date.parse(to) : Infinity;
  return notes.filter(note => Date.parse(note.startDate) < toMs && (note.endDate == null || Date.parse(note.endDate) >= fromMs))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/** metaAdsInsights: one brand's daily Meta totals for the last 90 closed days, or every brand summed. */
export function demoMetaInsights(integrationId: unknown, now = Date.now()): MetaAdsInsight[] {
  const brand = brandForIntegration(integrationId);
  const brands = brand ? [brand] : integrationId == null ? BRANDS : [];
  const today = dayMs(isoDay(now));
  return daysBetween(isoDay(today - 90 * DAY_MS), isoDay(today - DAY_MS)).flatMap(day => {
    if (!brands.length) return [];
    const rows = brands.map(item => demoDay(item, day, now));
    const total = (key: 'spend' | 'impressions' | 'clicks' | 'metaConversions' | 'metaRevenue') => cents(rows.reduce((acc, row) => acc + row[key], 0));
    const spend = total('spend'), conversions = total('metaConversions'), conversionValue = total('metaRevenue');
    return [{
      date: day, spend, impressions: total('impressions'), clicks: total('clicks'), conversions, conversionValue,
      roas: ratio(conversionValue, spend) ?? 0, cpa: ratio(spend, conversions) ?? 0, isMock: false,
    }];
  });
}

/** metaDailyStats / metaTodayInsights: Meta's own daily report, numbers as strings like the API. */
export function demoMetaDailyStats(integrationId: unknown, from: string, to: string, now = Date.now()) {
  const brand = brandForIntegration(integrationId);
  if (!brand) return [];
  return rangeDays(from, to, now).map(day => {
    const d = demoDay(brand, day, now);
    const reach = Math.round(d.impressions / 1.7);
    return {
      day, currency: CURRENCY, isPartial: day === isoDay(now), spend: d.spend.toFixed(2), impressions: String(d.impressions),
      clicks: String(Math.round(d.clicks * 1.3)), linkClicks: String(d.clicks), reach: String(reach),
      landingPageViews: String(Math.round(d.clicks * 0.82)), contentViews: String(Math.round(d.clicks * 0.7)),
      addsToCart: String(Math.round(d.metaConversions * 3.1)), checkoutsInitiated: String(Math.round(d.metaConversions * 1.6)),
      conversions: String(d.metaConversions), conversionValue: d.metaRevenue.toFixed(2),
      roas: ratio(d.metaRevenue, d.spend), cpa: ratio(d.spend, d.metaConversions), ctr: ratio(d.clicks, d.impressions, 100),
      cpc: ratio(d.spend, d.clicks), cpm: ratio(d.spend, d.impressions, 1000), frequency: ratio(d.impressions, reach),
      costPerAddToCart: ratio(d.spend, d.metaConversions * 3.1), costPerCheckout: ratio(d.spend, d.metaConversions * 1.6),
    };
  });
}

/** shopifyDailyStats: Shopify's daily sales report for one store. */
export function demoShopifyDailyStats(integrationId: unknown, from: string, to: string, now = Date.now()) {
  const brand = brandForIntegration(integrationId);
  if (!brand) return [];
  return rangeDays(from, to, now).map(day => {
    const d = demoDay(brand, day, now);
    const gross = d.revenue * 1.12;
    return {
      day, currency: CURRENCY, grossSales: gross.toFixed(2), discounts: (gross * 0.07).toFixed(2), returns: (gross * 0.05).toFixed(2),
      netSales: d.revenue.toFixed(2), orders: d.orders, unitsSold: Math.round(d.orders * 1.6), sessions: d.sessions,
      aov: ratio(d.revenue, d.orders), cvr: ratio(d.orders, d.sessions ?? 0, 100),
    };
  });
}

export const demoMetaAdAccounts: MetaAdAccount[] = BRANDS.map((brand, index) => ({
  id: metaAccountId(index), name: `${brand.name} - Prospecting`, currency: CURRENCY, timezone: brand.timezone, linkedClientId: brandId(brand),
}));

export const demoMetaConnection = (now = Date.now()): MetaConnection => ({
  connected: true, name: 'Sample Agency Business Manager',
  updatedAt: new Date(now - 3 * DAY_MS).toISOString(), expiresAt: new Date(now + 47 * DAY_MS).toISOString(),
});

export const demoAppSettings: AppSettings = {
  metaAppId: '100000000000000', hasMetaAppSecret: true, metaRedirectUri: 'https://api.example.com/oauth/meta/callback',
};

export const demoAlertRules: ThresholdRules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };

// Admin directory sample: the presenter plus two analysts with a few client assignments.
export interface DemoUserSummary {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  clientIds: string[];
}

export const demoUsers: DemoUserSummary[] = [
  { id: 'demo-presenter', email: 'presenter@example.com', role: 'ADMIN', clientIds: [] },
  { id: 'demo-analyst-1', email: 'analyst.one@example.com', role: 'USER', clientIds: [demoClients[0].id, demoClients[1].id] },
  { id: 'demo-analyst-2', email: 'analyst.two@example.com', role: 'USER', clientIds: [demoClients[2].id] },
];

export const demoShopifySetup: ShopifySetup = {
  platformAppConfigured: true, oauthPublicUrl: 'https://api.example.com', appUrl: 'https://api.example.com/shopify',
  redirectUrl: 'https://api.example.com/shopify/callback', webhookUrl: 'https://api.example.com/shopify/webhooks',
};

/** shopifyOrders: newest first, a few each day, with the brand's own products and prices. */
export function demoShopifyOrders(integrationId: unknown, first = 25, now = Date.now()): ShopifyOrder[] {
  const brand = brandForIntegration(integrationId);
  if (!brand) return [];
  const random = seededRandom(`${brand.slug}:orders:${isoDay(now)}`);
  const orders: ShopifyOrder[] = [];
  let at = dayMs(isoDay(now)); // count back from midnight UTC so the list is the same all day
  for (let i = 0; i < Math.min(first, 100); i++) {
    at -= Math.round((25 + random() * 90) * 60_000);
    const items = 1 + Math.floor(random() * 3);
    const gross = Array.from({ length: items }, () => brand.products[Math.floor(random() * brand.products.length)].price).reduce((a, b) => a + b, 0);
    const discount = random() < 0.3 ? cents(gross * 0.15) : 0;
    orders.push({
      id: `demo-order-${brand.slug}-${i}`, name: `#${4800 - i}`, createdAt: new Date(at).toISOString(),
      financialStatus: random() < 0.04 ? 'refunded' : 'paid', totalPrice: (gross - discount).toFixed(2), totalDiscounts: discount.toFixed(2), currency: CURRENCY,
    });
  }
  return orders;
}

export function demoInventory(integrationId: unknown): Pick<ShopifyInventoryPage, 'items' | 'nextCursor'> {
  const brand = brandForIntegration(integrationId);
  if (!brand) return { items: [], nextCursor: null };
  const random = seededRandom(`${brand.slug}:inventory`);
  const items = brand.products.flatMap((product, p) => product.variants.map((variant, v) => {
    // A subscription is not stocked, so Shopify does not track its inventory.
    const tracked = product.title !== 'Coffee Subscription Box';
    return {
      productId: productGid(brand, p), productTitle: product.title, variantId: variantGid(brand, p, v),
      variantTitle: variant, sku: `${brand.slug.slice(0, 3).toUpperCase()}-${100 + p * 10 + v}`, tracked,
      // The brand with a low-stock alert really is low in the sample inventory view.
      quantity: !tracked ? null : p === 0 && v === 0 && brand.slug === LOW_STOCK_BRAND
        ? DEMO_LOW_QUANTITY
        : Math.floor(random() * (p === 1 ? 40 : 600)),
    };
  }));
  return { items, nextCursor: null };
}

const DAILY_FIELDS: Record<string, Exclude<keyof ClientOverviewDay, 'date'>> = {
  ad_spend: 'spend', conversion_value: 'metaRevenue', conversions: 'metaConversions', impressions: 'impressions', clicks: 'clicks',
  order_revenue: 'revenue', order_count: 'orders',
};
const METRIC_UNITS: Record<string, { platform: string; unit: string; scale: number }> = {
  ad_spend: { platform: 'meta_ads', unit: 'money', scale: 2 }, conversion_value: { platform: 'meta_ads', unit: 'money', scale: 2 },
  conversions: { platform: 'meta_ads', unit: 'count', scale: 0 }, impressions: { platform: 'meta_ads', unit: 'count', scale: 0 },
  clicks: { platform: 'meta_ads', unit: 'count', scale: 0 }, order_revenue: { platform: 'shopify', unit: 'money', scale: 2 },
  order_count: { platform: 'shopify', unit: 'count', scale: 0 }, discount_amount: { platform: 'shopify', unit: 'money', scale: 2 },
  refund_amount: { platform: 'shopify', unit: 'money', scale: 2 },
};

/**
 * One day's Shopify events as the order sync imports them: an order event per order (revenue, count, discount) that
 * sum to the day's sales, and refund events for about 3.5% of orders that sum to the day's returns.
 */
function shopifyEvents(brand: Brand, day: string, now: number) {
  const d = demoDay(brand, day, now);
  const random = seededRandom(`${brand.slug}:events:${day}`);
  const gross = d.revenue * 1.12;
  const base = (BRANDS.indexOf(brand) + 61) * 10 ** 11 + (dayMs(day) / DAY_MS) * 1000;
  const time = () => dayMs(day) + Math.floor(random() * DAY_MS);
  const weights = Array.from({ length: d.orders }, () => 0.4 + random() * 1.2);
  const discounted = weights.map(() => random() < 0.3);
  const weightTotal = weights.reduce((a, b) => a + b, 0) || 1;
  const discountBase = weights.reduce((sum, w, i) => sum + (discounted[i] ? w : 0), 0) || 1;
  const orders = weights.map((w, i) => ({
    key: `order:${base + i}`, at: time(),
    values: { order_revenue: d.revenue * w / weightTotal, order_count: 1, discount_amount: discounted[i] ? gross * 0.07 * w / discountBase : 0 } as Record<string, number>,
  }));
  const refundCount = Math.max(1, Math.round(d.orders * 0.035));
  const refunds = Array.from({ length: refundCount }, (_, i) => ({
    key: `refund:${base + 500 + i}`, at: time(), values: { refund_amount: (gross * 0.05) / refundCount } as Record<string, number>,
  }));
  return [...orders, ...refunds];
}

/**
 * metrics: newest first, capped by limit, over at most the last 90 closed days. Meta keys are daily rows; Shopify keys
 * are one row per order or refund at granularity event, or the day's total at granularity day.
 */
export function demoMetrics(vars: Record<string, unknown>, now = Date.now()): Metric[] {
  const brand = brandForIntegration(vars.integrationId);
  const key = String(vars.metricKey);
  const field = METRIC_UNITS[key];
  if (!brand || !field) return [];
  const platform = vars.integrationId === metaId(brand) ? 'meta_ads' : 'shopify';
  if (field.platform !== platform) return [];
  const to = Math.min(dayMs(String(vars.to)), dayMs(isoDay(now)) - DAY_MS);
  const from = Math.max(dayMs(String(vars.from)), to - 89 * DAY_MS);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  const limit = Number(vars.limit) || 100;
  const granularity = String(vars.granularity ?? 'day');
  const row = (sourceKey: string, start: number, end: number | null, value: number) => ({
    id: `demo-metric-${brand.slug}-${key}-${sourceKey}`, integrationId: String(vars.integrationId), metricKey: key, granularity, sourceKey,
    attributionKey: String(vars.attributionKey ?? 'none'), periodStart: new Date(start).toISOString(), periodEnd: end == null ? null : new Date(end).toISOString(),
    valueScaled: String(Math.round(value * 10 ** field.scale)), scale: field.scale, unit: field.unit,
    currency: field.unit === 'money' ? CURRENCY : '', isMock: false, importedAt: new Date((end ?? start) + 3_600_000).toISOString(),
  });
  const days = daysBetween(isoDay(from), isoDay(to)).reverse();
  if (granularity === 'event' && platform === 'shopify') {
    const rows: Metric[] = [];
    for (const day of days) {
      if (rows.length >= limit) break;
      const events = shopifyEvents(brand, day, now).filter(event => key in event.values).sort((a, b) => b.at - a.at);
      rows.push(...events.map(event => row(event.key, event.at, null, event.values[key])));
    }
    return rows.slice(0, limit);
  }
  if (granularity !== 'day') return [];
  return days.slice(0, limit).map(day => {
    const value = key in DAILY_FIELDS ? demoDay(brand, day, now)[DAILY_FIELDS[key]] ?? 0
      : shopifyEvents(brand, day, now).reduce((sum, event) => sum + (event.values[key] ?? 0), 0);
    return row(`day:${day}`, dayMs(day), dayMs(day) + DAY_MS, value);
  });
}

export const demoDatasets: Dataset[] = [
  { id: 'demo-dataset-1', name: 'Northwind daily spend vs revenue', dataJson: '{"x":[1620,1710,1850,1930,2010],"y":[5100,5480,6020,6290,6610]}', createdAt: '2026-01-05T15:00:00.000Z' },
  { id: 'demo-dataset-2', name: 'Copperleaf weekly orders', dataJson: '{"values":[412,398,455,470,431,489]}', createdAt: '2026-01-12T15:00:00.000Z' },
];

export const demoJobs: AnalysisJob[] = [
  { id: 'demo-job-1', type: 'REGRESSION', inputJson: demoDatasets[0].dataJson, outputJson: '{"slope":3.88,"intercept":-1180.4,"r2":0.98,"n":5}', createdAt: '2026-01-05T15:05:00.000Z' },
  { id: 'demo-job-2', type: 'STATS', inputJson: demoDatasets[1].dataJson, outputJson: '{"n":6,"mean":442.5,"median":443,"stddev":31.2,"min":398,"max":489}', createdAt: '2026-01-12T15:05:00.000Z' },
];

// OWNER so delete actions render; presentation mode still blocks the click.
export const demoOrganizations: Organization[] = [
  { id: ORG_ID, name: 'Sample Agency', createdAt: '2026-01-02T15:00:00.000Z', myRole: 'OWNER', memberCount: 3, clientCount: BRANDS.length },
];

export const demoOrganizationMembers = [
  { userId: 'demo-presenter', email: 'presenter@example.com', role: 'OWNER', createdAt: '2026-01-02T15:00:00.000Z' },
  { userId: 'demo-analyst-1', email: 'analyst.one@example.com', role: 'ANALYST', createdAt: '2026-02-10T15:00:00.000Z' },
  { userId: 'demo-analyst-2', email: 'analyst.two@example.com', role: 'ANALYST', createdAt: '2026-03-18T15:00:00.000Z' },
];

/** Pending invites on Settings → Members. */
export const demoOrganizationInvites = (now = Date.now()): OrganizationInvite[] => [
  { id: 'demo-invite-1', email: 'new.analyst@example.com', role: 'ANALYST', createdAt: new Date(now - 2 * DAY_MS).toISOString(), expiresAt: new Date(now + 5 * DAY_MS).toISOString() },
  { id: 'demo-invite-2', email: 'ops.lead@example.com', role: 'ADMIN', createdAt: new Date(now - 6 * DAY_MS).toISOString(), expiresAt: new Date(now + DAY_MS).toISOString() },
];

/** Settings → Connected apps: Claude, signed in as the presenter. */
export const demoConnectedApps = (now = Date.now()): ConnectedApp[] => [
  { id: 'demo-connected-app-1', clientName: 'Claude', redirectHost: 'claude.ai', createdAt: new Date(now - 21 * DAY_MS).toISOString(), lastUsedAt: new Date(now - 3 * 3_600_000).toISOString() },
];
export const DEMO_MCP_CONNECTOR_URL = 'https://api.example.com/mcp';

// Each brand's running costs. Started before any range the date picker allows, so every range has fixed costs.
const EXPENSES: Record<string, [string, Expense['type'], string, string | null][]> = {
  'northwind-botanicals': [
    ['Warehouse and software', 'FIXED_MONTHLY', '1450', null], ['Agency retainer', 'FIXED_MONTHLY', '3000', '2026-06-30'],
    ['Fulfillment', 'PER_ORDER_FLAT', '4.10', null], ['Payment processing', 'PER_ORDER_PERCENT', '2.9', null],
  ],
  'copperleaf-coffee': [
    ['Roastery rent and software', 'FIXED_MONTHLY', '2200', null], ['Fulfillment', 'PER_ORDER_FLAT', '3.25', null],
    ['Payment processing', 'PER_ORDER_PERCENT', '2.9', null],
  ],
  'tidewater-swim': [
    ['Studio and software', 'FIXED_MONTHLY', '1800', null], ['Fulfillment', 'PER_ORDER_FLAT', '5.40', null],
    ['Returns handling', 'PER_ORDER_PERCENT', '4.5', null], ['Payment processing', 'PER_ORDER_PERCENT', '2.9', null],
  ],
};

export function demoClientExpenses(clientId: unknown): Expense[] {
  const brand = brandFor(clientId);
  return (brand ? EXPENSES[brand.slug] : []).map(([name, type, amount, endDate], index) => ({
    id: `${brandId(brand!)}-expense-${index}`, name, type, amount, startDate: '2025-01-01', endDate,
  }));
}

/** Monthly expenses prorated over from..to by the days each month is active, as the server does. */
function fixedExpenses(expenses: Expense[], from: string, to: string): string {
  let total = 0;
  for (const expense of expenses) {
    if (expense.type !== 'FIXED_MONTHLY') continue;
    let start = dayMs(expense.startDate > from ? expense.startDate : from);
    const end = dayMs(expense.endDate && expense.endDate < to ? expense.endDate : to);
    while (start <= end) {
      const next = new Date(start);
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + 1);
      const monthEnd = next.getTime() - DAY_MS;
      total += Number(expense.amount) * ((Math.min(monthEnd, end) - start) / DAY_MS + 1) / new Date(monthEnd).getUTCDate();
      start = next.getTime();
    }
  }
  return String(Math.round(total * 10_000) / 10_000);
}

// Lead times set on single products (kits and imported linen), so Product settings has saved rows to show.
const LEAD_TIMES: Record<string, number> = { 'Botanical Gift Set': 30, 'Pour-Over Starter Kit': 30, 'Linen Cover-Up': 45 };

function demoFinancialSummary(brand: Brand, from: string, to: string, now: number) {
  const sampleDays = (start: string, end: string) => daysBetween(start, end).map(day => demoDay(brand, day, now));
  const newCustomersIn = (days: ClientOverviewDay[]) => days.reduce((sum, day) => sum + Math.floor(day.orders / 2), 0);
  const days = sampleDays(from, to);
  const { revenue, spend, orders, metaRoas } = totalsOf(days);
  // The brand's break-even ROAS fixes its contribution margin before ads.
  const contribution = revenue / brand.breakEven;
  const newCustomers = newCustomersIn(days);
  const cohortEnd = addDays(to, -90);
  const cohort = sampleDays(addDays(cohortEnd, -364), cohortEnd);
  const cohortSize = newCustomersIn(cohort);
  const cohortTotals = totalsOf(cohort);
  // In the sample, a quarter of new customers make one more purchase within 90 days.
  const cohortContributionPerCustomer = cohortTotals.aov == null ? null : cohortTotals.aov / brand.breakEven * 1.25;
  return {
    metaRoas,
    profitPerOrder: {
      orderCount: orders,
      perOrder: {
        contributionBeforeAds: orders ? (contribution / orders).toFixed(2) : null,
        contributionAfterAds: orders ? ((contribution - spend) / orders).toFixed(2) : null,
        adSpend: orders ? (spend / orders).toFixed(2) : null,
      },
    },
    cac: {
      newCustomers, guestOrdersExcluded: 0, cohortSize, reason: null, isFirstOrderFloor: false,
      actualNewCustomerCac: newCustomers ? (spend / newCustomers).toFixed(2) : null,
      maxAffordableCac: cohortSize && cohortContributionPerCustomer != null ? cohortContributionPerCustomer.toFixed(2) : null,
    },
  };
}

export function demoBusinessHealth(clientId: string, from: string, to: string, now = Date.now()): ClientBusinessHealth {
  const brand = brandFor(clientId);
  const today = reportingToday(brand?.timezone ?? 'UTC', new Date(now));
  const financials = brand ? demoFinancialSummary(brand, from, to < today ? to : addDays(today, -1), now) : null;
  const actual = financials?.metaRoas ?? null;
  const breakEven = brand?.breakEven ?? null;
  const prices = new Map(brand?.products.map((product, p) => [productGid(brand, p), product.price]));
  const stockRunway = (brand ? demoInventory(shopifyId(brand)).items : []).map((item, index) => {
    const random = seededRandom(`${item.variantId}:runway`);
    const price = prices.get(item.productId) ?? 0;
    // The low-stock variant sells two a day, so its runway matches the open stock alert.
    const velocity30 = index === 0 ? 2 : cents(0.4 + random() * 5);
    const daysLeft = item.quantity === null ? null : cents(item.quantity / velocity30);
    const variantLeadTimeDays = LEAD_TIMES[item.productTitle] ?? null;
    const leadTimeDays = variantLeadTimeDays ?? 14;
    // The second variant has no cost anywhere and the third only a fallback, so "missing costs" has something to show.
    return {
      ...item, unitCost: index === 1 || index === 2 ? null : (price * (0.24 + random() * 0.08)).toFixed(2),
      fallbackUnitCost: index === 2 ? (price * 0.3).toFixed(2) : null,
      variantLeadTimeDays, velocity30, velocity7: cents(velocity30 * (0.75 + random() * 0.55)), daysLeft,
      stockOutDate: daysLeft === null ? null : addDays(today, Math.floor(daysLeft)),
      leadTimeDays, belowLeadTime: daysLeft !== null && daysLeft < leadTimeDays,
    };
  }).sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));
  const sales = stockRunway.reduce((sum, row) => sum + (prices.get(row.productId) ?? 0) * (row.velocity30 ?? 0), 0);
  const covered = stockRunway.reduce((sum, row) => sum + (row.unitCost ?? row.fallbackUnitCost ? (prices.get(row.productId) ?? 0) * (row.velocity30 ?? 0) : 0), 0);
  const coverage = sales ? Math.round((covered / sales) * 100) : null;
  return {
    clientId, from, to, computedAt: new Date(now).toISOString(), comparisonAvailable: !!brand,
    currency: brand ? CURRENCY : null, hasShopify: !!brand, hasMeta: !!brand, inventoryAvailable: !!brand,
    runwayAvailable: !!brand, marginStatus: brand ? 'READY' : 'NO_SHOPIFY',
    breakEvenRoas: breakEven?.toString() ?? null, actualMetaRoas: actual?.toString() ?? null, metaRoasAvailable: !!brand, metaCurrencyMismatch: false,
    notReachable: false, costCoverage: coverage?.toString() ?? null, isEstimate: coverage != null && coverage < 100,
    belowBreakEven: actual !== null && breakEven !== null && actual < breakEven,
    fixedExpenses: brand ? fixedExpenses(demoClientExpenses(clientId), from, to) : null, stockRunway,
    profitPerOrder: financials?.profitPerOrder ?? null, cac: financials?.cac ?? null,
  };
}

interface DemoInventoryArgs {
  integrationId: string;
  first?: number;
  after?: string;
  search?: string;
  stock?: Uppercase<InventoryFilters['stock']>;
  tracking?: Uppercase<InventoryFilters['tracking']>;
  sort?: { key: InventorySortKey | 'default'; dir: 'asc' | 'desc' };
  variantId?: string;
}

export function demoInventoryPage({ integrationId, first = 50, after, search, stock, tracking, sort, variantId }: DemoInventoryArgs): ShopifyInventoryPage {
  const { items } = demoInventory(integrationId);
  const brand = brandForIntegration(integrationId);
  const now = Date.now();
  const today = reportingToday(brand?.timezone ?? 'UTC', new Date(now));
  const range = closedDateRange('30d', today);
  const wholeStore = [search, stock, tracking, sort, variantId].some(value => value != null);
  const health = brand && wholeStore ? demoBusinessHealth(brandId(brand), range.from, range.to, now) : null;
  const rows = health ? joinInventoryRunway(items, health.stockRunway, today) : items;
  const summary = summarizeStockPlans(rows.map(item => item.stockPlan), today);
  const filters = {
    search: search ?? '',
    stock: (stock ?? 'ALL').toLowerCase() as InventoryFilters['stock'],
    tracking: (tracking ?? 'ALL').toLowerCase() as InventoryFilters['tracking'],
  };
  const matches = variantId ? rows.filter(item => item.variantId === variantId) : filterInventory(rows, filters);
  const activeSort = sort?.key === 'default' ? null
    : sort ? { key: sort.key as InventorySortKey, dir: sort.dir } : defaultInventorySort(rows);
  const ordered = wholeStore ? sortInventory(matches, activeSort) : matches;
  const offset = Number(after?.slice('offset:'.length)) || 0;
  const end = offset + (first ?? 50);
  return {
    items: ordered.slice(offset, end).map(item => ({ ...item, stockPlan: item.stockPlan ?? null })),
    nextCursor: end < ordered.length ? `offset:${end}` : null,
    totalCount: wholeStore ? rows.length : null,
    filteredCount: wholeStore ? ordered.length : null,
    needsReorderCount: rows.some(item => item.stockPlan) ? summary.needsReorder : null,
    nextStockOut: summary.nextStockOut,
    runwayAvailable: wholeStore ? health?.runwayAvailable ?? false : null,
    computedAt: health?.computedAt ?? null,
    truncated: wholeStore ? false : null,
  };
}
