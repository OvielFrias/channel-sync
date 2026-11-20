import type { EmailActivityStats, ShopifyProduct } from '@/types';

/** Approved tags. Before someone reviews the email: Claude's suggestions, or the guesses from its content. */
export function currentTags(row: EmailActivityStats, products: ShopifyProduct[]) {
  if (row.reviewed) return { format: row.format, intent: row.intent, productIds: row.productIds, suggested: false, byClaude: false };
  const byClaude = row.suggestedBy === 'claude';
  // Claude picks products; the content guess has only the product pages the email links to.
  const productIds = byClaude ? row.suggestedProductIds
    : products.filter((product) => row.linkHandles.includes(product.handle.toLowerCase())).map((product) => product.id);
  return { format: row.suggestedFormat, intent: row.suggestedIntent, productIds, suggested: true, byClaude };
}

export type EmailSortKey = 'name' | 'sentAt' | 'revenue' | 'orders' | 'revenuePerRecipient' | 'openRate' | 'clickRate';
export interface EmailSort { key: EmailSortKey; dir: 'asc' | 'desc' }

/** 'any' matches every email; 'none' matches emails without that tag. */
export interface EmailFilters {
  search: string;
  status: 'all' | 'needs-review' | 'claude' | 'approved';
  format: string;
  intent: string;
  productId: string;
}

export const NO_FILTERS: EmailFilters = { search: '', status: 'all', format: 'any', intent: 'any', productId: 'any' };

/** value divided by the row's recipients, or null when either was not reported or there were no recipients. */
function perRecipient(row: EmailActivityStats, value: string | null): number | null {
  const recipients = Number(row.recipients);
  return value != null && row.recipients != null && recipients > 0 ? Number(value) / recipients : null;
}

/** Revenue divided by recipients, or null when the provider reported no recipients. */
export const revenuePerRecipient = (row: EmailActivityStats) => perRecipient(row, row.revenue);
/** Unique opens over recipients. Null until the sync has stored opens, or when the provider does not report them. */
export const openRate = (row: EmailActivityStats) => perRecipient(row, row.opens);
/** Unique clicks over recipients. */
export const clickRate = (row: EmailActivityStats) => perRecipient(row, row.clicks);
/** Orders over recipients. */
export const conversionRate = (row: EmailActivityStats) => perRecipient(row, row.orders);

export function shortDate(day: string) {
  return new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function formatPerRecipient(value: number | null, currency: string) {
  if (value == null) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 3 }).format(value);
}

export function formatRate(value: number | null) {
  return value == null ? '—' : `${(value * 100).toFixed(1)}%`;
}

export const PAGE_SIZES = [10, 25, 50, 100];

/** One page of rows. page counts from 1 and is kept inside the pages there are; first and last are 1-based, 0 when empty. */
export function paginate<T>(rows: T[], page: number, size: number) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * size;
  const items = rows.slice(start, start + size);
  return { items, page: current, pages, first: items.length ? start + 1 : 0, last: start + items.length, total: rows.length };
}

function matchesTag(value: string | null, wanted: string) {
  return wanted === 'any' || (wanted === 'none' ? !value : value === wanted);
}

/** Filters on the tags the table shows: approved tags, or the suggestions before someone reviews the email. */
export function filterEmails(rows: EmailActivityStats[], filters: EmailFilters, products: ShopifyProduct[]) {
  const search = filters.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (search && !(row.name ?? '').toLowerCase().includes(search)) return false;
    if (filters.status === 'needs-review' && row.reviewed) return false;
    if (filters.status === 'claude' && (row.reviewed || row.suggestedBy !== 'claude')) return false;
    if (filters.status === 'approved' && !row.reviewed) return false;
    const tags = currentTags(row, products);
    if (!matchesTag(tags.format, filters.format) || !matchesTag(tags.intent, filters.intent)) return false;
    if (filters.productId === 'none') return tags.productIds.length === 0;
    return filters.productId === 'any' || tags.productIds.includes(filters.productId);
  });
}

function sortValue(row: EmailActivityStats, key: EmailSortKey): string | number | null {
  if (key === 'name') return row.name?.toLowerCase() ?? null;
  if (key === 'sentAt') return row.sentAt;
  if (key === 'revenuePerRecipient') return revenuePerRecipient(row);
  if (key === 'openRate') return openRate(row);
  if (key === 'clickRate') return clickRate(row);
  return Number(row[key]);
}

/** Stable sort; emails without a value (no name, send date, recipients or opens) always go last. */
export function sortEmails(rows: EmailActivityStats[], sort: EmailSort) {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key);
    const y = sortValue(b, sort.key);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return x < y ? -sign : x > y ? sign : 0;
  });
}

/** Products tagged or suggested on at least one of the rows, by title, for the product filter. */
export function taggedProducts(rows: EmailActivityStats[], products: ShopifyProduct[]) {
  const ids = new Set(rows.flatMap((row) => currentTags(row, products).productIds));
  return products.filter((product) => ids.has(product.id)).sort((a, b) => a.title.localeCompare(b.title));
}
