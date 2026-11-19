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

export type EmailSortKey = 'name' | 'sentAt' | 'revenue' | 'orders' | 'revenuePerRecipient';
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

/** Revenue divided by recipients, or null when the provider reported no recipients. */
export function revenuePerRecipient(row: EmailActivityStats): number | null {
  const recipients = Number(row.recipients);
  return row.recipients != null && recipients > 0 ? Number(row.revenue) / recipients : null;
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
  return Number(row[key]);
}

/** Stable sort; emails without a value (no name, send date or recipients) always go last. */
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
