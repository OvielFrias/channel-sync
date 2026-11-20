import { createHash } from 'node:crypto';
import { GraphQLError } from 'graphql';
import { badInput } from '../access.js';
import { stockRunway } from './business-health.js';
import { readScheduledBusinessHealthSnapshot } from './client-business-health.js';
import { addDays, storeDate } from './shopify-daily.js';
import { scanStoreVariants, type ShopifyInventoryItem } from './shopify-inventory.js';

type SortKey = 'default' | 'product' | 'sku' | 'tracked' | 'quantity' | 'daysLeft' | 'stockOutDate' | 'reorderBy' | 'suggestedOrder';

export interface InventoryViewOptions {
  search?: string | null;
  stock?: 'ALL' | 'OUT' | 'LOW' | 'IN' | 'REORDER' | null;
  tracking?: 'ALL' | 'TRACKED' | 'UNTRACKED' | null;
  sort?: { key: SortKey; dir: 'asc' | 'desc' } | null;
  variantId?: string | null;
}

export function inventoryCursor(after: string | null | undefined) {
  if (after == null) return null;
  const match = /^offset:([1-9][0-9]*):([A-Za-z0-9_-]{43})$/.exec(after);
  const offset = Number(match?.[1]);
  if (!match || !Number.isSafeInteger(offset)) return badInput('Invalid inventory cursor');
  return { offset, fingerprint: match[2] };
}

const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 64;
type CacheEntry = {
  connection: string;
  expiresAt: number;
  read: ReturnType<typeof scanStoreVariants>;
};
const inventoryCache = new Map<string, CacheEntry>();

function readInventory(integrationId: string, connection: string) {
  const cached = inventoryCache.get(integrationId);
  if (cached?.connection === connection && cached.expiresAt > Date.now()) return cached.read;

  const read = scanStoreVariants(integrationId);
  const entry = { connection, expiresAt: Infinity, read };
  inventoryCache.delete(integrationId);
  inventoryCache.set(integrationId, entry);
  if (inventoryCache.size > CACHE_LIMIT) inventoryCache.delete(inventoryCache.keys().next().value!);

  const expire = () => {
    if (inventoryCache.get(integrationId) === entry) inventoryCache.delete(integrationId);
  };
  void read.then(() => {
    entry.expiresAt = Date.now() + CACHE_TTL_MS;
    setTimeout(expire, CACHE_TTL_MS).unref();
  }, expire);
  return read;
}

type RunwayInput = { velocity30: number | null; leadTimeDays: number; units30?: number | null };

export function inventoryStockPlan({ velocity30, leadTimeDays, units30 }: RunwayInput, quantity: number | null, today: string) {
  // Older snapshots carry the daily rate only. Recover the sales total before flooring days.
  const { daysLeft, stockOutDate, belowLeadTime } = stockRunway(
    today, quantity, velocity30 === null ? 0 : units30 ?? Number((velocity30 * 30).toFixed(6)), 0, leadTimeDays, null,
  );
  const reorderBy = stockOutDate === null ? null : addDays(stockOutDate, -leadTimeDays);
  const reorderNow = belowLeadTime || (reorderBy !== null && reorderBy < today);
  return {
    velocity30, leadTimeDays, daysLeft, stockOutDate, belowLeadTime, reorderBy, reorderNow,
    needsReorder: reorderNow || (reorderBy !== null && reorderBy <= addDays(today, 14)),
    suggestedOrder: velocity30 === null || quantity === null
      ? null
      : Math.max(0, Math.ceil(Number((velocity30 * (leadTimeDays + 30)).toFixed(6))) - quantity),
  };
}

type InventoryRow = ShopifyInventoryItem & { stockPlan: ReturnType<typeof inventoryStockPlan> | null };

function stockStatus({ tracked, quantity }: ShopifyInventoryItem) {
  if (!tracked || quantity === null) return null;
  return quantity <= 0 ? 'OUT' : quantity <= 5 ? 'LOW' : 'IN';
}

function sortValue(item: InventoryRow, key: Exclude<SortKey, 'default'>) {
  if (key === 'product') return `${item.productTitle} ${item.variantTitle}`.toLowerCase();
  if (key === 'sku') return item.sku?.toLowerCase() || null;
  if (key === 'tracked') return item.tracked ? 0 : 1;
  if (key === 'quantity') return item.quantity;
  return item.stockPlan?.[key] ?? null;
}

function compareDefault(a: InventoryRow, b: InventoryRow) {
  const aLow = a.tracked && a.quantity !== null && a.quantity <= 5;
  const bLow = b.tracked && b.quantity !== null && b.quantity <= 5;
  if (aLow !== bLow) return aLow ? -1 : 1;
  if (aLow && a.quantity !== b.quantity) return (a.quantity ?? 0) - (b.quantity ?? 0);
  return a.productTitle.localeCompare(b.productTitle);
}

function pageInventory(
  { items, truncated }: { items: ShopifyInventoryItem[]; truncated: boolean },
  runway: ReadonlyMap<string, RunwayInput>,
  today: string,
  { search, stock, tracking, sort, variantId }: InventoryViewOptions,
  first: number,
  cursor: ReturnType<typeof inventoryCursor>,
) {
  let needsReorderCount: number | null = null;
  let nextStockOut: string | null = null;
  const rows = items.map((item): InventoryRow => {
    const rate = runway.get(item.variantId);
    const stockPlan = rate ? inventoryStockPlan(rate, item.tracked ? item.quantity : null, today) : null;
    if (stockPlan) {
      needsReorderCount = (needsReorderCount ?? 0) + Number(stockPlan.needsReorder);
      const date = stockPlan.stockOutDate;
      if (date && date >= today && (nextStockOut === null || date < nextStockOut)) nextStockOut = date;
    }
    return { ...item, stockPlan };
  });

  const needle = search?.trim().toLowerCase();
  const matches = rows.filter(item => {
    if (variantId) return item.variantId === variantId;
    if (needle && ![item.productTitle, item.variantTitle, item.sku].some(value => value?.toLowerCase().includes(needle))) return false;
    if (stock === 'REORDER' && !item.stockPlan?.needsReorder) return false;
    if (stock && stock !== 'ALL' && stock !== 'REORDER' && stockStatus(item) !== stock) return false;
    if (tracking === 'TRACKED') return item.tracked;
    if (tracking === 'UNTRACKED') return !item.tracked;
    return true;
  });

  matches.sort(compareDefault);
  const key = sort?.key ?? (needsReorderCount === null ? 'default' : 'reorderBy');
  const sign = sort?.dir === 'desc' ? -1 : 1;
  if (key !== 'default') {
    matches.sort((a, b) => {
      const x = sortValue(a, key);
      const y = sortValue(b, key);
      if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
      if (typeof x === 'string' && typeof y === 'string') return sign * x.localeCompare(y);
      return x < y ? -sign : x > y ? sign : 0;
    });
  }

  const offset = cursor?.offset ?? 0;
  const end = offset + first;
  // A fresh scan or forecast can change ordering between requests. Only continue
  // an offset when it refers to the same ordered set of variants.
  const fingerprint = cursor || end < matches.length
    ? createHash('sha256').update(JSON.stringify(matches.map(item => item.variantId))).digest('base64url')
    : null;
  if (cursor && cursor.fingerprint !== fingerprint) {
    throw new GraphQLError('Inventory changed while paging', { extensions: { code: 'INVENTORY_CURSOR_EXPIRED' } });
  }

  return {
    items: matches.slice(offset, end), nextCursor: end < matches.length ? `offset:${end}:${fingerprint}` : null,
    totalCount: rows.length, filteredCount: matches.length, needsReorderCount, nextStockOut, truncated,
  };
}

export async function readInventoryView(
  integrationId: string, connection: string, client: { id: string; reportingTimezone: string },
  options: InventoryViewOptions, first: number, cursor: ReturnType<typeof inventoryCursor>,
) {
  const now = new Date();
  const [inventory, snapshot] = await Promise.all([
    readInventory(integrationId, connection),
    readScheduledBusinessHealthSnapshot(client, now),
  ]);
  const runwayAvailable = snapshot?.health.runwayAvailable ?? false;
  const runway = new Map(runwayAvailable ? snapshot?.health.stockRunway.map(row => [row.variantId, row]) : []);
  const page = pageInventory(inventory, runway, storeDate(now.getTime(), client.reportingTimezone), options, first, cursor);
  return { ...page, runwayAvailable, computedAt: snapshot?.computedAt.toISOString() ?? null };
}
