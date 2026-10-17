import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useApolloClient, useQuery, useMutation } from '@apollo/client/react';
import { ChevronDown } from 'lucide-react';
import { GET_CLIENTS, GET_INTEGRATIONS, GET_SHOPIFY_ORDERS, SYNC_SHOPIFY_ORDERS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client, Integration, ShopifyOrder, ShopifyOrderSync } from '../../types';
import { cn, formatCurrency } from '@/lib/utils';
import { navigate } from '@/lib/router';
import { PageBody } from '@/components/ui/page-layout';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Label } from '@/components/ui/label';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ShopifyInventorySection } from '../ShopifyInventorySection';

function StatusNote({ tone, children }: { tone: 'success' | 'error'; children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 rounded-md border p-3 text-sm">
      <span
        aria-hidden
        className={cn('size-1.5 shrink-0 rounded-full', tone === 'success' ? 'bg-success' : 'bg-destructive')}
      />
      {children}
    </p>
  );
}

function formatMoney(amount: string, currency: string) {
  const num = Number(amount);
  if (isNaN(num)) return amount;
  if (currency === 'USD') return formatCurrency(num, 2);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(num);
}

const SETUP_STEPS: { title: string; body: ReactNode }[] = [
  {
    title: '1. Custom distribution',
    body: "Create an app in the Shopify Dev Dashboard with custom distribution for the merchant's myshopify domain.",
  },
  {
    title: '2. Register credentials',
    body: (
      <>
        Register the app client ID and secret via <code className="font-mono text-xs">npm run shopify:register</code>.
      </>
    ),
  },
  {
    title: '3. Merchant authorization',
    body: (
      <>
        The merchant authorizes via <code className="font-mono text-xs">/shopify/install</code>. The offline access
        token is stored AES-256-GCM encrypted.
      </>
    ),
  },
];

export function ShopifyView() {
  const { isAdmin } = useAuth();
  const apollo = useApolloClient();
  const [clientId, setClientId] = useState('');
  const [integrationId, setIntegrationId] = useState('');
  const [syncDays, setSyncDays] = useState(30);
  const [syncStatus, setSyncStatus] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  // null while resolving the default selection, then whether any Shopify store exists at all.
  const [hasShopifyStore, setHasShopifyStore] = useState<boolean | null>(null);
  const autoSelected = useRef(false);

  const { data: clientsData, loading: clientsLoading } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = clientsData?.clients ?? [];

  const { data: intData } = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId },
    skip: !clientId,
  });
  const stores = intData?.integrations.filter((i) => i.platform === 'shopify') ?? [];

  // Prefer a sensible default: open the first client with an enabled Shopify store (and its
  // first store) so orders and inventory load immediately. Both selects stay editable.
  useEffect(() => {
    if (autoSelected.current || clientsLoading) return;
    autoSelected.current = true;
    const candidates = clientsData?.clients ?? [];
    let cancelled = false;
    void (async () => {
      for (const candidate of candidates) {
        try {
          const { data } = await apollo.query<{ integrations: Integration[] }>({
            query: GET_INTEGRATIONS,
            variables: { clientId: candidate.id },
            fetchPolicy: 'cache-first',
          });
          if (cancelled) return;
          const store = data?.integrations.find((i) => i.platform === 'shopify' && i.enabled);
          if (store) {
            setClientId(candidate.id);
            setIntegrationId(store.id);
            setHasShopifyStore(true);
            return;
          }
        } catch {
          if (cancelled) return;
          continue;
        }
      }
      if (!cancelled) setHasShopifyStore(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [apollo, clientsData, clientsLoading]);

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
    <PageBody
      aside={
        <>
          <Section title="Store" description="Pick the client and the connected Shopify store to work with.">
            <div className="space-y-3">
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
                    {clientId && stores.length === 0 ? 'No Shopify stores found' : 'Select store integration…'}
                  </option>
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.sourceAccountId} ({s.enabled ? 'Active' : 'Disabled'})
                    </option>
                  ))}
                </Select>
                <p className="text-xs text-muted-foreground">Stores are connected per client on the Clients page.</p>
              </div>
            </div>
          </Section>

          <Section
            title="Sync orders"
            description="Pull recent orders into normalized metrics so rules and trends can use them."
          >
            <div className="space-y-3">
              <div className="space-y-1.5">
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
                className="w-full"
              >
                {syncing ? 'Syncing…' : 'Sync orders'}
              </Button>
            </div>

            {syncStatus && <StatusNote tone={syncStatus.tone}>{syncStatus.text}</StatusNote>}
          </Section>

          <details className="group border-t pt-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
              Setup guide
              <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3 divide-y">
              {SETUP_STEPS.map((step) => (
                <div key={step.title} className="py-2.5 first:pt-0 last:pb-0">
                  <p className="text-sm font-medium">{step.title}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{step.body}</p>
                </div>
              ))}
            </div>
          </details>
        </>
      }
    >
      {hasShopifyStore === null ? (
        <Section title="Recent orders" fill>
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </Section>
      ) : hasShopifyStore === false ? (
        <EmptyState
          title="No Shopify store connected"
          description="Connect a Shopify store to a client to sync orders and read live inventory."
          action={<Button onClick={() => navigate('/clients')}>Go to Clients</Button>}
        />
      ) : (
        <>
          <Section
            title="Recent orders"
            fill
            description={
              !selectedStore
                ? 'Select a store to load orders.'
                : orders.length > 0
                  ? `${selectedStore.sourceAccountId} · ${orders.length} recent`
                  : selectedStore.sourceAccountId
            }
          >
            {ordersError ? (
              <p className="text-sm text-destructive">{ordersError.message}</p>
            ) : !integrationId ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Select a store to load orders.</p>
            ) : ordersLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : orders.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No orders found in the last 60 days for this store.
              </p>
            ) : (
              <Table className="[&_td]:px-2 [&_td]:py-2 [&_th]:h-8 [&_th]:px-2">
                <TableHeader className="sticky top-0 bg-background">
                  <TableRow>
                    <TableHead>Order</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders.map((ord) => (
                    <TableRow key={ord.id}>
                      <TableCell className="font-mono font-medium">{ord.name}</TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {new Date(ord.createdAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
                          <span
                            aria-hidden
                            className={cn('size-1.5 rounded-full', ord.financialStatus === 'PAID' ? 'bg-success' : 'bg-warning')}
                          />
                          {(ord.financialStatus ?? 'UNPAID').toLowerCase()}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-mono font-medium tabular-nums">
                        {formatMoney(ord.totalPrice, ord.currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Section>

          <ShopifyInventorySection integrationId={integrationId} storeName={selectedStore?.sourceAccountId} />
        </>
      )}
    </PageBody>
  );
}
