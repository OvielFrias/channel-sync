// The three fictional presentation-mode brands, their catalogs and their seeded daily numbers.
// Shared by demoData (overview, ads, store) and demoEmail (Klaviyo and Omnisend), so both read the same days.

import type { ClientOverviewDay } from '@/types';

export const DAY_MS = 86_400_000;
export const CURRENCY = 'USD';

export interface DemoProduct {
  title: string;
  handle: string;
  price: number;
  variants: string[];
}

export interface Brand {
  slug: string;
  name: string;
  timezone: string;
  spend: number; // typical daily Meta spend
  roas: number; // typical Meta-attributed ROAS
  aov: number; // average order value
  cpc: number; // cost per link click
  /** Meta ROAS multiplier over the last 30 days, so one brand shows a recent MER drop. */
  slump: number;
  /** Demand by calendar month, January first; spend and sales follow it. */
  season: number[];
  /** Break-even ROAS shown on Business Health. */
  breakEven: number;
  products: DemoProduct[];
}

const product = (title: string, price: number, variants = ['Default Title']): DemoProduct => ({
  title, price, variants, handle: title.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
});
const SIZES = ['S', 'M', 'L'];
const BEANS = ['Whole bean', 'Ground'];

// One healthy brand, one whose MER dropped this month, one below the MER floor.
export const BRANDS: Brand[] = [
  { slug: 'northwind-botanicals', name: 'Northwind Botanicals', timezone: 'America/Denver', spend: 1850, roas: 3.2, aov: 68, cpc: 1.35, slump: 1,
    season: [0.9, 0.97, 0.95, 1, 1.06, 0.95, 0.9, 0.92, 0.97, 1.0, 1.22, 1.28], breakEven: 2.05,
    products: [
      product('Rosehip Face Oil', 42, ['Standard', 'Large']), product('Calendula Cleansing Balm', 34, ['Standard', 'Large']),
      product('Night Repair Serum', 58), product('Botanical Gift Set', 96), product('Hydrating Rose Toner', 28, ['Standard', 'Large']),
      product('Vitamin C Brightening Serum', 54), product('Sea Buckthorn Eye Cream', 38), product('Lavender Overnight Mask', 44),
      product('Daily Mineral SPF 30', 36), product('Travel Minis Kit', 32),
    ] },
  { slug: 'copperleaf-coffee', name: 'Copperleaf Coffee Co.', timezone: 'America/New_York', spend: 940, roas: 2.7, aov: 41, cpc: 0.95, slump: 0.7,
    season: [1.02, 0.95, 0.94, 0.93, 0.95, 0.98, 1.0, 0.97, 0.98, 1.02, 1.18, 1.32], breakEven: 2.3,
    products: [
      product('House Blend 12oz', 18, BEANS), product('Single Origin Ethiopia', 22, BEANS), product('Cold Brew Pack', 29, ['4-pack', '8-pack']),
      product('Pour-Over Starter Kit', 64), product('Decaf Swiss Water', 19, BEANS), product('Espresso Forte', 20, BEANS),
      product('Single Origin Colombia Huila', 21, BEANS), product('Holiday Spice Blend', 21, BEANS), product('Ceramic Dripper', 32),
      product('Coffee Subscription Box', 48), product('Copperleaf Travel Mug', 28),
    ] },
  { slug: 'tidewater-swim', name: 'Tidewater Swim', timezone: 'America/Los_Angeles', spend: 2450, roas: 1.25, aov: 112, cpc: 1.6, slump: 1,
    season: [0.55, 0.62, 0.82, 1.05, 1.32, 1.45, 1.4, 1.15, 0.85, 0.7, 0.78, 0.72], breakEven: 2.45,
    products: [
      product('Classic One-Piece', 98, SIZES), product('Ribbed Bikini Top', 62, SIZES), product('High-Rise Bottom', 54, SIZES),
      product('Linen Cover-Up', 88, ['One size']), product('Scoop-Back One-Piece', 108, SIZES), product('Triangle Bikini Top', 58, SIZES),
      product('Tie-Side Bottom', 52, SIZES), product('Long Sleeve Rash Guard', 76, SIZES), product('Woven Beach Tote', 64, ['One size']),
      product('Sun Bucket Hat', 38, ['One size']),
    ] },
];

// Busier weekends, a Monday catch-up, a mid-week dip. Index 0 is Sunday.
const WEEKDAY_SPEND = [1.12, 1.04, 0.97, 0.94, 0.99, 1.06, 1.16];
const WEEKDAY_ROAS = [1.08, 0.98, 0.95, 0.96, 1.0, 1.03, 1.1];

/** 32-bit string hash (FNV-1a) used to seed the generator. */
export function hash(text: string): number {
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

export const cents = (value: number) => Math.round(value * 100) / 100;
export const ratio = (a: number, b: number, times = 1) => (b > 0 ? cents((a / b) * times) : null);
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const dayMs = (day: string) => Date.parse(String(day).slice(0, 10) + 'T00:00:00Z');
export const addDays = (day: string, days: number) => isoDay(dayMs(day) + days * DAY_MS);
export const brandId = (brand: Brand) => `demo-client-${brand.slug}`;
export const metaId = (brand: Brand) => `demo-meta-${brand.slug}`;
export const shopifyId = (brand: Brand) => `demo-shopify-${brand.slug}`;
export const emailId = (brand: Brand) => `demo-email-${brand.slug}`;
export const brandFor = (clientId: unknown) => BRANDS.find(brand => brandId(brand) === clientId);
export const shopDomain = (brand: Brand) => `${brand.slug}-demo.myshopify.com`;

/** Shopify GIDs, so links between Inventory, Product settings and email tags use the same ids as a real store. */
export const productGid = (brand: Brand, p: number) => `gid://shopify/Product/${8_120_000_000_000 + BRANDS.indexOf(brand) * 10_000 + p * 17}`;
export const variantGid = (brand: Brand, p: number, v: number) =>
  `gid://shopify/ProductVariant/${45_120_000_000_000 + BRANDS.indexOf(brand) * 100_000 + p * 100 + v}`;

export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let ms = dayMs(from); ms <= dayMs(to) && days.length < 400; ms += DAY_MS) days.push(isoDay(ms));
  return days;
}

/** `to` capped at today, so sample data never shows the future. */
export const rangeDays = (from: string, to: string, now: number) =>
  daysBetween(from, isoDay(Math.min(dayMs(to), dayMs(isoDay(now)))));

/** Black Friday: the day after the fourth Thursday of November. */
export function blackFriday(year: number): string {
  const first = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  return isoDay(Date.UTC(year, 10, 1 + ((4 - first + 7) % 7) + 21 + 1));
}

/** The brand's seasonal demand on a day, eased between month midpoints, with a Black Friday to Cyber Monday peak. */
export function seasonFactor(brand: Brand, day: string): number {
  const date = new Date(dayMs(day));
  const position = date.getUTCMonth() + (date.getUTCDate() - 15) / 30;
  const low = Math.floor(position);
  const at = (month: number) => brand.season[(month + 12) % 12];
  const eased = at(low) + (at(low + 1) - at(low)) * (position - low);
  const sinceBlackFriday = (dayMs(day) - dayMs(blackFriday(date.getUTCFullYear()))) / DAY_MS;
  return eased * (sinceBlackFriday >= 0 && sinceBlackFriday <= 3 ? 1.7 : 1);
}

/** One brand's numbers for one calendar day, in the shape of a clientOverview day (email fields are added by the caller). */
export function demoDay(brand: Brand, day: string, now: number): ClientOverviewDay {
  const random = seededRandom(`${brand.slug}:${day}`);
  const noise = (spread: number) => 1 + (random() * 2 - 1) * spread;
  const weekday = new Date(dayMs(day)).getUTCDay();
  const drift = 1 + 0.08 * Math.sin(dayMs(day) / DAY_MS / 11 + hash(brand.slug)); // slow multi-week swing
  const recent = dayMs(isoDay(now)) - dayMs(day) < 30 * DAY_MS;
  const spend = cents(brand.spend * seasonFactor(brand, day) * WEEKDAY_SPEND[weekday] * drift * noise(0.08));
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
