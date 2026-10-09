import { useCallback, useEffect, useState } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { GET_SHOPIFY_INVENTORY } from '../lib/graphql';
import type { ShopifyInventoryItem, ShopifyInventoryPage } from '../types';
import { IconRefresh } from './Icons';

// Live read from Shopify each time; nothing here is stored.
export function ShopifyInventoryCard({ integrationId, storeName }: { integrationId: string; storeName?: string }) {
  const client = useApolloClient();
  const [items, setItems] = useState<ShopifyInventoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (after: string | null) => {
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
  }, [client, integrationId]);

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    if (integrationId) void load(null);
  }, [integrationId, load]);

  return (
    <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
      <div className="mb-4 flex items-center justify-between border-b border-[#1a2438] pb-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Live Inventory (query shopifyInventory)</h3>
          <p className="text-xs text-[#8b9cba]">
            {storeName ? `Store: ${storeName} · current stock per variant, read live from Shopify` : 'Select a store above to read live inventory'}
          </p>
        </div>
        {integrationId && (
          <button
            onClick={() => void load(null)}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-lg border border-[#23304a] bg-[#111827] px-3 py-1.5 text-xs font-semibold text-[#cfe0ff] hover:bg-[#151d2e] disabled:opacity-40"
          >
            <IconRefresh className="h-3.5 w-3.5" />
            <span>Fetch Live Inventory</span>
          </button>
        )}
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-[#ff5d6c]/30 bg-[#ff5d6c]/10 p-3 text-xs text-[#ff9aa4]">{error}</div>
      )}

      {!integrationId ? (
        <div className="py-12 text-center text-xs text-[#5d6d8a]">Choose a client and store above to read live inventory.</div>
      ) : loading && items.length === 0 ? (
        <div className="py-12 text-center text-xs text-[#8b9cba]">Querying Shopify GraphQL Admin API…</div>
      ) : items.length === 0 && !error ? (
        <div className="py-12 text-center text-xs text-[#8b9cba]">No products found for this store.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#23304a] text-[#8b9cba]">
              <tr>
                <th className="py-2.5 font-medium">Product</th>
                <th className="py-2.5 font-medium">Variant</th>
                <th className="py-2.5 font-medium">SKU</th>
                <th className="py-2.5 text-right font-medium">In Stock</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1a2438]">
              {items.map((item) => (
                <tr key={item.variantId} className="hover:bg-[#151d2e]/50">
                  <td className="py-2.5 font-bold text-white">{item.productTitle}</td>
                  <td className="py-2.5 text-[#8b9cba]">{item.variantTitle}</td>
                  <td className="py-2.5 text-[#8b9cba]">{item.sku ?? '—'}</td>
                  <td className="py-2.5 text-right tabular-nums">
                    {item.quantity === null ? (
                      <span className="text-[#5d6d8a]">{item.tracked ? '—' : 'Not tracked'}</span>
                    ) : (
                      // Zero or negative means sold out or oversold.
                      <span className={item.quantity <= 0 ? 'font-semibold text-[#ff9aa4]' : 'font-semibold text-[#7ff0bd]'}>
                        {item.quantity}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {nextCursor && (
            <div className="pt-4 text-center">
              <button
                onClick={() => void load(nextCursor)}
                disabled={loading}
                className="rounded-lg border border-[#23304a] bg-[#111827] px-4 py-1.5 text-xs font-semibold text-[#cfe0ff] hover:bg-[#151d2e] disabled:opacity-40"
              >
                {loading ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
