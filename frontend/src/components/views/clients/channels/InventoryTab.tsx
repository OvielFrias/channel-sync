import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_SHOPIFY_INVENTORY } from '@/lib/graphql';
import type { Integration, ShopifyInventoryItem, ShopifyInventoryPage } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  isLowStock,
  LOW_STOCK_THRESHOLD,
  shortAccountLabel,
} from './channel-utils';
import { AccountSelector, ChannelStatusCard, EmptyPlatformPrompt } from './shared';

function stockClass(quantity: number) {
  if (quantity <= 0) return 'font-semibold text-destructive';
  if (quantity <= LOW_STOCK_THRESHOLD) return 'font-semibold text-warning';
  return 'tabular-nums';
}

function compareInventoryItems(a: ShopifyInventoryItem, b: ShopifyInventoryItem): number {
  const aLow = isLowStock(a);
  const bLow = isLowStock(b);
  if (aLow && !bLow) return -1;
  if (!aLow && bLow) return 1;
  if (aLow && bLow) {
    const qA = a.quantity ?? 0;
    const qB = b.quantity ?? 0;
    if (qA !== qB) return qA - qB;
  }
  return a.productTitle.localeCompare(b.productTitle);
}

/**
 * Store-specific inventory view. Keyed by integration.id so state automatically resets
 * without requiring setState inside an effect.
 */
function InventoryStoreView({
  integration,
  accountSelector,
}: {
  integration: Integration;
  accountSelector?: React.ReactNode;
}) {
  const connected = integration.connectionStatus === 'connected';

  const [search, setSearch] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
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

  let items = [...rawItems].sort(compareInventoryItems);

  if (lowStockOnly) {
    items = items.filter(isLowStock);
  }

  if (search.trim()) {
    const q = search.trim().toLowerCase();
    items = items.filter(
      (item) =>
        item.productTitle.toLowerCase().includes(q) ||
        (item.variantTitle && item.variantTitle.toLowerCase().includes(q)) ||
        (item.sku && item.sku.toLowerCase().includes(q)),
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Toolbar: omit the empty bordered row when there is nothing to filter or switch. */}
      {(connected || accountSelector) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
          <div className="flex flex-wrap items-center gap-2">{accountSelector}</div>

          {connected && (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="search"
                placeholder="Search product or SKU…"
                aria-label="Search product or SKU"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-8 w-48 text-xs sm:w-60"
              />
              <Button
                size="sm"
                variant={lowStockOnly ? 'default' : 'outline'}
                onClick={() => setLowStockOnly(!lowStockOnly)}
                className="h-8 text-xs shrink-0"
              >
                Low stock
              </Button>
            </div>
          )}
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
      ) : loading && rawItems.length === 0 ? (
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
          <div className="overflow-y-auto max-h-[500px] rounded-md border">
            <Table className="[&_td]:px-3 [&_td]:py-2 [&_th]:h-9 [&_th]:px-3">
              <TableHeader className="sticky top-0 bg-background z-10 shadow-xs">
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>Tracked</TableHead>
                  <TableHead className="text-right">In stock</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={3} className="py-6 text-center text-sm text-muted-foreground">
                      No matching products found.
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((item) => (
                    <TableRow key={item.variantId}>
                      <TableCell className="font-medium">
                        {item.productTitle}
                        {(item.variantTitle || item.sku) && (
                          <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                            {[item.variantTitle, item.sku].filter(Boolean).join(' · ')}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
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
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {nextCursor && (
            <div className="pt-2 text-center">
              <Button
                variant="outline"
                size="sm"
                onClick={handleLoadMore}
                disabled={loading || moreLoading}
              >
                {moreLoading ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * InventoryTab: Live Shopify stock per store.
 * Supports low-stock-first ordering, low-stock filter toggle,
 * search by product or SKU, and cursor pagination.
 */
export function InventoryTab({ integrations }: { integrations: Integration[] }) {
  const shopifyIntegrations = integrations.filter((i) => i.platform === 'shopify');

  // Multi-account selection: per-store only, no "All"
  const [selectedId, setSelectedId] = useState<string>(
    shopifyIntegrations[0]?.id ?? '',
  );

  // 1. Empty platform prompt
  if (shopifyIntegrations.length === 0) {
    return <EmptyPlatformPrompt platform="shopify" />;
  }

  const selectedIntegration =
    shopifyIntegrations.find((i) => i.id === selectedId) || shopifyIntegrations[0];

  const accountOptions = shopifyIntegrations.map((i) => ({
    id: i.id,
    label: shortAccountLabel(i),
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
    />
  );
}
