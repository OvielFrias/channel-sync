// Sample data for presentation mode: three fictional brands with seeded, repeatable numbers.
// Kept free of React and Apollo so it can be tested on its own. Every value for a given
// calendar day comes from a seed of (brand, day), so the same day always shows the same numbers.

import type {
  AnalysisJob, AppSettings, Client, ClientNote, ClientOverview, ClientOverviewDay, ClientOverviewSummary,
  ClientOverviewTotals, Dataset, Integration, MetaAdAccount, MetaAdsInsight, MetaConnection, Metric, Notification, Organization,
  ShopifyInventoryPage, ShopifyOrder, ShopifySetup, StockAlertRule, ThresholdRules,
} from '@/types';

import type { ClientBusinessHealth } from './business-health';

const ORG_ID = 'demo-org';
const DAY_MS = 86_400_000;
const CURRENCY = 'USD';

interface Brand {
  slug: string;
  name: string;
  timezone: string;
  spend: number; // typical daily Meta spend
  roas: number; // typical Meta-attributed ROAS
  aov: number; // average order value
  cpc: number; // cost per link click
  /** Meta ROAS multiplier over the last 30 days, so one brand shows a recent MER drop. */
  slump: number;
  products: [string, number][]; // title, price
}

// One healthy brand, one whose MER dropped this month, one below the MER floor.
const BRANDS: Brand[] = [
  { slug: 'northwind-botanicals', name: 'Northwind Botanicals', timezone: 'America/Denver', spend: 1850, roas: 3.2, aov: 68, cpc: 1.35, slump: 1,
    products: [['Rosehip Face Oil', 42], ['Calendula Cleansing Balm', 34], ['Night Repair Serum', 58], ['Botanical Gift Set', 96]] },
  { slug: 'copperleaf-coffee', name: 'Copperleaf Coffee Co.', timezone: 'America/New_York', spend: 940, roas: 2.7, aov: 41, cpc: 0.95, slump: 0.7,
    products: [['House Blend 12oz', 18], ['Single Origin Ethiopia', 22], ['Cold Brew Pack', 29], ['Pour-Over Starter Kit', 64]] },
  { slug: 'tidewater-swim', name: 'Tidewater Swim', timezone: 'America/Los_Angeles', spend: 2450, roas: 1.25, aov: 112, cpc: 1.6, slump: 1,
    products: [['Classic One-Piece', 98], ['Ribbed Bikini Top', 62], ['High-Rise Bottom', 54], ['Linen Cover-Up', 88]] },
];

// Busier weekends, a Monday catch-up, a mid-week dip. Index 0 is Sunday.
const WEEKDAY_SPEND = [1.12, 1.04, 0.97, 0.94, 0.99, 1.06, 1.16];
const WEEKDAY_ROAS = [1.08, 0.98, 0.95, 0.96, 1.0, 1.03, 1.1];

/** 32-bit string hash (FNV-1a) used to seed the generator. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Mulberry32: a small seeded generator returning numbers in [0, 1). */
export function seededRandom(seed: string): () => number {
  let a = hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cents = (value: number) => Math.round(value * 100) / 100;
const ratio = (a: number, b: number, times = 1) => (b > 0 ? cents((a / b) * times) : null);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (day: string) => Date.parse(String(day).slice(0, 10) + 'T00:00:00Z');
const brandId = (brand: Brand) => `demo-client-${brand.slug}`;
const metaId = (brand: Brand) => `demo-meta-${brand.slug}`;
const shopifyId = (brand: Brand) => `demo-shopify-${brand.slug}`;
const brandFor = (clientId: unknown) => BRANDS.find(brand => brandId(brand) === clientId);
const brandForIntegration = (integrationId: unknown) =>
  BRANDS.find(brand => integrationId === metaId(brand) || integrationId === shopifyId(brand));
const shopDomain = (brand: Brand) => `${brand.slug}-demo.myshopify.com`;
const metaAccountId = (index: number) => `act_9000000000${index + 1}`;

function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let ms = dayMs(from); ms <= dayMs(to) && days.length < 400; ms += DAY_MS) days.push(isoDay(ms));
  return days;
}

/** `to` capped at today, so sample data never shows the future. */
const rangeDays = (from: string, to: string, now: number) =>
  daysBetween(from, isoDay(Math.min(dayMs(to), dayMs(isoDay(now)))));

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
    rule('product', `demo-product-${brand.slug}-0`, DEMO_PRODUCT_THRESHOLD),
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
    { ...shared, id: metaId(brand), platform: 'meta_ads', sourceAccountId: metaAccountId(index) },
    { ...shared, id: shopifyId(brand), platform: 'shopify', sourceAccountId: shopDomain(brand) },
  ];
}

export const demoIntegrations = (clientId: unknown): Integration[] => {
  const index = BRANDS.findIndex(brand => brandId(brand) === clientId);
  return index < 0 ? [] : brandIntegrations(BRANDS[index], index);
};

export const demoAllIntegrations = (): Integration[] => BRANDS.flatMap(brandIntegrations);

/** One brand's numbers for one calendar day, in the shape of a clientOverview day. */
function demoDay(brand: Brand, day: string, now: number): ClientOverviewDay {
  const random = seededRandom(`${brand.slug}:${day}`);
  const noise = (spread: number) => 1 + (random() * 2 - 1) * spread;
  const weekday = new Date(dayMs(day)).getUTCDay();
  const drift = 1 + 0.08 * Math.sin(dayMs(day) / DAY_MS / 11 + hash(brand.slug)); // slow multi-week swing
  const recent = dayMs(isoDay(now)) - dayMs(day) < 30 * DAY_MS;
  const spend = cents(brand.spend * WEEKDAY_SPEND[weekday] * drift * noise(0.08));
  const metaRevenue = cents(spend * brand.roas * (recent ? brand.slump : 1) * WEEKDAY_ROAS[weekday] * noise(0.15));
  const revenue = cents(metaRevenue * 1.45 * noise(0.1)); // Shopify also books organic and email orders
  const clicks = Math.round(spend / (brand.cpc * noise(0.1)));
  const orders = Math.round(revenue / brand.aov);
  return {
    date: day,
    spend,
    metaRevenue,
    metaConversions: Math.round(metaRevenue / brand.aov),
    impressions: Math.round(clicks * 42 * noise(0.12)),
    clicks,
    revenue,
    orders,
    sessions: Math.round(orders / (0.024 * noise(0.15))),
  };
}

function totalsOf(days: ClientOverviewDay[]): ClientOverviewTotals {
  const sum = (key: Exclude<keyof ClientOverviewDay, 'date'>) => cents(days.reduce((acc, day) => acc + (day[key] ?? 0), 0));
  const spend = sum('spend'), revenue = sum('revenue'), orders = sum('orders'), metaRevenue = sum('metaRevenue');
  const impressions = sum('impressions'), clicks = sum('clicks'), sessions = sum('sessions');
  return {
    spend, revenue, orders, metaRevenue, metaConversions: sum('metaConversions'), impressions, clicks, sessions,
    mer: ratio(revenue, spend), blendedCpa: ratio(spend, orders), aov: ratio(revenue, orders), metaRoas: ratio(metaRevenue, spend),
    ctr: ratio(clicks, impressions, 100), cpm: ratio(spend, impressions, 1000), conversionRate: ratio(orders, sessions, 100),
  };
}

/** The same number of days immediately before `from`, as the server compares against. */
function previousRange(from: string, to: string): [string, string] {
  const length = Math.max(1, Math.round((dayMs(to) - dayMs(from)) / DAY_MS) + 1);
  return [isoDay(dayMs(from) - length * DAY_MS), isoDay(dayMs(from) - DAY_MS)];
}

const lastDataAt = (now: number) => new Date(now - 2 * 3_600_000).toISOString();

function summaryFor(brand: Brand, from: string, to: string, now: number) {
  const days = rangeDays(from, to, now).map(day => demoDay(brand, day, now));
  const [prevFrom, prevTo] = previousRange(from, to);
  return {
    days,
    summary: {
      clientId: brandId(brand), currency: CURRENCY, mixedCurrency: false, isMock: false, hasShopify: true, hasMeta: true,
      lastDataAt: lastDataAt(now), totals: totalsOf(days), previousTotals: totalsOf(daysBetween(prevFrom, prevTo).map(day => demoDay(brand, day, now))),
    } satisfies ClientOverviewSummary,
  };
}

export function demoClientOverview(clientId: unknown, from: string, to: string, now = Date.now()): ClientOverview | null {
  const brand = brandFor(clientId);
  if (!brand) return null;
  const { days, summary } = summaryFor(brand, from, to, now);
  const index = BRANDS.indexOf(brand);
  const { lastDataAt: at, ...rest } = summary;
  return {
    ...rest, from, to, days,
    channels: [
      { integrationId: metaId(brand), platform: 'meta_ads', sourceAccountId: metaAccountId(index), spend: summary.totals.spend, revenue: 0, orders: 0, lastDataAt: at },
      { integrationId: shopifyId(brand), platform: 'shopify', sourceAccountId: shopDomain(brand), spend: 0, revenue: summary.totals.revenue, orders: summary.totals.orders, lastDataAt: at },
    ],
  };
}

export const demoClientsOverview = (from: string, to: string, now = Date.now()): ClientOverviewSummary[] =>
  BRANDS.map(brand => summaryFor(brand, from, to, now).summary);

export function demoClientNotes(clientId: unknown, now = Date.now()): ClientNote[] {
  const brand = brandFor(clientId);
  if (!brand) return [];
  const day = (offset: number) => `${isoDay(now - offset * DAY_MS)}T00:00:00.000Z`;
  const note = (id: string, fields: Partial<ClientNote>): ClientNote => ({
    id: `demo-note-${brand.slug}-${id}`, clientId: brandId(brand), type: 'OTHER', title: '', body: '', startDate: day(0), endDate: null,
    url: null, status: null, result: null, createdBy: 'demo-presenter', createdAt: day(30), updatedAt: day(30), ...fields,
  });
  return [
    note('promo', { type: 'PROMO', title: 'Fall sale: 20% off sitewide', body: 'Email and paid social push.', startDate: day(18), endDate: day(12) }),
    note('test', { type: 'SITE_TEST', title: 'Product page layout test', body: 'Reviews moved above the fold.', startDate: day(9), status: 'running' }),
  ];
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
    const gross = Array.from({ length: items }, () => brand.products[Math.floor(random() * brand.products.length)][1]).reduce((a, b) => a + b, 0);
    const discount = random() < 0.3 ? cents(gross * 0.15) : 0;
    orders.push({
      id: `demo-order-${brand.slug}-${i}`, name: `#${4800 - i}`, createdAt: new Date(at).toISOString(),
      financialStatus: random() < 0.04 ? 'refunded' : 'paid', totalPrice: (gross - discount).toFixed(2), totalDiscounts: discount.toFixed(2), currency: CURRENCY,
    });
  }
  return orders;
}

export function demoInventory(integrationId: unknown): ShopifyInventoryPage {
  const brand = brandForIntegration(integrationId);
  if (!brand) return { items: [], nextCursor: null };
  const random = seededRandom(`${brand.slug}:inventory`);
  const items = brand.products.flatMap(([title], p) => ['Standard', 'Large'].map((variant, v) => ({
    productId: `demo-product-${brand.slug}-${p}`, productTitle: title, variantId: `demo-variant-${brand.slug}-${p}-${v}`,
    variantTitle: variant, sku: `${brand.slug.slice(0, 3).toUpperCase()}-${100 + p * 10 + v}`, tracked: true,
    // The brand with a low-stock alert really is low in the sample inventory view.
    quantity: p === 0 && v === 0 && brand.slug === LOW_STOCK_BRAND
      ? DEMO_LOW_QUANTITY
      : Math.floor(random() * (p === 1 ? 40 : 600)),
  })));
  return { items, nextCursor: null };
}

const METRIC_FIELDS: Record<string, { key: Exclude<keyof ClientOverviewDay, 'date'>; unit: string; scale: number }> = {
  ad_spend: { key: 'spend', unit: 'money', scale: 2 },
  conversion_value: { key: 'metaRevenue', unit: 'money', scale: 2 },
  conversions: { key: 'metaConversions', unit: 'count', scale: 0 },
  impressions: { key: 'impressions', unit: 'count', scale: 0 },
  clicks: { key: 'clicks', unit: 'count', scale: 0 },
  order_revenue: { key: 'revenue', unit: 'money', scale: 2 },
  order_count: { key: 'orders', unit: 'count', scale: 0 },
};

/** metrics: one normalized row per day in range for the chosen key (newest first, capped by limit). */
export function demoMetrics(vars: Record<string, unknown>, now = Date.now()): Metric[] {
  const brand = brandForIntegration(vars.integrationId);
  const field = METRIC_FIELDS[String(vars.metricKey)];
  if (!brand || !field) return [];
  const to = Math.min(dayMs(String(vars.to)), dayMs(isoDay(now)) - DAY_MS);
  const from = Math.max(dayMs(String(vars.from)), to - 89 * DAY_MS);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  return daysBetween(isoDay(from), isoDay(to)).reverse().slice(0, Number(vars.limit) || 100).map(day => ({
    id: `demo-metric-${brand.slug}-${vars.metricKey}-${day}`, integrationId: String(vars.integrationId), metricKey: String(vars.metricKey),
    granularity: String(vars.granularity ?? 'day'), sourceKey: `day:${day}`, attributionKey: String(vars.attributionKey ?? 'none'),
    periodStart: `${day}T00:00:00.000Z`, periodEnd: `${isoDay(dayMs(day) + DAY_MS)}T00:00:00.000Z`,
    valueScaled: String(Math.round((demoDay(brand, day, now)[field.key] ?? 0) * 10 ** field.scale)), scale: field.scale, unit: field.unit,
    currency: field.unit === 'money' ? CURRENCY : '', isMock: false, importedAt: new Date(dayMs(day) + DAY_MS + 3_600_000).toISOString(),
  }));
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

export function demoBusinessHealth(clientId: string, from: string, to: string, now = Date.now()): ClientBusinessHealth {
  const brand = brandFor(clientId);
  const actual = brand ? demoClientOverview(clientId, from, to, now)?.totals.metaRoas ?? null : null;
  const breakEven = brand ? 2.1 : null;
  const stockRunway = (brand ? demoInventory(shopifyId(brand)).items : []).map((item, index) => {
    const velocity30 = index === 0 ? 2 : 1;
    const daysLeft = item.quantity === null ? null : item.quantity / velocity30;
    return {
      ...item, unitCost: index === 1 || index === 2 ? null : '4.25', fallbackUnitCost: index === 2 ? '6.50' : null,
      variantLeadTimeDays: null, velocity30, velocity7: velocity30 + 0.3, daysLeft,
      stockOutDate: daysLeft === null ? null : isoDay(now + Math.floor(daysLeft) * DAY_MS),
      leadTimeDays: 14, belowLeadTime: daysLeft !== null && daysLeft < 14,
    };
  }).sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));
  return {
    clientId, from, to, computedAt: new Date(now).toISOString(), comparisonAvailable: !!brand,
    currency: brand ? CURRENCY : null, hasShopify: !!brand, hasMeta: !!brand, inventoryAvailable: !!brand,
    runwayAvailable: !!brand, marginStatus: brand ? 'READY' : 'NO_SHOPIFY',
    breakEvenRoas: breakEven?.toString() ?? null, actualMetaRoas: actual?.toString() ?? null, metaRoasAvailable: !!brand, metaCurrencyMismatch: false,
    notReachable: false, costCoverage: brand ? '88' : null, isEstimate: !!brand,
    belowBreakEven: actual !== null && breakEven !== null && actual < breakEven,
    fixedExpenses: brand ? '180' : null, stockRunway,
  };
}
