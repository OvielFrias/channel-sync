import { useMemo, useSyncExternalStore } from 'react';
import { useQuery } from '@apollo/client/react';
import { ChevronRight, CircleAlert, Users } from 'lucide-react';
import { GET_BUSINESS_HEALTH_SIGNALS } from '@/lib/graphql';
import type { BusinessHealthSignal } from '@/lib/business-health';
import { useOrganization } from '@/context/OrganizationContext';
import { cn, formatCurrency } from '@/lib/utils';
import { useClientsHealth } from '@/lib/use-clients-health';
import { parseRangePreset, type DateRangePreset } from '@/lib/date-range';
import { formatAgo, isStale } from '@/lib/relative-time';
import { useRules } from '@/context/RulesContext';
import { navigate, replaceNavigate } from '@/lib/router';
import { ROUTES } from '@/lib/routes';
import { PageHeader } from '@/components/ui/page-header';
import { Page, PageBody } from '@/components/ui/page-layout';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { StatusDot } from '@/components/ui/status-dot';
import { Delta, calcDelta } from '@/components/ui/delta';
import { Link } from '@/components/ui/link';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { PortfolioMix } from '@/components/PortfolioMix';
import { DataHealth } from '@/components/DataHealth';
import { InvestigationQueue } from '@/components/InvestigationQueue';
import { stockAlertsByClient } from '@/lib/stock-alerts';

const STATUS_ORDER = { bad: 0, warn: 1, stable: 2 } as const;

const RANGE_DAYS: Record<DateRangePreset, number> = { '7d': 7, '30d': 30, '90d': 90 };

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

/** Metric value, tinted when it breaches a rule. */
function Metric({
  value,
  breached,
  tone = 'destructive',
}: {
  value: string;
  breached: boolean;
  tone?: 'destructive' | 'warning';
}) {
  return (
    <span
      className={
        'tabular-nums' +
        (breached ? (tone === 'warning' ? ' text-warning' : ' text-destructive') : '')
      }
    >
      {value}
    </span>
  );
}

export function OverviewView() {
  const { rules } = useRules();

  // Date range lives in the URL so it survives reloads and back/forward.
  const search = useSyncExternalStore(subscribeToUrl, getSearchSnapshot, () => '');
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const activeRange: DateRangePreset = parseRangePreset(searchParams.get('range'));
  const rangeDays = RANGE_DAYS[activeRange];

  const { items, stockAlerts, loading, error, refetch } = useClientsHealth(activeRange);
  const { organizationId, loading: organizationLoading } = useOrganization();
  const signals = useQuery<{ clientsBusinessHealthSignals: BusinessHealthSignal[] }>(GET_BUSINESS_HEALTH_SIGNALS, {
    variables: { organizationId },
    skip: organizationLoading,
    fetchPolicy: 'cache-and-network',
  });
  const businessHealthByClient = useMemo(() => new Map(
    signals.data?.clientsBusinessHealthSignals?.map(signal => [signal.clientId, signal]),
  ), [signals.data]);
  const stockByClient = useMemo(() => stockAlertsByClient(stockAlerts), [stockAlerts]);

  const selectRange = (range: DateRangePreset) => {
    const params = new URLSearchParams(window.location.search);
    if (range === '30d') {
      params.delete('range');
    } else {
      params.set('range', range);
    }
    const qs = params.toString();
    replaceNavigate(`${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const totalSpend = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.totals.spend, 0),
    [items],
  );
  const totalRevenue = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.totals.revenue, 0),
    [items],
  );
  const totalOrders = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.totals.orders, 0),
    [items],
  );
  const portfolioMer = totalSpend > 0 ? totalRevenue / totalSpend : 0;

  const prevTotalSpend = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.previousTotals.spend, 0),
    [items],
  );
  const prevTotalRevenue = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.previousTotals.revenue, 0),
    [items],
  );
  const prevTotalOrders = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.previousTotals.orders, 0),
    [items],
  );
  const prevPortfolioMer = prevTotalSpend > 0 ? prevTotalRevenue / prevTotalSpend : 0;

  const blendedCpa = totalOrders > 0 ? totalSpend / totalOrders : null;
  const prevBlendedCpa = prevTotalOrders > 0 ? prevTotalSpend / prevTotalOrders : null;

  const sortedItems = useMemo(
    () =>
      [...items].sort((a, b) => {
        // Clients without data can't be judged, so they sit below the ranked rows.
        if (a.health.noData !== b.health.noData) return a.health.noData ? 1 : -1;
        return (
          STATUS_ORDER[a.health.status] - STATUS_ORDER[b.health.status] ||
          b.summary.totals.revenue - a.summary.totals.revenue
        );
      }),
    [items],
  );

  if (loading && items.length === 0) {
    return (
      <Page>
        <PageHeader title="Overview" />
        <div aria-busy="true" aria-label="Loading overview" className="space-y-4">
          <Skeleton className="h-20 w-full" />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      </Page>
    );
  }

  if (error) {
    return (
      <Page>
        <PageHeader title="Overview" />
        <div role="alert">
          <EmptyState
            icon={<CircleAlert aria-hidden />}
            title="Could not load the workspace overview"
            description="Refresh the client data to try again."
            action={<Button variant="outline" size="sm" onClick={() => void refetch().catch(() => {})}>Try again</Button>}
          />
        </div>
      </Page>
    );
  }

  if (items.length === 0) {
    return (
      <Page>
        <PageHeader title="Overview" />
        <EmptyState
          icon={<Users aria-hidden />}
          title="No client accounts yet"
          description="Add a client or ask your workspace administrator for access."
          action={<Button onClick={() => navigate(ROUTES.clients)}>View clients</Button>}
        />
      </Page>
    );
  }

  const clientWord = items.length === 1 ? 'client' : 'clients';

  return (
    <Page className="lg:flex-none">
      <PageHeader
        title="Overview"
        description={`Last ${rangeDays} days across ${items.length} ${clientWord}. Changes compare with the previous period.`}
        actions={
          <div
            role="group"
            aria-label="Date range"
            className="inline-flex items-center rounded-md border bg-muted/30 p-0.5 text-xs"
          >
            {(['7d', '30d', '90d'] as const).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={activeRange === r}
                onClick={() => selectRange(r)}
                className={cn(
                  'min-h-8 rounded-sm px-3 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  activeRange === r
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {r.toUpperCase()}
              </button>
            ))}
          </div>
        }
      />

      <StatStrip
        items={[
          {
            label: 'Ad spend',
            value: formatCurrency(totalSpend),
            hint: <Delta delta={calcDelta(totalSpend, prevTotalSpend)} type="neutral" />,
          },
          {
            label: 'Store revenue',
            value: formatCurrency(totalRevenue),
            hint: <Delta delta={calcDelta(totalRevenue, prevTotalRevenue)} />,
          },
          {
            label: 'MER (blended ROAS)',
            value: `${portfolioMer.toFixed(2)}x`,
            hint: <Delta delta={calcDelta(portfolioMer, prevPortfolioMer)} />,
          },
          {
            label: 'Blended CPA',
            value: blendedCpa != null ? formatCurrency(blendedCpa, 2) : '—',
            hint: <Delta delta={calcDelta(blendedCpa, prevBlendedCpa)} type="inverse" />,
          },
          {
            label: 'Orders',
            value: totalOrders.toLocaleString(),
            hint: <Delta delta={calcDelta(totalOrders, prevTotalOrders)} />,
          },
        ]}
      />

      <PageBody
        className="lg:flex-none lg:grid-rows-none lg:items-start"
        aside={
          <>
            <DataHealth items={items} />

            <Section title="Portfolio mix" description="Each client's share of revenue and spend.">
              <PortfolioMix items={items} />
            </Section>
          </>
        }
      >
        <InvestigationQueue items={items} rules={rules} range={activeRange} stockByClient={stockByClient}
          businessHealthByClient={businessHealthByClient} businessHealthLoading={signals.loading} businessHealthError={!!signals.error} />

        <Section
          title="Clients"
          action={
            <Link href={ROUTES.clients} className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-medium text-accent-blue hover:underline">
              All clients
              <ChevronRight aria-hidden className="size-3.5" />
            </Link>
          }
        >
          <Table aria-label="Client performance" className="text-xs sm:text-sm [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-3 sm:[&_th]:px-3">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-0">Name</TableHead>
                <TableHead className="text-right">MER</TableHead>
                <TableHead className="text-right">CPA</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Spend</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Revenue</TableHead>
                <TableHead className="hidden text-right lg:table-cell">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedItems.map((c) => (
                <TableRow
                  key={c.client.id}
                  className="cursor-pointer"
                  onClick={() => navigate(ROUTES.clientDetail(c.client.id))}
                >
                  <TableCell className="max-w-28 pl-0 sm:max-w-56">
                    <span className="flex items-center gap-2.5">
                      <StatusDot status={c.health.status} noData={c.health.noData} dotOnly className="shrink-0" />
                      <Link
                        href={ROUTES.clientDetail(c.client.id)}
                        className="min-w-0 truncate font-medium hover:underline"
                        title={c.client.name}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {c.client.name}
                      </Link>
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <Metric
                      value={
                        !c.health.noData && c.summary.totals.mer != null
                          ? `${c.summary.totals.mer.toFixed(2)}x`
                          : '—'
                      }
                      breached={!c.health.noData && (c.health.breaches.mer || c.health.breaches.merDrop)}
                    />
                    {c.health.merChangePct != null && (
                      <span className="mt-0.5 block sm:ml-1.5 sm:mt-0 sm:inline">
                        <Delta delta={c.health.merChangePct} />
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Metric
                      value={
                        !c.health.noData && c.summary.totals.blendedCpa != null
                          ? formatCurrency(c.summary.totals.blendedCpa, 2)
                          : '—'
                      }
                      breached={!c.health.noData && c.health.breaches.cpa}
                    />
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums text-muted-foreground sm:table-cell">
                    {c.health.noData ? '—' : formatCurrency(c.summary.totals.spend)}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {c.health.noData ? '—' : formatCurrency(c.summary.totals.revenue)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'hidden text-right text-xs tabular-nums lg:table-cell',
                      isStale(c.summary.lastDataAt) ? 'text-warning' : 'text-muted-foreground'
                    )}
                  >
                    {formatAgo(c.summary.lastDataAt) ?? 'No data'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      </PageBody>
    </Page>
  );
}
