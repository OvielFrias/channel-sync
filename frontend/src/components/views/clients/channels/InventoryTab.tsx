import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { GET_SHOPIFY_INVENTORY } from '@/lib/graphql';
import type { StockRunway } from '@/lib/business-health';
import { cn } from '@/lib/utils';
import type { Integration, ShopifyInventoryItem, ShopifyInventoryPage } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { LOW_STOCK_THRESHOLD, formatConnectionLabel } from './channel-utils';
import {
  defaultInventorySort, filterInventory, formatStockDate, hasInventoryFilters, joinInventoryRunway, NO_INVENTORY_FILTERS,
  sortInventory, summarizeStockPlans,
  type InventoryFilters, type InventoryRow, type InventorySort, type InventorySortKey,
} from './inventory-table';
import { AccountSelector, ChannelStatusCard, EmptyPlatformPrompt } from './shared';

function stockClass(quantity: number) {
  if (quantity <= 0) return 'font-semibold text-destructive';
  if (quantity <= LOW_STOCK_THRESHOLD) return 'font-semibold text-warning';
  return 'tabular-nums';
}

function SortHead({ label, sortKey, sort, onSort, align, className }: {
  label: string; sortKey: InventorySortKey; sort: InventorySort; onSort: (sort: InventorySort) => void; align?: 'right'; className?: string;
}) {
  const dir = sort?.key === sortKey ? sort.dir : null;
  // Every column starts ascending: A to Z, tracked first, lowest stock first.
  const Icon = !dir ? ChevronsUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <TableHead className={cn(align === 'right' && 'text-right', className)}
      aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort({ key: sortKey, dir: dir === 'asc' ? 'desc' : 'asc' })}
        className={`inline-flex items-center gap-1 hover:text-foreground ${dir ? 'text-foreground' : ''}`}>
        {label}
        <Icon className="size-3" aria-hidden />
      </button>
    </TableHead>
  );
}

function itemName(item: ShopifyInventoryItem) {
  return item.variantTitle && item.variantTitle !== 'Default Title' ? `${item.productTitle} · ${item.variantTitle}` : item.productTitle;
}

/** Links between this tab and Business settings, both keyed by the Shopify variant GID. */
interface VariantLinks {
  /** Variant opened from Product settings: the table shows only that row until cleared. */
  focusVariant?: string | null;
  openProductSettings?: (variantId: string) => void;
  clearFocus?: () => void;
}

interface StockPlanning {
  today: string;
  runway: readonly StockRunway[];
  runwayAvailable: boolean;
  computedAt?: string | null;
  loading: boolean;
  error?: Error;
  reorderOnly: boolean;
  setReorderOnly: (reorderOnly: boolean) => void;
}

const formatRate = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const formatUnits = new Intl.NumberFormat('en-US');

function InventoryFilterBar({ filters, onChange, shown, total, hasStockPlanning }: {
  filters: InventoryFilters; onChange: (filters: InventoryFilters) => void; shown: number | null; total: number; hasStockPlanning: boolean;
}) {
  const set = (patch: Partial<InventoryFilters>) => onChange({ ...filters, ...patch });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        type="search"
        placeholder="Search product or SKU…"
        aria-label="Search product or SKU"
        value={filters.search}
        onChange={(e) => set({ search: e.target.value })}
        className="h-8 w-48 text-xs sm:w-60"
      />
      <Select aria-label="Filter by stock status" value={filters.stock} className="h-8 w-40 py-1 text-xs"
        onChange={(e) => set({ stock: e.target.value as InventoryFilters['stock'] })}>
        <option value="all">All stock levels</option>
        <option value="out">Out of stock</option>
        <option value="low">Low stock (1–{LOW_STOCK_THRESHOLD})</option>
        <option value="in">In stock</option>
        {hasStockPlanning && <option value="reorder">Needs reorder</option>}
      </Select>
      <Select aria-label="Filter by tracking" value={filters.tracking} className="h-8 w-36 py-1 text-xs"
        onChange={(e) => set({ tracking: e.target.value as InventoryFilters['tracking'] })}>
        <option value="all">Tracked or not</option>
        <option value="tracked">Tracked</option>
        <option value="untracked">Not tracked</option>
      </Select>
      {shown !== null && <span className="text-xs text-muted-foreground">
        {shown === total ? `${total} variants` : `${shown} of ${total} variants`}
      </span>}
      {hasInventoryFilters(filters) && (
        <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => onChange(NO_INVENTORY_FILTERS)}>
          Clear filters
        </Button>
      )}
    </div>
  );
}

/**
 * Store-specific inventory view. Keyed by integration.id so state automatically resets
 * without requiring setState inside an effect.
 */
function InventoryStoreView({
  integration,
  accountSelector,
  otherStores,
  focusVariant,
  openProductSettings,
  clearFocus,
  stockPlanning,
}: VariantLinks & {
  integration: Integration;
  accountSelector?: React.ReactNode;
  otherStores: boolean;
  stockPlanning?: StockPlanning;
}) {
  const connected = integration.connectionStatus === 'connected';

  const [filters, setFilters] = useState(NO_INVENTORY_FILTERS);
  const [selectedSort, setSort] = useState<InventorySort>(null);
  const [extraItems, setExtraItems] = useState<ShopifyInventoryItem[]>([]);
  const [currentCursor, setCurrentCursor] = useState<string | null | undefined>(undefined);
  const [moreLoading, setMoreLoading] = useState(false);

  const { data, loading, error, fetchMore } = useQuery<{
    shopifyInventory: ShopifyInventoryPage;
  }>(GET_SHOPIFY_INVENTORY, {
    variables: { integrationId: integration.id, first: 25 },
    skip: !connected,
  });

  const handleLoadMore = async () => {
    const cursor =
      currentCursor !== undefined
        ? currentCursor
        : (data?.shopifyInventory?.nextCursor ?? null);
    if (!cursor) return;

    setMoreLoading(true);
    try {
      if (fetchMore) {
        const res = await fetchMore({
          variables: {
            integrationId: integration.id,
            first: 25,
            after: cursor,
          },
        });
        if (res.data?.shopifyInventory) {
          setExtraItems((prev) => [...prev, ...res.data.shopifyInventory.items]);
          setCurrentCursor(res.data.shopifyInventory.nextCursor);
        }
      }
    } catch {
      // Error in load more
    } finally {
      setMoreLoading(false);
    }
  };

  const nextCursor =
    currentCursor !== undefined
      ? currentCursor
      : (data?.shopifyInventory?.nextCursor ?? null);

  const baseItems = data?.shopifyInventory?.items ?? [];
  const rawItems = [...baseItems, ...extraItems];
  const forecastStatus = !stockPlanning ? null
    : stockPlanning.loading && !stockPlanning.error ? 'Loading sales forecast…'
    : stockPlanning.error || !stockPlanning.runwayAvailable ? 'Sales forecast unavailable.'
    : null;
  const rows: InventoryRow[] = stockPlanning && !forecastStatus
    ? joinInventoryRunway(rawItems, stockPlanning.runway, stockPlanning.today) : rawItems;
  const defaultSort = defaultInventorySort(rows);
  const sort = selectedSort ?? defaultSort;
  const activeFilters = stockPlanning?.reorderOnly ? { ...filters, stock: 'reorder' as const } : filters;
  const reorderUnavailable = !!forecastStatus && activeFilters.stock === 'reorder' && !focusVariant;
  const summary = stockPlanning && !error && defaultSort && summarizeStockPlans(
    rows.map((row) => row.stockPlan), stockPlanning.today,
  );

  // A variant opened from Product settings replaces the filters; changing a filter shows the full list again.
  const items = focusVariant
    ? rows.filter((item) => item.variantId === focusVariant)
    : sortInventory(filterInventory(rows, activeFilters), sort);
  const changeFilters = (next: InventoryFilters) => {
    const reorderOnly = next.stock === 'reorder';
    setFilters(reorderOnly ? { ...next, stock: 'all' } : next);
    if (stockPlanning && stockPlanning.reorderOnly !== reorderOnly) stockPlanning.setReorderOnly(reorderOnly);
    else if (focusVariant) clearFocus?.();
  };
  const head = { sort, onSort: setSort };
  const columns = 4 + (stockPlanning ? 6 : 0) + (openProductSettings ? 1 : 0);

  const loadMoreButton = (
    <Button variant="outline" size="sm" onClick={handleLoadMore} disabled={loading || moreLoading}>
      {moreLoading ? 'Loading…' : 'Load more'}
    </Button>
  );

  return (
    <div className="space-y-4">
      {/* Top Toolbar: omit the empty bordered row when there is nothing to filter or switch. */}
      {(connected || accountSelector) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
          <div className="flex flex-wrap items-center gap-2">{accountSelector}</div>

          {connected && (
            <InventoryFilterBar filters={activeFilters} onChange={changeFilters} shown={reorderUnavailable ? null : items.length} total={rawItems.length}
              hasStockPlanning={!!stockPlanning} />
          )}
        </div>
      )}

      {connected && stockPlanning && (
        <div className="space-y-1 text-xs text-muted-foreground">
          {forecastStatus ? <p role="status">{forecastStatus}</p>
            : summary ? <p>
              <span className={cn('font-medium text-foreground', summary.needsReorder > 0 && 'text-warning')}>
                {summary.needsReorder} {summary.needsReorder === 1 ? 'variant needs' : 'variants need'} reordering
              </span>
              {' in this store'}
              {nextCursor && ' (loaded variants)'}
              {summary.nextStockOut && ` · next stock-out ${formatStockDate(summary.nextStockOut)}`}
            </p> : rawItems.length > 0 && <p>Stock runway unavailable for these variants.</p>}
          {!forecastStatus && stockPlanning.computedAt && (
            <p>Sales rates as of <time dateTime={stockPlanning.computedAt}>{new Date(stockPlanning.computedAt).toLocaleString()}</time></p>
          )}
        </div>
      )}

      {focusVariant && connected && rawItems.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            {items.length > 0
              ? 'Showing 1 variant from Product settings.'
              : nextCursor
                ? 'That variant is not in the products loaded so far.'
                : `That variant was not found in this store.${otherStores ? ' It may belong to another store.' : ''}`}
          </span>
          {items.length === 0 && nextCursor && loadMoreButton}
          <Button variant="ghost" size="sm" onClick={() => clearFocus?.()}>Show all</Button>
        </div>
      )}

      {/* Main Tab Content */}
      {!connected ? (
        <ChannelStatusCard
          integration={integration}
          description={
            integration.connectionStatus === 'awaiting_install'
              ? 'Stock levels are read live from Shopify and are never stored, so there is nothing to show until the merchant finishes the install. Check the connection in Settings → Connections.'
              : integration.connectionStatus === 'not_registered'
                ? 'Stock levels are read live from Shopify and are never stored, so this store has no inventory to show until it is registered with the agency app. Register it in Settings → Connections.'
                : 'Stock levels are read live from Shopify and are never stored, so there is nothing to show while this channel is turned off. Turn it back on in Settings → Connections.'
          }
        />
      ) : error ? (
        <p className="text-sm text-destructive">{error.message}</p>
      ) : reorderUnavailable ? null : loading && rawItems.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : rawItems.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No products found for this store.
        </p>
      ) : (
        <div className="space-y-3">
          <div className="rounded-md border [&>div]:max-h-[500px]">
            <Table className="[&_td]:px-3 [&_td]:py-2 [&_th]:h-9 [&_th]:px-3">
              <TableHeader className="sticky top-0 bg-background z-10 shadow-xs">
                <TableRow>
                  <SortHead label="Product" sortKey="product" {...head} />
                  <SortHead label="SKU" sortKey="sku" {...head} />
                  <SortHead label="Tracked" sortKey="tracked" className={stockPlanning ? 'hidden xl:table-cell' : undefined} {...head} />
                  <SortHead label="In stock" sortKey="quantity" align="right" {...head} />
                  {stockPlanning && <>
                    <SortHead label="Reorder by" sortKey="reorderBy" {...head} />
                    <SortHead label="Suggested order" sortKey="suggestedOrder" align="right" {...head} />
                    <SortHead label="Days left" sortKey="daysLeft" align="right" {...head} />
                    <SortHead label="Stock-out date" sortKey="stockOutDate" {...head} />
                    <TableHead className="text-right">Sold/day (30d)</TableHead>
                    <TableHead className="text-right">Lead time</TableHead>
                  </>}
                  {openProductSettings && <TableHead><span className="sr-only">Links</span></TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={columns} className="py-6 text-center text-sm text-muted-foreground">
                      {focusVariant ? 'That variant is not loaded.' : 'No matching products found.'}
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((item) => {
                    const plan = item.stockPlan;
                    return (
                      <TableRow key={item.variantId} aria-current={item.variantId === focusVariant || undefined}
                        className={item.variantId === focusVariant ? 'row-flash' : undefined}>
                        <TableCell className={cn('font-medium', stockPlanning && 'min-w-36')}>
                          {item.productTitle}
                          {item.variantTitle && item.variantTitle !== 'Default Title' && (
                            <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                              {item.variantTitle}
                            </span>
                          )}
                          {plan?.belowLeadTime && (
                            <Badge variant="outline" className="mt-1 flex w-fit whitespace-normal text-warning">Runs out before reorder</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{item.sku || '—'}</TableCell>
                        <TableCell className={cn('text-xs text-muted-foreground', stockPlanning && 'hidden xl:table-cell')}>
                          {item.tracked ? 'Tracked' : 'Not tracked'}
                        </TableCell>
                        <TableCell className="text-right">
                          {item.quantity === null ? (
                            <span className="text-muted-foreground">
                              {item.tracked ? '—' : 'Not tracked'}
                            </span>
                          ) : (
                            <span className={stockClass(item.quantity)}>{item.quantity}</span>
                          )}
                        </TableCell>
                        {stockPlanning && <>
                          <TableCell className={cn('whitespace-nowrap', plan?.reorderNow && 'font-semibold text-destructive')}>
                            {plan?.reorderNow ? 'Now' : formatStockDate(plan?.reorderBy)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{plan?.suggestedOrder == null ? '—' : formatUnits.format(plan.suggestedOrder)}</TableCell>
                          <TableCell className="text-right tabular-nums">{plan?.daysLeft == null ? '—' : formatRate.format(plan.daysLeft)}</TableCell>
                          <TableCell className="whitespace-nowrap">{formatStockDate(plan?.stockOutDate)}</TableCell>
                          <TableCell className="text-right tabular-nums">{plan?.velocity30 == null ? '—' : formatRate.format(plan.velocity30)}</TableCell>
                          <TableCell className="whitespace-nowrap text-right tabular-nums">{plan ? `${plan.leadTimeDays} days` : '—'}</TableCell>
                        </>}
                        {openProductSettings && (
                          <TableCell className="text-right">
                            <Button variant="link" size="sm" className="h-auto p-0 text-xs"
                              aria-label={`Cost & lead time for ${itemName(item)}`}
                              onClick={() => openProductSettings(item.variantId)}>
                              Cost & lead time
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>

          {nextCursor && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              {loadMoreButton}
              <span className="text-xs text-muted-foreground">
                More products are not loaded yet. Sorting and filters cover only the {rawItems.length} loaded variants.
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Live Shopify stock per store, with reorder planning on the client detail page.
 */
export function InventoryTab({ integrations, ...props }: VariantLinks & { integrations: Integration[]; stockPlanning?: StockPlanning }) {
  const shopifyIntegrations = integrations.filter((i) => i.platform === 'shopify');

  // Multi-account selection: per-store only, no "All"
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 1. Empty platform prompt
  if (shopifyIntegrations.length === 0) {
    return <EmptyPlatformPrompt platform="shopify" />;
  }

  const selectedIntegration =
    shopifyIntegrations.find((i) => i.id === selectedId) ??
    shopifyIntegrations.find((i) => i.connectionStatus === 'connected') ??
    shopifyIntegrations[0];

  const accountOptions = shopifyIntegrations.map((i) => ({
    id: i.id,
    label: formatConnectionLabel(i),
  }));

  const accountSelector =
    shopifyIntegrations.length > 1 ? (
      <AccountSelector
        options={accountOptions}
        value={selectedIntegration.id}
        onChange={setSelectedId}
      />
    ) : null;

  return (
    <InventoryStoreView
      key={selectedIntegration.id}
      integration={selectedIntegration}
      accountSelector={accountSelector}
      otherStores={shopifyIntegrations.length > 1}
      {...props}
    />
  );
}
