import type { ShopifyInventoryItem } from '@/types';
import { isLowStock, LOW_STOCK_THRESHOLD } from './channel-utils';

export type StockStatus = 'out' | 'low' | 'in';

/** Stock status of a tracked variant, or null when Shopify does not track its quantity. */
export function stockStatus(item: Pick<ShopifyInventoryItem, 'tracked' | 'quantity'>): StockStatus | null {
  if (!item.tracked || item.quantity === null) return null;
  if (item.quantity <= 0) return 'out';
  return item.quantity <= LOW_STOCK_THRESHOLD ? 'low' : 'in';
}

export interface InventoryFilters {
  search: string;
  stock: 'all' | StockStatus;
  tracking: 'all' | 'tracked' | 'untracked';
}

export const NO_INVENTORY_FILTERS: InventoryFilters = { search: '', stock: 'all', tracking: 'all' };

export function hasInventoryFilters(filters: InventoryFilters) {
  return filters.search.trim() !== '' || filters.stock !== 'all' || filters.tracking !== 'all';
}

/** Search covers product, variant and SKU; the stock filter only matches tracked variants. */
export function filterInventory(items: ShopifyInventoryItem[], filters: InventoryFilters) {
  const search = filters.search.trim().toLowerCase();
  return items.filter((item) => {
    if (search && ![item.productTitle, item.variantTitle, item.sku].some((text) => text?.toLowerCase().includes(search))) return false;
    if (filters.stock !== 'all' && stockStatus(item) !== filters.stock) return false;
    if (filters.tracking === 'tracked') return item.tracked;
    if (filters.tracking === 'untracked') return !item.tracked;
    return true;
  });
}

export type InventorySortKey = 'product' | 'sku' | 'tracked' | 'quantity';
/** null keeps the default order: low stock first by quantity, then by product title. */
export type InventorySort = { key: InventorySortKey; dir: 'asc' | 'desc' } | null;

function compareDefault(a: ShopifyInventoryItem, b: ShopifyInventoryItem): number {
  const aLow = isLowStock(a);
  const bLow = isLowStock(b);
  if (aLow !== bLow) return aLow ? -1 : 1;
  if (aLow && a.quantity !== b.quantity) return (a.quantity ?? 0) - (b.quantity ?? 0);
  return a.productTitle.localeCompare(b.productTitle);
}

function sortValue(item: ShopifyInventoryItem, key: InventorySortKey): string | number | null {
  if (key === 'product') return `${item.productTitle} ${item.variantTitle ?? ''}`.toLowerCase();
  if (key === 'sku') return item.sku?.toLowerCase() || null;
  // Ascending puts tracked variants first.
  if (key === 'tracked') return item.tracked ? 0 : 1;
  return item.quantity;
}

/** Stable sort over the default order, so ties keep low stock first; rows without a value go last. */
export function sortInventory(items: ShopifyInventoryItem[], sort: InventorySort) {
  const ordered = [...items].sort(compareDefault);
  if (!sort) return ordered;
  const sign = sort.dir === 'asc' ? 1 : -1;
  return ordered.sort((a, b) => {
    const x = sortValue(a, sort.key);
    const y = sortValue(b, sort.key);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    if (typeof x === 'string' && typeof y === 'string') return sign * x.localeCompare(y);
    return x < y ? -sign : x > y ? sign : 0;
  });
}
