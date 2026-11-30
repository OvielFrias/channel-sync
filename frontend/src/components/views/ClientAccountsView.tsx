import { useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { ArrowUpDown, ChevronRight, Plus, Search } from 'lucide-react';
import { CREATE_CLIENT, GET_ALL_INTEGRATIONS } from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useOrganization } from '@/context/OrganizationContext';
import { useClientsHealth } from '@/lib/use-clients-health';
import { healthLabel } from '@/lib/client-health';
import { parseRangePreset, type DateRangePreset } from '@/lib/date-range';
import { formatAgo, isStale } from '@/lib/relative-time';
import { navigate, replaceNavigate } from '@/lib/router';
import { ROUTES } from '@/lib/routes';
import { cn, formatCurrency } from '@/lib/utils';
import type { Integration, IntegrationConnectionStatus } from '@/types';
import { Button } from '@/components/ui/button';
import { Delta } from '@/components/ui/delta';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Link } from '@/components/ui/link';
import { Page } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusDot } from '@/components/ui/status-dot';
import { StockAlertBadge } from '@/components/StockAlertBadge';
import { stockAlertsByClient } from '@/lib/stock-alerts';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  STATUS_FILTERS,
  bestConnection,
  countStatusFilters,
  filterClientRows,
  parseStatusFilter,
  sortClientRows,
  type StatusFilter,
  type StatusSort,
} from './clients/list/clients-list';

const TIMEZONES = [
  { value: 'America/Denver', label: 'America/Denver (Mountain)' },
  { value: 'America/New_York', label: 'America/New_York (Eastern)' },
  { value: 'America/Chicago', label: 'America/Chicago (Central)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (Pacific)' },
  { value: 'UTC', label: 'UTC' },
];

const RANGE_DAYS: Record<DateRangePreset, number> = { '7d': 7, '30d': 30, '90d': 90 };

/** Connection detail behind the generic "Needs setup" label. */
const CONNECTION_TITLES: Record<IntegrationConnectionStatus, string> = {
  connected: 'Connected',
  awaiting_install: 'Install not finished',
  not_registered: 'Not registered yet',
  disabled: 'Disabled in Settings',
};

function subscribeToUrl(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener('channel-sync:navigate', listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener('channel-sync:navigate', listener);
  };
}

function getSearchSnapshot() {
  return window.location.search;
}

function Notice({ text }: { text: string }) {
  return (
    <p role="status" className="text-sm text-success">
      {text}
    </p>
  );
}

function NewClientDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('America/Denver');
  const [error, setError] = useState<string | null>(null);
  const [createClient, { loading }] = useMutation(CREATE_CLIENT);
  const { organizationId } = useOrganization();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      await createClient({ variables: { name: name.trim(), reportingTimezone: timezone, organizationId } });
      onSaved('Client created.');
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New client account</DialogTitle>
          <DialogDescription>
            Add a brand to ChannelSync to track cross-platform marketing metrics.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <p className="text-sm text-destructive">Error: {error}</p>}
          <div className="space-y-1.5">
            <Label htmlFor="client-name">Client name</Label>
            <Input
              id="client-name"
              placeholder="e.g. Acme Apparel Co"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="client-new-tz">Reporting timezone</Label>
            <Select id="client-new-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? 'Creating…' : 'Create client'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One platform cell: connected, needs setup, or no integration at all. */
function ConnectionCell({ integration, loading }: { integration: Integration | null; loading: boolean }) {
  if (loading) return <span className="text-xs text-muted-foreground">…</span>;
  if (!integration) return <span className="text-xs text-muted-foreground">—</span>;

  const connected = integration.connectionStatus === 'connected';
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"
      title={CONNECTION_TITLES[integration.connectionStatus]}
    >
      <span
        aria-hidden
        className={cn('size-1.5 shrink-0 rounded-full', connected ? 'bg-success' : 'bg-warning')}
      />
      {connected ? 'Connected' : 'Needs setup'}
    </span>
  );
}

/** Mobile-only summary for the columns collapsed out of the table at narrow widths. */
function connectionNote(integrations: Integration[]) {
  const parts: string[] = [];
  for (const [platform, label] of [
    ['shopify', 'Shopify'],
    ['meta_ads', 'Meta'],
  ] as const) {
    const connection = bestConnection(integrations, platform);
    if (!connection) continue;
    parts.push(`${label} ${connection.connectionStatus === 'connected' ? 'connected' : 'needs setup'}`);
  }
  return parts.join(' · ');
}

export function ClientAccountsView() {
  const { isAdmin } = useAuth();
  const [notice, setNotice] = useState<string | null>(null);
  const [showNewClient, setShowNewClient] = useState(false);
  const [statusOrder, setStatusOrder] = useState<StatusSort>('attention-first');

  // Search, status and range live in the URL so a filtered list is shareable and survives back/forward.
  const search = useSyncExternalStore(subscribeToUrl, getSearchSnapshot, () => '');
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const query = searchParams.get('q') ?? '';
  const statusFilter = parseStatusFilter(searchParams.get('status'));
  const activeRange = parseRangePreset(searchParams.get('range'));
  const rangeDays = RANGE_DAYS[activeRange];

  const { items, stockAlerts, loading, error, refetch } = useClientsHealth(activeRange);
  const stockByClient = useMemo(() => stockAlertsByClient(stockAlerts), [stockAlerts]);
  const {
    data: integrationsData,
    loading: integrationsLoading,
    error: integrationsError,
  } = useQuery<{ allIntegrations: Integration[] }>(GET_ALL_INTEGRATIONS);

  // On a refetch Apollo keeps the previous data; only show placeholders for a first load.
  const connectionsLoading = integrationsLoading && !integrationsData;

  const integrationsByClient = useMemo(() => {
    const byClient = new Map<string, Integration[]>();
    for (const integration of integrationsData?.allIntegrations ?? []) {
      const list = byClient.get(integration.clientId);
      if (list) list.push(integration);
      else byClient.set(integration.clientId, [integration]);
    }
    return byClient;
  }, [integrationsData?.allIntegrations]);

  // Chip counts follow the search so they always say what clicking the chip will show.
  const counts = useMemo(() => countStatusFilters(filterClientRows(items, query, 'all')), [items, query]);

  const visibleItems = useMemo(
    () => sortClientRows(filterClientRows(items, query, statusFilter), statusOrder),
    [items, query, statusFilter, statusOrder],
  );

  const updateParam = (key: 'q' | 'status', value: string | null) => {
    const params = new URLSearchParams(window.location.search);
    if (!value) params.delete(key);
    else params.set(key, value);
    const qs = params.toString();
    replaceNavigate(`${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const selectRange = (range: DateRangePreset) => {
    const params = new URLSearchParams(window.location.search);
    if (range === '30d') params.delete('range');
    else params.set('range', range);
    const qs = params.toString();
    replaceNavigate(`${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const selectStatus = (status: StatusFilter) => {
    updateParam('status', status === 'all' ? null : status);
  };

  const clearFilters = () => {
    const params = new URLSearchParams(window.location.search);
    params.delete('q');
    params.delete('status');
    const qs = params.toString();
    replaceNavigate(`${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const hasFilters = query.trim() !== '' || statusFilter !== 'all';

  const toggleStatusSort = () => {
    setStatusOrder((current) => (current === 'attention-first' ? 'stable-first' : 'attention-first'));
  };

  const handleClientCreated = async (message?: string) => {
    setShowNewClient(false);
    if (message) {
      setNotice(message);
      await refetch();
    }
  };

  const clientWord = items.length === 1 ? 'client' : 'clients';
  const description = hasFilters
    ? `Showing ${visibleItems.length} of ${items.length} ${clientWord} · last ${rangeDays} days`
    : `${items.length} ${clientWord} · last ${rangeDays} days`;

  return (
    <Page>
      {showNewClient && (
        <NewClientDialog
          onClose={() => setShowNewClient(false)}
          onSaved={handleClientCreated}
        />
      )}

      <PageHeader
        title="Clients"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Date range"
              className="inline-flex items-center rounded-md border bg-muted/40 p-0.5 text-xs"
            >
              {(['7d', '30d', '90d'] as const).map((range) => (
                <button
                  key={range}
                  type="button"
                  aria-pressed={activeRange === range}
                  onClick={() => selectRange(range)}
                  className={cn(
                    'min-h-7 rounded-sm px-2.5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                    activeRange === range
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {range.toUpperCase()}
                </button>
              ))}
            </div>
            {isAdmin && (
              <Button size="sm" onClick={() => setShowNewClient(true)}>
                <Plus className="size-4" />
                New client
              </Button>
            )}
          </div>
        }
      />

      {notice && <Notice text={notice} />}

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
          <p className="text-destructive">Could not load client health.</p>
          <Button size="sm" variant="outline" onClick={() => void refetch().catch(() => {})}>Retry</Button>
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : items.length === 0 && error ? null : items.length === 0 ? (
        <EmptyState
          title="No clients yet"
          description={isAdmin ? 'Add your first client to start tracking metrics.' : 'No clients are shared with you.'}
          action={
            isAdmin ? (
              <Button size="sm" onClick={() => setShowNewClient(true)}>
                <Plus className="size-4" />
                New client
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-xs">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Search clients"
                placeholder="Search clients"
                value={query}
                onChange={(e) => updateParam('q', e.target.value || null)}
                className="pl-8"
              />
            </div>
            <div
              role="group"
              aria-label="Filter by status"
              className="flex flex-wrap items-center gap-0.5 self-start rounded-md border bg-muted/30 p-0.5 text-xs sm:self-auto"
            >
              {STATUS_FILTERS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={statusFilter === option.value}
                  onClick={() => selectStatus(option.value)}
                  className={cn(
                    'inline-flex min-h-7 items-center gap-1 rounded-sm px-2.5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                    statusFilter === option.value
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {option.label}{' '}
                  <span className="tabular-nums opacity-60">{counts[option.value]}</span>
                </button>
              ))}
            </div>
          </div>

          <Section
            fill
            title="Client portfolio"
            description={description}
            action={
              hasFilters && visibleItems.length > 0 ? (
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          >
            {integrationsError && (
              <p role="status" className="mb-2 text-xs text-muted-foreground">Connection status is temporarily unavailable.</p>
            )}

            {visibleItems.length === 0 ? (
              <EmptyState
                title="No clients match"
                description="Try a different search or status filter."
                action={
                  <Button variant="outline" size="sm" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <Table>
                <TableHeader className="bg-muted/35">
                  <TableRow>
                    <TableHead className="pl-0">Client</TableHead>
                    <TableHead aria-sort={statusOrder === 'attention-first' ? 'descending' : 'ascending'}>
                      <button
                        type="button"
                        onClick={toggleStatusSort}
                        className="inline-flex items-center gap-1 hover:text-foreground"
                      >
                        Status
                        <ArrowUpDown className="size-3 text-muted-foreground" />
                        <span className="sr-only">
                          Sort: {statusOrder === 'attention-first' ? 'needs attention first' : 'on track first'}
                        </span>
                      </button>
                    </TableHead>
                    <TableHead className="hidden md:table-cell">Shopify</TableHead>
                    <TableHead className="hidden md:table-cell">Meta</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">Spend</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">Revenue</TableHead>
                    <TableHead className="text-right">MER</TableHead>
                    <TableHead className="hidden text-right lg:table-cell">Updated</TableHead>
                    <TableHead className="hidden w-8 sm:table-cell">
                      <span className="sr-only">Open</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleItems.map(({ client, summary: clientSummary, health }) => {
                    const href = ROUTES.clientDetail(client.id);
                    const clientIntegrations = integrationsByClient.get(client.id) ?? [];
                    const shopify = bestConnection(clientIntegrations, 'shopify');
                    const meta = bestConnection(clientIntegrations, 'meta_ads');
                    const mer = clientSummary.totals.mer;
                    const showMer = !health.noData && mer != null;
                    const ago = formatAgo(clientSummary.lastDataAt);
                    const note = [
                      connectionNote(clientIntegrations),
                      ago ? `Updated ${ago}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    const clientStock = stockByClient.get(client.id) ?? [];

                    return (
                      <TableRow
                        key={client.id}
                        className="cursor-pointer"
                        onClick={() => navigate(href)}
                      >
                        <TableCell className="max-w-[11rem] py-2 pl-0 font-medium text-foreground sm:max-w-[16rem]">
                          <div className="min-w-0">
                            <Link
                              href={href}
                              className="block truncate hover:underline"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {client.name}
                            </Link>
                            {/* Reasons explain the status; a healthy row only needs its label on mobile, where the status column is a bare dot. */}
                            <p
                              className={cn(
                                'mt-0.5 truncate text-xs font-normal text-muted-foreground',
                                health.reasons.length === 0 && 'sm:hidden',
                              )}
                              title={health.reasons.join(' · ') || undefined}
                            >
                              {health.reasons.join(' · ') || healthLabel(health)}
                            </p>
                            {note && (
                              <p className="mt-0.5 text-xs font-normal text-muted-foreground md:hidden">
                                {note}
                              </p>
                            )}
                            {clientStock.length > 0 && (
                              <StockAlertBadge count={clientStock.length} className="mt-1 font-normal" />
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="py-2">
                          <span className="sm:hidden">
                            <StatusDot status={health.status} noData={health.noData} dotOnly />
                          </span>
                          <span className="hidden sm:inline-flex">
                            <StatusDot status={health.status} noData={health.noData} />
                          </span>
                        </TableCell>
                        <TableCell className="hidden py-2 md:table-cell">
                          <ConnectionCell integration={shopify} loading={connectionsLoading} />
                        </TableCell>
                        <TableCell className="hidden py-2 md:table-cell">
                          <ConnectionCell integration={meta} loading={connectionsLoading} />
                        </TableCell>
                        <TableCell className="hidden py-2 text-right tabular-nums text-muted-foreground sm:table-cell">
                          {health.noData ? '—' : formatCurrency(clientSummary.totals.spend)}
                        </TableCell>
                        <TableCell className="hidden py-2 text-right tabular-nums sm:table-cell">
                          {health.noData ? '—' : formatCurrency(clientSummary.totals.revenue)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap py-2 text-right tabular-nums">
                          {showMer ? `${mer.toFixed(2)}x` : '—'}
                          {!health.noData && health.merChangePct != null && (
                            <span className="ml-1.5 hidden sm:inline">
                              <Delta delta={health.merChangePct} />
                            </span>
                          )}
                        </TableCell>
                        <TableCell
                          className={cn(
                            'hidden py-2 text-right text-xs tabular-nums lg:table-cell',
                            isStale(clientSummary.lastDataAt) ? 'text-warning' : 'text-muted-foreground',
                          )}
                        >
                          {ago ?? 'No data'}
                        </TableCell>
                        <TableCell className="hidden py-2 text-right sm:table-cell">
                          <ChevronRight aria-hidden className="ml-auto size-4 text-muted-foreground" />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Section>
        </>
      )}
    </Page>
  );
}
