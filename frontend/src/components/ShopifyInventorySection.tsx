import { useCallback, useEffect, useState } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { GET_SHOPIFY_INVENTORY } from '../lib/graphql';
import type { ShopifyInventoryItem, ShopifyInventoryPage } from '../types';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

// Stock at or below this level is flagged as a warning in the table.
const LOW_STOCK = 5;

function stockClass(quantity: number) {
  if (quantity <= 0) return 'font-semibold text-destructive';
  if (quantity <= LOW_STOCK) return 'font-semibold text-warning';
  return 'tabular-nums';
}

// Live read from Shopify each time; nothing here is stored.
export function ShopifyInventorySection({
  integrationId,
  storeName,
}: {
  integrationId: string;
  storeName?: string;
}) {
  const client = useApolloClient();
  const [items, setItems] = useState<ShopifyInventoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (after: string | null) => {
      if (after === null) {
        setItems([]);
        setNextCursor(null);
      }
      setLoading(true);
      setError(null);
      try {
        const { data } = await client.query<{ shopifyInventory: ShopifyInventoryPage }>({
          query: GET_SHOPIFY_INVENTORY,
          variables: { integrationId, first: 25, after },
          fetchPolicy: 'network-only',
        });
        const page = data?.shopifyInventory;
        if (!page) throw new Error('No inventory returned');
        setItems((current) => (after ? [...current, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [client, integrationId],
  );

  // Defer to a microtask so the effect does not set state synchronously on prop change.
  useEffect(() => {
    if (integrationId) queueMicrotask(() => void load(null));
  }, [integrationId, load]);

  return (
    <Section
      title="Inventory"
      fill
      description={
        storeName
          ? `${storeName} · current stock per variant, read live from Shopify`
          : 'Select a store to read live inventory'
      }
    >
      {error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : !integrationId ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Select a store to read live inventory.</p>
      ) : loading && items.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : items.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No products found for this store.</p>
      ) : (
        <>
          <Table className="[&_td]:px-2 [&_td]:py-2 [&_th]:h-8 [&_th]:px-2">
            <TableHeader className="sticky top-0 bg-background">
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">In stock</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.variantId}>
                  <TableCell className="font-medium">
                    {item.productTitle}
                    {(item.variantTitle || item.sku) && (
                      <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                        {[item.variantTitle, item.sku].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {item.quantity === null ? (
                      <span className="text-muted-foreground">{item.tracked ? '—' : 'Not tracked'}</span>
                    ) : (
                      // Zero or negative means sold out or oversold.
                      <span className={stockClass(item.quantity)}>{item.quantity}</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {nextCursor && (
            <div className="pt-3 text-center">
              <Button variant="outline" size="sm" onClick={() => void load(nextCursor)} disabled={loading}>
                {loading ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
