import { useCallback, useEffect, useId, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { GET_SHOPIFY_ORDERS, SYNC_SHOPIFY_ORDERS } from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/lib/utils';
import type { Integration, ShopifyOrder, ShopifyOrderSync } from '@/types';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMoney, shortAccountLabel } from './channel-utils';
import { AccountSelector, ChannelStatusCard, EmptyPlatformPrompt, StatusNote } from './shared';

interface OrderWithStore extends ShopifyOrder {
  storeId?: string;
  storeLabel?: string;
}

/**
 * Child collector for fetching one store's orders when "All" is selected.
 */
function StoreOrdersCollector({
  integration,
  onData,
}: {
  integration: Integration;
  onData: (id: string, orders: ShopifyOrder[], loading: boolean, error?: Error) => void;
}) {
  const { data, loading, error } = useQuery<{ shopifyOrders: ShopifyOrder[] }>(GET_SHOPIFY_ORDERS, {
    variables: { integrationId: integration.id, first: 25 },
    skip: integration.connectionStatus !== 'connected',
  });

  useEffect(() => {
    onData(integration.id, data?.shopifyOrders ?? [], loading, error as Error | undefined);
  }, [integration.id, data?.shopifyOrders, loading, error, onData]);

  return null;
}

/**
 * Single store orders view.
 */
function SingleStoreOrders({
  integration,
}: {
  integration: Integration;
  syncDays: number;
  syncing: boolean;
  onSync: (integrationId: string) => Promise<void>;
}) {
  const connected = integration.connectionStatus === 'connected';

  const { data, loading, error } = useQuery<{ shopifyOrders: ShopifyOrder[] }>(
    GET_SHOPIFY_ORDERS,
    {
      variables: { integrationId: integration.id, first: 25 },
      skip: !connected,
    },
  );

  if (!connected) {
    return <ChannelStatusCard integration={integration} />;
  }

  const orders = data?.shopifyOrders ?? [];
  const totalAmount = orders.reduce((sum, ord) => sum + (Number(ord.totalPrice) || 0), 0);
  const primaryCurrency = orders[0]?.currency ?? 'USD';

  return (
    <div className="space-y-3">
      {orders.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {orders.length} recent {orders.length === 1 ? 'order' : 'orders'} ·{' '}
          {formatMoney(String(totalAmount), primaryCurrency)}
        </p>
      )}

      {error ? (
        <p className="text-sm text-destructive">{error.message}</p>
      ) : loading ? (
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
        <div className="overflow-y-auto max-h-[500px] rounded-md border">
          <Table className="[&_td]:px-3 [&_td]:py-2 [&_th]:h-9 [&_th]:px-3">
            <TableHeader className="sticky top-0 bg-background z-10 shadow-xs">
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
                        className={cn(
                          'size-1.5 rounded-full',
                          ord.financialStatus === 'PAID' ? 'bg-success' : 'bg-warning',
                        )}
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
        </div>
      )}
    </div>
  );
}

/**
 * Aggregated orders view across all connected stores.
 */
function AllOrdersView({
  integrations,
}: {
  integrations: Integration[];
}) {
  const [storeData, setStoreData] = useState<
    Record<string, { orders: ShopifyOrder[]; loading: boolean; error?: Error }>
  >({});

  const handleData = useCallback(
    (id: string, orders: ShopifyOrder[], loading: boolean, error?: Error) => {
      setStoreData((prev) => {
        const cur = prev[id];
        if (cur && cur.orders === orders && cur.loading === loading && cur.error === error) {
          return prev;
        }
        return { ...prev, [id]: { orders, loading, error } };
      });
    },
    [],
  );

  const connected = integrations.filter((i) => i.connectionStatus === 'connected');

  if (connected.length === 0) {
    return <ChannelStatusCard integration={integrations[0]} />;
  }

  const anyLoading = connected.some((intg) => storeData[intg.id]?.loading);
  const anyError = connected.map((intg) => storeData[intg.id]?.error).find(Boolean);

  // Merge and sort orders by date descending
  const mergedOrders: OrderWithStore[] = [];
  for (const intg of connected) {
    const data = storeData[intg.id];
    if (data?.orders) {
      for (const ord of data.orders) {
        mergedOrders.push({
          ...ord,
          storeId: intg.id,
          storeLabel: shortAccountLabel(intg),
        });
      }
    }
  }

  mergedOrders.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  const totalAmount = mergedOrders.reduce((sum, ord) => sum + (Number(ord.totalPrice) || 0), 0);
  const primaryCurrency = mergedOrders[0]?.currency ?? 'USD';

  return (
    <div className="space-y-3">
      {connected.map((intg) => (
        <StoreOrdersCollector key={intg.id} integration={intg} onData={handleData} />
      ))}

      {mergedOrders.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {mergedOrders.length} recent {mergedOrders.length === 1 ? 'order' : 'orders'} ·{' '}
          {formatMoney(String(totalAmount), primaryCurrency)}
        </p>
      )}

      {anyError ? (
        <p className="text-sm text-destructive">{anyError.message}</p>
      ) : anyLoading && mergedOrders.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : mergedOrders.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No orders found in the last 60 days for these stores.
        </p>
      ) : (
        <div className="overflow-y-auto max-h-[500px] rounded-md border">
          <Table className="[&_td]:px-3 [&_td]:py-2 [&_th]:h-9 [&_th]:px-3">
            <TableHeader className="sticky top-0 bg-background z-10 shadow-xs">
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Store</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {mergedOrders.map((ord) => (
                <TableRow key={`${ord.storeId}-${ord.id}`}>
                  <TableCell className="font-mono font-medium">{ord.name}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {new Date(ord.createdAt).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
                      <span
                        aria-hidden
                        className={cn(
                          'size-1.5 rounded-full',
                          ord.financialStatus === 'PAID' ? 'bg-success' : 'bg-warning',
                        )}
                      />
                      {(ord.financialStatus ?? 'UNPAID').toLowerCase()}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground font-mono">
                    {ord.storeLabel}
                  </TableCell>
                  <TableCell className="text-right font-mono font-medium tabular-nums">
                    {formatMoney(ord.totalPrice, ord.currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

/**
 * OrdersTab: lists recent Shopify orders with an account selector,
 * admin sync controls in a compact toolbar, and internal scrolling.
 */
export function OrdersTab({ integrations }: { integrations: Integration[] }) {
  const { isAdmin } = useAuth();
  const shopifyIntegrations = integrations.filter((i) => i.platform === 'shopify');
  const syncSelectId = useId();

  // Multi-account selection: default 'all' if multiple, else the single store id
  const [selectedId, setSelectedId] = useState<string>(
    shopifyIntegrations.length > 1 ? 'all' : (shopifyIntegrations[0]?.id ?? ''),
  );
  const [syncDays, setSyncDays] = useState(30);
  const [syncStatus, setSyncStatus] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );

  const [syncOrders, { loading: syncing }] = useMutation<{ syncShopifyOrders: ShopifyOrderSync }>(
    SYNC_SHOPIFY_ORDERS,
  );

  // 1. Empty platform prompt
  if (shopifyIntegrations.length === 0) {
    return <EmptyPlatformPrompt platform="shopify" />;
  }

  // 2. Single account awaiting install: show status card directly without query
  if (
    shopifyIntegrations.length === 1 &&
    shopifyIntegrations[0].connectionStatus !== 'connected'
  ) {
    return <ChannelStatusCard integration={shopifyIntegrations[0]} />;
  }

  // Build account selector options
  const accountOptions = [
    { id: 'all', label: 'All' },
    ...shopifyIntegrations.map((i) => ({
      id: i.id,
      label: shortAccountLabel(i),
    })),
  ];

  const selectedIntegration = shopifyIntegrations.find((i) => i.id === selectedId);

  const handleSync = async () => {
    try {
      setSyncStatus(null);
      const targets =
        selectedId === 'all'
          ? shopifyIntegrations.filter((i) => i.connectionStatus === 'connected')
          : selectedIntegration
            ? [selectedIntegration]
            : [];

      let totalSynced = 0;
      let totalMetrics = 0;
      for (const target of targets) {
        const res = await syncOrders({ variables: { integrationId: target.id, days: syncDays } });
        totalSynced += res.data?.syncShopifyOrders.ordersSynced ?? 0;
        totalMetrics += res.data?.syncShopifyOrders.metricsImported ?? 0;
      }

      setSyncStatus({
        tone: 'success',
        text: `${totalSynced} orders processed, ${totalMetrics} metric observations imported.`,
      });
    } catch (err: any) {
      setSyncStatus({ tone: 'error', text: `Sync failed: ${err.message}` });
    }
  };

  const hasConnected = shopifyIntegrations.some((i) => i.connectionStatus === 'connected');

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div className="flex flex-wrap items-center gap-2">
          {shopifyIntegrations.length > 1 && (
            <AccountSelector
              options={accountOptions}
              value={selectedId}
              onChange={setSelectedId}
            />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={syncSelectId} className="sr-only">
            Days to sync
          </label>
          <div className="w-28">
            <Select
              id={syncSelectId}
              aria-label="Days to sync"
              value={String(syncDays)}
              onChange={(e) => setSyncDays(Number(e.target.value))}
              className="h-8 py-1 text-xs"
            >
              <option value="7">7 days</option>
              <option value="14">14 days</option>
              <option value="30">30 days</option>
              <option value="60">60 days</option>
            </Select>
          </div>
          <Button
            size="sm"
            onClick={handleSync}
            disabled={!isAdmin || syncing || !hasConnected}
            title={isAdmin ? undefined : 'Admin role required to trigger sync'}
            className="h-8 text-xs shrink-0"
          >
            {syncing ? 'Syncing…' : 'Sync orders'}
          </Button>
        </div>
      </div>

      {syncStatus && <StatusNote tone={syncStatus.tone}>{syncStatus.text}</StatusNote>}

      {/* Main Tab Content */}
      {selectedId === 'all' ? (
        <AllOrdersView integrations={shopifyIntegrations} />
      ) : selectedIntegration && selectedIntegration.connectionStatus !== 'connected' ? (
        <ChannelStatusCard integration={selectedIntegration} />
      ) : selectedIntegration ? (
        <SingleStoreOrders
          integration={selectedIntegration}
          syncDays={syncDays}
          syncing={syncing}
          onSync={async (id) => {
            await syncOrders({ variables: { integrationId: id, days: syncDays } });
          }}
        />
      ) : null}
    </div>
  );
}
