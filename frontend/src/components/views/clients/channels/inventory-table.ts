import type { ShopifyInventoryItem } from '@/types';
import type { StockRunway } from '@/lib/business-health';
import { addDays } from '@/lib/date-range';
import { isLowStock, LOW_STOCK_THRESHOLD } from './channel-utils';

export const COVER_DAYS = 30;
const REORDER_WINDOW_DAYS = 14;
const DAY_MS = 86_400_000;
const MAX_STOCK_OUT_MS = Date.UTC(10_000, 0, 1);
const stockDateLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

type RunwayMetrics = Pick<StockRunway, 'velocity30' | 'daysLeft' | 'stockOutDate' | 'leadTimeDays' | 'belowLeadTime'>;

export interface StockPlan extends RunwayMetrics {
  reorderBy: string | null;
  reorderNow: boolean;
  needsReorder: boolean;
  suggestedOrder: number | null;
}

export type InventoryRow = ShopifyInventoryItem & { stockPlan?: StockPlan };

export function formatStockDate(date: string | null | undefined) {
  return date ? stockDateLabel.format(new Date(date)) : '—';
}

export function reorderDeadline(
  { stockOutDate, leadTimeDays, belowLeadTime }: Pick<RunwayMetrics, 'stockOutDate' | 'leadTimeDays' | 'belowLeadTime'>,
  today: string,
) {
  const reorderBy = stockOutDate === null ? null : addDays(stockOutDate, -leadTimeDays);
  const reorderNow = belowLeadTime || (reorderBy !== null && reorderBy < today);
  return {
    reorderBy,
    reorderNow,
    needsReorder: reorderNow || (reorderBy !== null && reorderBy <= addDays(today, REORDER_WINDOW_DAYS)),
  };
}

export function stockPlan({ velocity30, leadTimeDays }: Pick<RunwayMetrics, 'velocity30' | 'leadTimeDays'>, quantity: number | null, today: string): StockPlan {
  // Recover the 30-day sales total from the daily rate so day boundaries match the backend's calculation.
  const units30 = Number(((velocity30 ?? 0) * 30).toFixed(6));
  const daysLeft = quantity === null || units30 <= 0 ? null : Math.max(quantity, 0) * 30 / units30;
  const stockOutMs = daysLeft === null ? null : Date.parse(today) + Math.floor(daysLeft) * DAY_MS;
  const stockOutDate = stockOutMs === null || stockOutMs >= MAX_STOCK_OUT_MS
    ? null : new Date(stockOutMs).toISOString().slice(0, 10);
  const belowLeadTime = daysLeft !== null && daysLeft < leadTimeDays;

  return {
    stockOutDate, leadTimeDays, belowLeadTime, velocity30, daysLeft,
    ...reorderDeadline({ stockOutDate, leadTimeDays, belowLeadTime }, today),
    suggestedOrder: velocity30 === null || quantity === null
      ? null
      : Math.max(0, Math.ceil(Number((velocity30 * (leadTimeDays + COVER_DAYS)).toFixed(6))) - quantity),
  };
}

export function joinInventoryRunway(items: ShopifyInventoryItem[], runway: readonly StockRunway[], today: string): InventoryRow[] {
  const byVariant = new Map(runway.map((row) => [row.variantId, row]));
  return items.map((item) => {
    const row = byVariant.get(item.variantId);
    return row ? { ...item, stockPlan: stockPlan(row, item.tracked ? item.quantity : null, today) } : item;
  });
}

export function summarizeStockPlans(plans: readonly (StockPlan | undefined)[], today: string) {
  let needsReorder = 0;
  let nextStockOut: string | null = null;
  for (const plan of plans) {
    if (plan?.needsReorder) needsReorder++;
    const date = plan?.stockOutDate;
    if (date && date >= today && (nextStockOut === null || date < nextStockOut)) nextStockOut = date;
  }
  return { needsReorder, nextStockOut };
}

export type StockStatus = 'out' | 'low' | 'in';

/** Stock status of a tracked variant, or null when Shopify does not track its quantity. */
export function stockStatus(item: Pick<ShopifyInventoryItem, 'tracked' | 'quantity'>): StockStatus | null {
  if (!item.tracked || item.quantity === null) return null;
  if (item.quantity <= 0) return 'out';
  return item.quantity <= LOW_STOCK_THRESHOLD ? 'low' : 'in';
}

export interface InventoryFilters {
  search: string;
  stock: 'all' | 'reorder' | StockStatus;
  tracking: 'all' | 'tracked' | 'untracked';
}

export const NO_INVENTORY_FILTERS: InventoryFilters = { search: '', stock: 'all', tracking: 'all' };

export function hasInventoryFilters(filters: InventoryFilters) {
  return filters.search.trim() !== '' || filters.stock !== 'all' || filters.tracking !== 'all';
}

/** Search covers product, variant and SKU. */
export function filterInventory<T extends InventoryRow>(items: T[], filters: InventoryFilters) {
  const search = filters.search.trim().toLowerCase();
  return items.filter((item) => {
    if (search && ![item.productTitle, item.variantTitle, item.sku].some((text) => text?.toLowerCase().includes(search))) return false;
    if (filters.stock === 'reorder') {
      if (!item.stockPlan?.needsReorder) return false;
    } else if (filters.stock !== 'all' && stockStatus(item) !== filters.stock) return false;
    if (filters.tracking === 'tracked') return item.tracked;
    if (filters.tracking === 'untracked') return !item.tracked;
    return true;
  });
}

export type InventorySortKey = 'product' | 'sku' | 'tracked' | 'quantity' | 'daysLeft' | 'stockOutDate' | 'reorderBy' | 'suggestedOrder';
export type InventorySort = { key: InventorySortKey; dir: 'asc' | 'desc' } | null;

const REORDER_SORT = { key: 'reorderBy', dir: 'asc' } as const;

export function defaultInventorySort(items: readonly InventoryRow[]): InventorySort {
  return items.some((item) => item.stockPlan) ? REORDER_SORT : null;
}

function compareDefault(a: ShopifyInventoryItem, b: ShopifyInventoryItem): number {
  const aLow = isLowStock(a);
  const bLow = isLowStock(b);
  if (aLow !== bLow) return aLow ? -1 : 1;
  if (aLow && a.quantity !== b.quantity) return (a.quantity ?? 0) - (b.quantity ?? 0);
  return a.productTitle.localeCompare(b.productTitle);
}

function sortValue(item: InventoryRow, key: InventorySortKey): string | number | null {
  if (key === 'product') return `${item.productTitle} ${item.variantTitle ?? ''}`.toLowerCase();
  if (key === 'sku') return item.sku?.toLowerCase() || null;
  // Ascending puts tracked variants first.
  if (key === 'tracked') return item.tracked ? 0 : 1;
  if (key === 'quantity') return item.quantity;
  return item.stockPlan?.[key] ?? null;
}

/** Stable sort over the default order, so ties keep low stock first; rows without a value go last. */
export function sortInventory<T extends InventoryRow>(items: T[], sort: InventorySort = null) {
  const ordered = [...items].sort(compareDefault);
  const activeSort = sort ?? defaultInventorySort(items);
  if (!activeSort) return ordered;
  const { key, dir } = activeSort;
  const sign = dir === 'asc' ? 1 : -1;
  return ordered.sort((a, b) => {
    const x = sortValue(a, key);
    const y = sortValue(b, key);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    if (typeof x === 'string' && typeof y === 'string') return sign * x.localeCompare(y);
    return x < y ? -sign : x > y ? sign : 0;
  });
}
