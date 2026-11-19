import { describe, expect, it } from 'vitest';
import type { ShopifyInventoryItem } from '@/types';
import { filterInventory, hasInventoryFilters, NO_INVENTORY_FILTERS, sortInventory, stockStatus } from './inventory-table';

const item = (productTitle: string, quantity: number | null, overrides: Partial<ShopifyInventoryItem> = {}): ShopifyInventoryItem => ({
  productId: `p-${productTitle}`, productTitle, variantId: `v-${productTitle}`, variantTitle: 'Default Title',
  sku: `SKU-${productTitle.toUpperCase()}`, tracked: quantity !== null, quantity, ...overrides,
});

const hoodie = item('Hoodie', 20);
const cap = item('Cap', 2);
const socks = item('Socks', 0);
const sticker = item('Sticker', null, { sku: null });
const belt = item('Belt', 40, { variantTitle: 'Brown' });
const rows = [hoodie, cap, socks, sticker, belt];
const titles = (list: ShopifyInventoryItem[]) => list.map((row) => row.productTitle);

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
