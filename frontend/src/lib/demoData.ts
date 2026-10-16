// Sample data for presentation mode: fictional brands with seeded, repeatable numbers.
// Kept free of React and Apollo so it can be tested on its own. Every value for a given
// calendar day comes from a seed of (brand, day), so the same day always shows the same numbers.

import type {
  AnalysisJob, AppSettings, Client, Dataset, Integration, MetaAdAccount, MetaAdsInsight, MetaConnection,
  Metric, ShopifyInventoryPage, ShopifyOrder, ShopifySetupValues, ShopifyStoreSetup, TrendPoint, TrendSeries,
} from '../types';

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
  products: [string, number][]; // title, price
}

const BRANDS: Brand[] = [
  { slug: 'northwind-botanicals', name: 'Northwind Botanicals', timezone: 'America/Denver', spend: 1850, roas: 3.2, aov: 68, cpc: 1.35,
    products: [['Rosehip Face Oil', 42], ['Calendula Cleansing Balm', 34], ['Night Repair Serum', 58], ['Botanical Gift Set', 96]] },
  { slug: 'copperleaf-coffee', name: 'Copperleaf Coffee Co.', timezone: 'America/New_York', spend: 940, roas: 2.7, aov: 41, cpc: 0.95,
    products: [['House Blend 12oz', 18], ['Single Origin Ethiopia', 22], ['Cold Brew Pack', 29], ['Pour-Over Starter Kit', 64]] },
  { slug: 'tidewater-swim', name: 'Tidewater Swim', timezone: 'America/Los_Angeles', spend: 2450, roas: 2.4, aov: 112, cpc: 1.6,
    products: [['Classic One-Piece', 98], ['Ribbed Bikini Top', 62], ['High-Rise Bottom', 54], ['Linen Cover-Up', 88]] },
  { slug: 'fernhill-pet', name: 'Fernhill Pet Supply', timezone: 'America/Chicago', spend: 620, roas: 1.6, aov: 53, cpc: 1.1,
    products: [['Grain-Free Salmon Kibble', 49], ['Hemp Rope Toy', 14], ['Orthopedic Dog Bed', 129], ['Calming Chews', 26]] },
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
const ratio = (a: number | null, b: number | null) => (a == null || !b ? null : a / b);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (day: string) => Date.parse(day + 'T00:00:00Z');
const brandId = (brand: Brand) => `demo-client-${brand.slug}`;
const brandFor = (clientId: unknown) => BRANDS.find(brand => brandId(brand) === clientId);
const shopDomain = (brand: Brand) => `${brand.slug}-demo.myshopify.com`;
const metaAccountId = (index: number) => `act_9000000000${index + 1}`;

export const demoClients: Client[] = BRANDS.map(brand => ({
  id: brandId(brand), organizationId: ORG_ID, name: brand.name, reportingTimezone: brand.timezone,
}));

export const demoIntegrations = (clientId: unknown): Integration[] => {
  const index = BRANDS.findIndex(brand => brandId(brand) === clientId);
  if (index < 0) return [];
  const brand = BRANDS[index];
  return [
    { id: `demo-meta-${brand.slug}`, clientId: brandId(brand), platform: 'meta_ads', sourceAccountId: metaAccountId(index), sourceTimezone: brand.timezone, enabled: true },
    { id: `demo-shopify-${brand.slug}`, clientId: brandId(brand), platform: 'shopify', sourceAccountId: shopDomain(brand), sourceTimezone: brand.timezone, enabled: true },
  ];
};

const brandForIntegration = (integrationId: unknown) =>
  BRANDS.find(brand => integrationId === `demo-meta-${brand.slug}` || integrationId === `demo-shopify-${brand.slug}`);

interface DayValues { metaSpend: number; metaLinkClicks: number; metaConversions: number; metaConversionValue: number; shopifyNetSales: number; shopifyOrders: number; impressions: number }

/** One brand's numbers for one calendar day. */
function demoDay(brand: Brand, day: string): DayValues {
  const random = seededRandom(`${brand.slug}:${day}`);
  const noise = (spread: number) => 1 + (random() * 2 - 1) * spread;
  const weekday = new Date(dayMs(day)).getUTCDay();
  const drift = 1 + 0.08 * Math.sin(dayMs(day) / DAY_MS / 11 + hash(brand.slug)); // slow multi-week swing
  const spend = cents(brand.spend * WEEKDAY_SPEND[weekday] * drift * noise(0.08));
  const conversionValue = cents(spend * brand.roas * WEEKDAY_ROAS[weekday] * noise(0.15));
  const netSales = cents(conversionValue * 1.45 * noise(0.1)); // Shopify also books organic and email orders
  const clicks = Math.round(spend / (brand.cpc * noise(0.1)));
  return {
    metaSpend: spend,
    metaLinkClicks: clicks,
    metaConversions: Math.round(conversionValue / brand.aov),
    metaConversionValue: conversionValue,
    shopifyNetSales: netSales,
    shopifyOrders: Math.round(netSales / brand.aov),
    impressions: Math.round(clicks * 42 * noise(0.12)),
  };
}

function trendPoint(day: string | null, v: Omit<DayValues, 'impressions'>): TrendPoint {
  return {
    day, ...v,
    roas: ratio(v.metaConversionValue, v.metaSpend),
    mer: ratio(v.shopifyNetSales, v.metaSpend),
    cpa: ratio(v.metaSpend, v.metaConversions),
  };
}

function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let ms = dayMs(from); ms <= dayMs(to) && days.length < 400; ms += DAY_MS) days.push(isoDay(ms));
  return days;
}

/** clientTrends: one USD series for a brand, or summed across every brand when clientId is null. */
export function demoTrends(clientId: unknown, from: string, to: string): TrendSeries[] {
  const brands = clientId == null ? BRANDS : BRANDS.filter(brand => brandId(brand) === clientId);
  if (!brands.length) return [];
  const keys = ['metaSpend', 'metaLinkClicks', 'metaConversions', 'metaConversionValue', 'shopifyNetSales', 'shopifyOrders'] as const;
  const sum = (rows: DayValues[]) => Object.fromEntries(keys.map(key => [key, cents(rows.reduce((acc, row) => acc + row[key], 0))])) as Omit<DayValues, 'impressions'>;
  const perDay = daysBetween(from, to).map(day => ({ day, values: sum(brands.map(brand => demoDay(brand, day))) }));
  return [{
    currency: CURRENCY,
    days: perDay.map(({ day, values }) => trendPoint(day, values)),
    total: trendPoint(null, sum(perDay.map(({ values }) => ({ ...values, impressions: 0 })))),
  }];
}

/** metaAdsInsights: the agency's daily totals across every sample ad account for the last 14 closed days. */
export function demoMetaInsights(now = Date.now()): MetaAdsInsight[] {
  const today = dayMs(isoDay(now));
  return daysBetween(isoDay(today - 14 * DAY_MS), isoDay(today - DAY_MS)).map(day => {
    const rows = BRANDS.map(brand => demoDay(brand, day));
    const total = (key: keyof DayValues) => cents(rows.reduce((acc, row) => acc + row[key], 0));
    const spend = total('metaSpend'), conversions = total('metaConversions'), conversionValue = total('metaConversionValue');
    return {
      date: day, spend, impressions: total('impressions'), clicks: total('metaLinkClicks'), conversions, conversionValue,
      roas: ratio(conversionValue, spend) ?? 0, cpa: ratio(spend, conversions) ?? 0, isMock: true,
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
  metaAppId: '100000000000000', hasMetaAppSecret: true, metaRedirectUri: 'https://api.example.com/meta/callback',
};

export const demoSetupValues: ShopifySetupValues = {
  appUrl: 'https://api.example.com/shopify', redirectUrl: 'https://api.example.com/shopify/callback',
  scopes: 'read_orders,read_products,read_inventory',
};

export const demoStoreSetup = (clientId: unknown): ShopifyStoreSetup[] => {
  const brand = brandFor(clientId);
  return brand ? [{
    ...demoSetupValues, integrationId: `demo-shopify-${brand.slug}`, shopDomain: shopDomain(brand), sourceTimezone: brand.timezone,
    status: 'connected', grantedScopes: demoSetupValues.scopes, installUrl: null,
  }] : [];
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
    quantity: Math.floor(random() * (p === 1 ? 40 : 600)),
  })));
  return { items, nextCursor: null };
}

const METRIC_FIELDS: Record<string, { key: keyof DayValues; unit: string; scale: number }> = {
  ad_spend: { key: 'metaSpend', unit: 'money', scale: 2 },
  conversion_value: { key: 'metaConversionValue', unit: 'money', scale: 2 },
  conversions: { key: 'metaConversions', unit: 'count', scale: 0 },
  impressions: { key: 'impressions', unit: 'count', scale: 0 },
  clicks: { key: 'metaLinkClicks', unit: 'count', scale: 0 },
  order_revenue: { key: 'shopifyNetSales', unit: 'money', scale: 2 },
  order_count: { key: 'shopifyOrders', unit: 'count', scale: 0 },
};

/** metrics: one normalized row per day in range for the chosen key (newest first, capped by limit). */
export function demoMetrics(vars: Record<string, unknown>, now = Date.now()): Metric[] {
  const brand = brandForIntegration(vars.integrationId);
  const field = METRIC_FIELDS[String(vars.metricKey)];
  if (!brand || !field) return [];
  const to = Math.min(dayMs(String(vars.to).slice(0, 10)), dayMs(isoDay(now)) - DAY_MS);
  const from = Math.max(dayMs(String(vars.from).slice(0, 10)), to - 89 * DAY_MS);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  return daysBetween(isoDay(from), isoDay(to)).reverse().slice(0, Number(vars.limit) || 100).map(day => ({
    id: `demo-metric-${brand.slug}-${vars.metricKey}-${day}`, integrationId: String(vars.integrationId), metricKey: String(vars.metricKey),
    granularity: String(vars.granularity ?? 'day'), sourceKey: String(vars.metricKey), attributionKey: String(vars.attributionKey ?? 'none'),
    periodStart: `${day}T00:00:00.000Z`, periodEnd: `${isoDay(dayMs(day) + DAY_MS)}T00:00:00.000Z`,
    valueScaled: String(Math.round(demoDay(brand, day)[field.key] * 10 ** field.scale)), scale: field.scale, unit: field.unit,
    currency: field.unit === 'money' ? CURRENCY : '', isMock: true, importedAt: new Date(dayMs(day) + DAY_MS + 3_600_000).toISOString(),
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

export const demoOrganizations = [{ id: ORG_ID, myRole: 'OWNER' }];
