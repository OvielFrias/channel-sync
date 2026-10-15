import { useState, type CSSProperties } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { ChevronDown, RefreshCw, Sparkles } from 'lucide-react';
import { GET_CLIENTS, GET_INTEGRATIONS, GET_SHOPIFY_ORDERS, SYNC_SHOPIFY_ORDERS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client, Integration, ShopifyOrder, ShopifyOrderSync } from '../../types';
import { cn, formatCurrency } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ShopifyInventoryCard } from '../ShopifyInventoryCard';

function formatMoney(amount: string, currency: string) {
  const num = Number(amount);
  if (isNaN(num)) return amount;
  if (currency === 'USD') return formatCurrency(num, 2);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(num);
}

export function ShopifyView() {
  const { isAdmin } = useAuth();
  const [clientId, setClientId] = useState('');
  const [integrationId, setIntegrationId] = useState('');
  const [syncDays, setSyncDays] = useState(30);
  const [syncStatus, setSyncStatus] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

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
  const selectedStore = stores.find((s) => s.id === integrationId);

  const handleSync = async () => {
    if (!integrationId) return;
    try {
      setSyncStatus(null);
      const res = await syncOrders({ variables: { integrationId, days: syncDays } });
      const data = res.data?.syncShopifyOrders;
      setSyncStatus({
        tone: 'success',
        text: `${data?.ordersSynced ?? 0} orders processed, ${data?.metricsImported ?? 0} metric observations imported.`,
      });
      refetchOrders();
      setTimeout(() => setSyncStatus(null), 6000);
    } catch (err: any) {
      setSyncStatus({ tone: 'error', text: `Sync failed: ${err.message}` });
    }
  };

  return (
    <div className="space-y-6">
      {/* Store selector */}
      <Card>
        <CardHeader>
          <CardTitle>Store</CardTitle>
          <CardDescription>Pick the client and the connected Shopify store to work with.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="shopify-client">Client</Label>
              <Select
                id="shopify-client"
                value={clientId}
                onChange={(e) => {
                  setClientId(e.target.value);
                  setIntegrationId('');
                }}
              >
                <option value="">Select a client…</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="shopify-store">Connected store</Label>
              <Select
                id="shopify-store"
                value={integrationId}
                disabled={!clientId || stores.length === 0}
                onChange={(e) => setIntegrationId(e.target.value)}
              >
                <option value="">
                  {clientId && stores.length === 0
                    ? 'No Shopify stores found'
                    : 'Select store integration…'}
                </option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.sourceAccountId} ({s.enabled ? 'Active' : 'Disabled'})
                  </option>
                ))}
              </Select>
              <p className="text-xs text-muted-foreground">
                Stores are connected per client on the Clients page.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Sync orders */}
      <Card>
        <CardHeader>
          <CardTitle>Sync orders</CardTitle>
          <CardDescription>
            Pull recent orders into normalized metrics so rules and trends can use them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="shopify-days">Days to sync ({syncDays})</Label>
              <input
                id="shopify-days"
                type="range"
                min="7"
                max="60"
                step="7"
                value={syncDays}
                onChange={(e) => setSyncDays(Number(e.target.value))}
                className="threshold-range"
                style={{ '--range-pct': `${((syncDays - 7) / 53) * 100}%` } as CSSProperties}
              />
              <p className="text-xs text-muted-foreground">Up to 60 days (Shopify read_orders limit).</p>
            </div>
            <Button
              onClick={handleSync}
              disabled={!integrationId || !isAdmin || syncing}
              title={isAdmin ? undefined : 'Admin role required to trigger sync'}
              className="sm:w-auto"
            >
              <Sparkles className="size-4" />
              {syncing ? 'Syncing…' : 'Sync orders'}
            </Button>
          </div>

          {syncStatus && (
            <p
              className={cn(
                'rounded-lg border p-3 text-sm',
                syncStatus.tone === 'success'
                  ? 'border-success/40 bg-success/10 text-success'
                  : 'border-destructive/40 bg-destructive/10 text-destructive',
              )}
            >
              {syncStatus.text}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Recent orders */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <CardTitle>Recent orders</CardTitle>
                {orders.length > 0 && <Badge variant="secondary">{orders.length}</Badge>}
              </div>
              <CardDescription>
                {selectedStore ? selectedStore.sourceAccountId : 'Select a store above to load orders'}
              </CardDescription>
              <p className="font-mono text-xs text-muted-foreground">query shopifyOrders</p>
            </div>
            {integrationId && (
              <Button variant="outline" size="sm" onClick={() => refetchOrders()}>
                <RefreshCw className="size-4" />
                Refresh
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {ordersError ? (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              {ordersError.message}
            </p>
          ) : !integrationId ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Choose a client and store above to load orders.
            </p>
          ) : ordersLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : orders.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              No orders found in the last 60 days for this store.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order</TableHead>
                  <TableHead className="hidden sm:table-cell">Date</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Discounts</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="hidden lg:table-cell">Currency</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.map((ord) => (
                  <TableRow key={ord.id}>
                    <TableCell className="font-mono font-medium">{ord.name}</TableCell>
                    <TableCell className="hidden whitespace-nowrap text-muted-foreground sm:table-cell">
                      {new Date(ord.createdAt).toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      <Badge variant={ord.financialStatus === 'PAID' ? 'success' : 'warning'}>
                        {ord.financialStatus ?? 'UNPAID'}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums text-muted-foreground md:table-cell">
                      {formatMoney(ord.totalDiscounts, ord.currency)}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatMoney(ord.totalPrice, ord.currency)}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">
                      {ord.currency}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <ShopifyInventoryCard integrationId={integrationId} storeName={selectedStore?.sourceAccountId} />

      {/* Setup guide */}
      <details className="group rounded-xl border bg-card text-card-foreground shadow-xs">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 sm:p-6 [&::-webkit-details-marker]:hidden">
          <span>
            <span className="block text-base font-semibold">Setup guide</span>
            <span className="block text-sm text-muted-foreground">
              How to install the custom Shopify app
            </span>
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="grid grid-cols-1 gap-4 px-4 pb-4 sm:px-6 sm:pb-6 md:grid-cols-3">
          <div className="rounded-lg border bg-muted/40 p-3">
            <p className="text-sm font-medium">1. Custom distribution</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Create an app in the Shopify Dev Dashboard with custom distribution for the merchant&apos;s
              myshopify domain.
            </p>
          </div>
          <div className="rounded-lg border bg-muted/40 p-3">
            <p className="text-sm font-medium">2. Register credentials</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Register the app client ID and secret via{' '}
              <code className="font-mono">npm run shopify:register</code>.
            </p>
          </div>
          <div className="rounded-lg border bg-muted/40 p-3">
            <p className="text-sm font-medium">3. Merchant authorization</p>
            <p className="mt-1 text-xs text-muted-foreground">
              The merchant authorizes via <code className="font-mono">/shopify/install</code>. The offline
              access token is stored AES-256-GCM encrypted.
            </p>
          </div>
        </div>
      </details>
    </div>
  );
}
