import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_CLIENTS, GET_INTEGRATIONS, GET_SHOPIFY_ORDERS, SYNC_SHOPIFY_ORDERS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client, Integration, ShopifyOrder, ShopifyOrderSync } from '../../types';
import { IconShopify, IconRefresh, IconSparkles } from '../Icons';
import { ShopifyInventoryCard } from '../ShopifyInventoryCard';

function formatMoney(amount: string, currency: string) {
  const num = Number(amount);
  if (isNaN(num)) return amount;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(num);
}

export function ShopifyView() {
  const { isAdmin } = useAuth();
  const [clientId, setClientId] = useState('');
  const [integrationId, setIntegrationId] = useState('');
  const [syncDays, setSyncDays] = useState(30);
  const [syncStatus, setSyncStatus] = useState<string | null>(null);

  // Queries
  const { data: clientsData } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = clientsData?.clients ?? [];

  const { data: intData } = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId },
    skip: !clientId,
  });

  const stores = intData?.integrations.filter((i) => i.platform === 'shopify') ?? [];

  const {
    data: ordersData,
    loading: ordersLoading,
    error: ordersError,
    refetch: refetchOrders,
  } = useQuery<{ shopifyOrders: ShopifyOrder[] }>(GET_SHOPIFY_ORDERS, {
    variables: { integrationId, first: 25 },
    skip: !integrationId,
  });

  const [syncOrders, { loading: syncing }] = useMutation<{ syncShopifyOrders: ShopifyOrderSync }>(
    SYNC_SHOPIFY_ORDERS,
  );

  const orders = ordersData?.shopifyOrders ?? [];

  const handleSync = async () => {
    if (!integrationId) return;
    try {
      setSyncStatus(`Syncing last ${syncDays} days of orders from Shopify...`);
      const res = await syncOrders({ variables: { integrationId, days: syncDays } });
      const data = res.data?.syncShopifyOrders;
      setSyncStatus(
        `✓ Sync completed: ${data?.ordersSynced ?? 0} orders processed, ${data?.metricsImported ?? 0} metric observations imported into SQLite!`
      );
      refetchOrders();
      setTimeout(() => setSyncStatus(null), 6000);
    } catch (err: any) {
      setSyncStatus(`Sync failed: ${err.message}`);
    }
  };

  const selectedStore = stores.find((s) => s.id === integrationId);

  return (
    <div className="space-y-6">
      {/* Banner */}
      <div className="rounded-xl border border-[#2fd48a]/30 bg-gradient-to-br from-[#0c1a17] to-[#0e1421] p-5 shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#2fd48a]/20 text-[#2fd48a]">
              <IconShopify className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Shopify Connector Hub</h2>
              <p className="text-xs text-[#8b9cba]">
                OAuth 2.0 per-store custom distribution · Live orders query &amp; metric synchronization
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {integrationId && (
              <button
                onClick={() => refetchOrders()}
                className="flex items-center gap-1.5 rounded-lg border border-[#23304a] bg-[#111827] px-3 py-1.5 text-xs font-semibold text-[#cfe0ff] hover:bg-[#151d2e]"
              >
                <IconRefresh className="h-3.5 w-3.5" />
                <span>Fetch Live Orders</span>
              </button>
            )}
          </div>
        </div>

        {syncStatus && (
          <div className="mt-4 rounded-lg border border-[#2fd48a]/40 bg-[#2fd48a]/10 p-3 text-xs text-[#7ff0bd]">
            {syncStatus}
          </div>
        )}
      </div>

      {/* Selectors & Sync Trigger Card */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Client Selector */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">1. Choose Client</label>
            <select
              value={clientId}
              onChange={(e) => {
                setClientId(e.target.value);
                setIntegrationId('');
              }}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            >
              <option value="">Select a client...</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {/* Store Selector */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">2. Connected Store</label>
            <select
              value={integrationId}
              disabled={!clientId || stores.length === 0}
              onChange={(e) => setIntegrationId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none disabled:opacity-40"
            >
              <option value="">
                {clientId && stores.length === 0 ? 'No Shopify stores found' : 'Select store integration...'}
              </option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.sourceAccountId} ({s.enabled ? 'Active' : 'Disabled'})
                </option>
              ))}
            </select>
          </div>

          {/* Sync Days Slider */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">
              3. Sync Range ({syncDays} Days)
            </label>
            <input
              type="range"
              min="7"
              max="60"
              step="7"
              value={syncDays}
              onChange={(e) => setSyncDays(Number(e.target.value))}
              className="mt-2 w-full accent-[#2fd48a]"
            />
            <span className="text-[10px] text-[#5d6d8a]">read_orders scope max 60 days</span>
          </div>

          {/* Sync Action Button */}
          <div className="flex items-end">
            <button
              onClick={handleSync}
              disabled={!integrationId || !isAdmin || syncing}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#2fd48a] to-[#20b26f] py-2.5 text-xs font-bold text-[#080b12] shadow-md transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
              title={isAdmin ? 'Sync orders into normalized Metric table' : 'Admin role required to trigger sync'}
            >
              <IconSparkles className="h-4 w-4" />
              <span>{syncing ? 'Syncing...' : 'Sync Orders to DB'}</span>
            </button>
          </div>
        </div>

        {ordersError && (
          <div className="mt-4 rounded-lg border border-[#ff5d6c]/30 bg-[#ff5d6c]/10 p-3 text-xs text-[#ff9aa4]">
            {ordersError.message}
          </div>
        )}
      </div>

      {/* Live Orders Table */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <div className="mb-4 flex items-center justify-between border-b border-[#1a2438] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Live Orders Query (query shopifyOrders)</h3>
            <p className="text-xs text-[#8b9cba]">
              {selectedStore ? `Store: ${selectedStore.sourceAccountId}` : 'Select a store above to query live orders'}
            </p>
          </div>
          {orders.length > 0 && (
            <span className="rounded bg-[#2fd48a]/15 px-2.5 py-0.5 text-xs font-semibold text-[#7ff0bd]">
              {orders.length} orders retrieved
            </span>
          )}
        </div>

        {!integrationId ? (
          <div className="py-12 text-center text-xs text-[#5d6d8a]">
            Choose a client and store above to query live orders from Shopify.
          </div>
        ) : ordersLoading ? (
          <div className="py-12 text-center text-xs text-[#8b9cba]">
            Querying Shopify GraphQL Admin API…
          </div>
        ) : orders.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#8b9cba]">
            No orders found in the last 60 days for this store.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#23304a] text-[#8b9cba]">
                <tr>
                  <th className="py-2.5 font-medium">Order</th>
                  <th className="py-2.5 font-medium">Created At</th>
                  <th className="py-2.5 font-medium">Financial Status</th>
                  <th className="py-2.5 text-right font-medium">Discounts</th>
                  <th className="py-2.5 text-right font-medium">Total Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2438]">
                {orders.map((ord) => (
                  <tr key={ord.id} className="hover:bg-[#151d2e]/50">
                    <td className="py-2.5 font-bold text-white">{ord.name}</td>
                    <td className="py-2.5 text-[#8b9cba]">
                      {new Date(ord.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                          ord.financialStatus === 'PAID'
                            ? 'bg-[#2fd48a]/15 text-[#7ff0bd]'
                            : 'bg-[#ffb547]/15 text-[#ffd08a]'
                        }`}
                      >
                        {ord.financialStatus ?? 'UNPAID'}
                      </span>
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-[#8b9cba]">
                      {formatMoney(ord.totalDiscounts, ord.currency)}
                    </td>
                    <td className="py-2.5 text-right font-semibold tabular-nums text-[#7ff0bd]">
                      {formatMoney(ord.totalPrice, ord.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ShopifyInventoryCard integrationId={integrationId} storeName={selectedStore?.sourceAccountId} />

      {/* OAuth Connection Reference Card */}
      <div className="rounded-xl border border-[#23304a] bg-[#101725] p-5">
        <h4 className="text-xs font-bold uppercase tracking-wider text-[#cfe0ff]">
          Shopify Custom App OAuth Installation Flow
        </h4>
        <div className="mt-2 grid grid-cols-1 gap-4 text-xs text-[#8b9cba] md:grid-cols-3">
          <div className="rounded-lg bg-[#0c1120] p-3">
            <strong className="text-white">1. Custom Distribution</strong>
            <p className="mt-1 text-[11px] leading-relaxed">
              Create an app in the Shopify Dev Dashboard with custom distribution for the merchant&apos;s myshopify domain.
            </p>
          </div>
          <div className="rounded-lg bg-[#0c1120] p-3">
            <strong className="text-white">2. Register Credentials</strong>
            <p className="mt-1 text-[11px] leading-relaxed">
              Register the app client ID and secret via <code className="text-[#cfe0ff]">npm run shopify:register</code>.
            </p>
          </div>
          <div className="rounded-lg bg-[#0c1120] p-3">
            <strong className="text-white">3. Merchant Authorization</strong>
            <p className="mt-1 text-[11px] leading-relaxed">
              Merchant authorizes via <code className="text-[#cfe0ff]">/shopify/install</code>. Offline access token is stored AES-256-GCM encrypted.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
