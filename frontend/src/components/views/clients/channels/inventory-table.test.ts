import { describe, expect, it } from 'vitest';
import type { StockRunway } from '@/lib/business-health';
import type { ShopifyInventoryItem } from '@/types';
import {
  COVER_DAYS, filterInventory, formatStockDate, hasInventoryFilters, joinInventoryRunway, NO_INVENTORY_FILTERS,
  sortInventory, stockPlan, stockStatus, summarizeStockPlans, type InventorySortKey,
} from './inventory-table';

const item = (productTitle: string, quantity: number | null, overrides: Partial<ShopifyInventoryItem> = {}): ShopifyInventoryItem => ({
  productId: `p-${productTitle}`, productTitle, variantId: `gid://shopify/ProductVariant/${productTitle}`, variantTitle: 'Default Title',
  sku: `SKU-${productTitle.toUpperCase()}`, tracked: quantity !== null, quantity, ...overrides,
});

const hoodie = item('Hoodie', 20);
const cap = item('Cap', 2);
const socks = item('Socks', 0);
const sticker = item('Sticker', null, { sku: null });
const belt = item('Belt', 40, { variantTitle: 'Brown' });
const rows = [hoodie, cap, socks, sticker, belt];
const titles = (list: ShopifyInventoryItem[]) => list.map((row) => row.productTitle);

const today = '2026-11-20';
const runway = (variant: ShopifyInventoryItem, overrides: Partial<StockRunway> = {}): StockRunway => ({
  variantId: variant.variantId, productTitle: variant.productTitle, variantTitle: variant.variantTitle ?? 'Default Title',
  sku: variant.sku, quantity: variant.quantity, unitCost: null, fallbackUnitCost: null, variantLeadTimeDays: null,
  velocity30: 0.6, velocity7: 0.5, daysLeft: 28, stockOutDate: '2026-12-18', leadTimeDays: 14,
  belowLeadTime: false, ...overrides,
});

describe('stock planning', () => {
  it('recalculates the plan from live stock after a restock', () => {
    const [restocked] = joinInventoryRunway([item('Hoodie', 100)], [
      runway(hoodie, { quantity: 3, velocity30: 1, daysLeft: 3, stockOutDate: '2026-11-23', belowLeadTime: true }),
    ], today);
    expect(restocked.stockPlan).toMatchObject({
      daysLeft: 100, stockOutDate: '2027-02-28', belowLeadTime: false,
      reorderBy: '2027-02-14', reorderNow: false, needsReorder: false, suggestedOrder: 0,
    });
  });

  it('calculates date-only reorder deadlines and rounds up the suggested units before subtracting live stock', () => {
    const plan = stockPlan(runway(hoodie, { leadTimeDays: 19 }), hoodie.quantity, today);
    expect(COVER_DAYS).toBe(30);
    expect(plan).toMatchObject({ reorderBy: '2026-12-04', suggestedOrder: 10, needsReorder: true, reorderNow: false });
    expect(formatStockDate(plan.reorderBy)).toBe('Dec 4');
    expect(stockPlan(runway(belt), belt.quantity, today).suggestedOrder).toBe(0);
    expect(stockPlan(runway(socks, { velocity30: null }), 0, today).suggestedOrder).toBeNull();
    expect(stockPlan(runway(sticker), null, today).suggestedOrder).toBeNull();
  });

  it('avoids rounding a whole sales total up or shifting its stock-out date', () => {
    expect(stockPlan({ velocity30: 31 / 30, leadTimeDays: 0 }, 0, today).suggestedOrder).toBe(31);
    expect(stockPlan({ velocity30: 31 / 30, leadTimeDays: 30 }, 31, today)).toMatchObject({
      daysLeft: 30, stockOutDate: '2026-12-20', belowLeadTime: false, reorderBy: today, reorderNow: false,
    });
  });

  it('uses the 30-day rate, hides runway for untracked variants, and treats oversold stock as zero runway', () => {
    const variants = [hoodie, item('Cap', 2, { tracked: false }), item('Socks', -3)];
    const joined = joinInventoryRunway(variants, [
      runway(hoodie, { velocity30: 0, velocity7: 2 }),
      runway(cap),
      runway(socks),
    ], today);
    expect(joined[0].stockPlan).toMatchObject({ daysLeft: null, stockOutDate: null, needsReorder: false });
    expect(joined[1].stockPlan).toMatchObject({ daysLeft: null, stockOutDate: null, needsReorder: false, suggestedOrder: null });
    expect(joined[2].stockPlan).toMatchObject({ daysLeft: 0, stockOutDate: today, needsReorder: true });
  });

  it('flags overdue deadlines and lead-time risk as Now, and includes exactly 14 days out', () => {
    const joined = joinInventoryRunway(rows, [
      runway(hoodie, { leadTimeDays: 19 }),
      runway(cap),
      runway(socks),
      runway(belt),
    ], today);
    expect(joined[1].stockPlan).toMatchObject({ reorderBy: '2026-11-09', reorderNow: true });
    expect(joined[2].stockPlan).toMatchObject({ reorderBy: '2026-11-06', reorderNow: true });
    expect(joined[3].stockPlan).toBeUndefined();
    expect(titles(filterInventory(joined, { ...NO_INVENTORY_FILTERS, stock: 'reorder' }))).toEqual(['Hoodie', 'Cap', 'Socks']);
    expect(summarizeStockPlans(joined.map((row) => row.stockPlan), today)).toEqual({ needsReorder: 3, nextStockOut: today });
  });

  it('joins by variant GID and defaults to earliest reorder deadline', () => {
    const joined = joinInventoryRunway([hoodie, cap, sticker], [
      runway(cap, { productTitle: hoodie.productTitle }),
      runway(hoodie, { leadTimeDays: 45 }),
    ], today);
    expect(joined[0].stockPlan?.leadTimeDays).toBe(45);
    expect(joined[2].stockPlan).toBeUndefined();
    expect(titles(sortInventory(joined))).toEqual(['Hoodie', 'Cap', 'Sticker']);
    expect(titles(sortInventory(rows))).toEqual(['Socks', 'Cap', 'Belt', 'Hoodie', 'Sticker']);
  });

  it.each<InventorySortKey>(['daysLeft', 'stockOutDate', 'reorderBy', 'suggestedOrder'])(
    'sorts %s both ways with missing values last',
    (key) => {
      const joined = joinInventoryRunway([hoodie, sticker, cap], [
        runway(hoodie, { velocity30: 2 }),
        runway(cap),
      ], today);
      expect(titles(sortInventory(joined, { key, dir: 'asc' }))).toEqual(['Cap', 'Hoodie', 'Sticker']);
      expect(titles(sortInventory(joined, { key, dir: 'desc' }))).toEqual(['Hoodie', 'Cap', 'Sticker']);
    },
  );
});

describe('stockStatus', () => {
  it('splits tracked variants at zero and the low-stock threshold', () => {
    expect([socks, cap, item('Five', 5), item('Six', 6), sticker].map(stockStatus)).toEqual(['out', 'low', 'low', 'in', null]);
    expect(stockStatus({ tracked: true, quantity: null })).toBeNull();
  });
});

describe('sortInventory', () => {
  it('keeps low stock first by quantity, then the rest by title, when no column is chosen', () => {
    expect(titles(sortInventory(rows, null))).toEqual(['Socks', 'Cap', 'Belt', 'Hoodie', 'Sticker']);
  });

  it('sorts each column both ways and keeps missing values last', () => {
    expect(titles(sortInventory(rows, { key: 'product', dir: 'asc' }))).toEqual(['Belt', 'Cap', 'Hoodie', 'Socks', 'Sticker']);
    expect(titles(sortInventory(rows, { key: 'product', dir: 'desc' }))).toEqual(['Sticker', 'Socks', 'Hoodie', 'Cap', 'Belt']);
    expect(titles(sortInventory(rows, { key: 'sku', dir: 'desc' }))).toEqual(['Socks', 'Hoodie', 'Cap', 'Belt', 'Sticker']);
    expect(titles(sortInventory(rows, { key: 'quantity', dir: 'asc' }))).toEqual(['Socks', 'Cap', 'Hoodie', 'Belt', 'Sticker']);
    expect(titles(sortInventory(rows, { key: 'quantity', dir: 'desc' }))).toEqual(['Belt', 'Hoodie', 'Cap', 'Socks', 'Sticker']);
  });

  it('breaks ties in the default order, so tracked rows stay low stock first', () => {
    expect(titles(sortInventory(rows, { key: 'tracked', dir: 'asc' }))).toEqual(['Socks', 'Cap', 'Belt', 'Hoodie', 'Sticker']);
    expect(titles(sortInventory(rows, { key: 'tracked', dir: 'desc' }))).toEqual(['Sticker', 'Socks', 'Cap', 'Belt', 'Hoodie']);
  });

  it('does not reorder the input array', () => {
    const input = [...rows];
    sortInventory(input, { key: 'product', dir: 'asc' });
    expect(input).toEqual(rows);
  });
});

describe('filterInventory', () => {
  it('searches product, variant and SKU', () => {
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, search: ' brown ' }))).toEqual(['Belt']);
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, search: 'sku-cap' }))).toEqual(['Cap']);
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, search: 'hood' }))).toEqual(['Hoodie']);
  });

  it('filters by stock status and tracking, and combines them', () => {
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, stock: 'out' }))).toEqual(['Socks']);
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, stock: 'low' }))).toEqual(['Cap']);
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, stock: 'in' }))).toEqual(['Hoodie', 'Belt']);
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, tracking: 'untracked' }))).toEqual(['Sticker']);
    expect(titles(filterInventory(rows, { ...NO_INVENTORY_FILTERS, tracking: 'tracked' }))).toEqual(['Hoodie', 'Cap', 'Socks', 'Belt']);
    expect(filterInventory(rows, { search: 'hoodie', stock: 'low', tracking: 'all' })).toEqual([]);
    expect(filterInventory(rows, NO_INVENTORY_FILTERS)).toEqual(rows);
  });

  it('reports whether any filter is set, ignoring a blank search', () => {
    expect(hasInventoryFilters(NO_INVENTORY_FILTERS)).toBe(false);
    expect(hasInventoryFilters({ ...NO_INVENTORY_FILTERS, search: '  ' })).toBe(false);
    expect(hasInventoryFilters({ ...NO_INVENTORY_FILTERS, tracking: 'tracked' })).toBe(true);
  });
});
