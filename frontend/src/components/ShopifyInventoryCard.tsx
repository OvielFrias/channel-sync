import { useCallback, useEffect, useState } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { RefreshCw } from 'lucide-react';
import { GET_SHOPIFY_INVENTORY } from '../lib/graphql';
import type { ShopifyInventoryItem, ShopifyInventoryPage } from '../types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
export function ShopifyInventoryCard({ integrationId, storeName }: { integrationId: string; storeName?: string }) {
  const client = useApolloClient();
  const [items, setItems] = useState<ShopifyInventoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (after: string | null) => {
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

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    if (integrationId) void load(null);
  }, [integrationId, load]);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle>Inventory</CardTitle>
            <CardDescription>
              {storeName
                ? `${storeName} · current stock per variant, read live from Shopify`
                : 'Select a store above to read live inventory'}
            </CardDescription>
          </div>
          {integrationId && (
            <Button variant="outline" size="sm" onClick={() => void load(null)} disabled={loading}>
              <RefreshCw className="size-4" />
              Refresh
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {error && (
          <p className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        )}

        {!integrationId ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Choose a client and store above to read live inventory.
          </p>
        ) : loading && items.length === 0 ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : items.length === 0 && !error ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No products found for this store.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="hidden sm:table-cell">Variant</TableHead>
                  <TableHead className="hidden md:table-cell">SKU</TableHead>
                  <TableHead className="text-right">In stock</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.variantId}>
                    <TableCell className="font-medium">{item.productTitle}</TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {item.variantTitle}
                    </TableCell>
                    <TableCell className="hidden font-mono text-muted-foreground md:table-cell">
                      {item.sku ?? '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      {item.quantity === null ? (
                        <span className="text-muted-foreground">
                          {item.tracked ? '—' : 'Not tracked'}
                        </span>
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
              <div className="pt-4 text-center">
                <Button variant="outline" size="sm" onClick={() => void load(nextCursor)} disabled={loading}>
                  {loading ? 'Loading…' : 'Load more'}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
