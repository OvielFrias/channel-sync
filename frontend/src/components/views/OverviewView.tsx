import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn, formatCurrency } from '@/lib/utils';
import { useClientsHealth } from '@/lib/use-clients-health';
import { parseRangePreset, type DateRangePreset } from '@/lib/date-range';
import { formatAgo, isStale } from '@/lib/relative-time';
import type { ClientHealthItem } from '@/lib/client-health';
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
import { StockWarningLine } from '@/components/StockAlertBadge';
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

/** The breaching figure shown right-aligned on a "needs attention" row. */
function primaryMetric(item: ClientHealthItem) {
  if (item.health.breaches.cpa && item.summary.totals.blendedCpa != null) {
    return formatCurrency(item.summary.totals.blendedCpa, 2);
  }
  if (item.summary.totals.mer != null) {
    return `${item.summary.totals.mer.toFixed(2)}x`;
  }
  return '—';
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

function RowLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={
        '-mx-2 flex items-center gap-3 rounded-md px-2 transition-colors hover:bg-muted/50 ' +
        (className ?? '')
      }
    >
      {children}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

export function OverviewView() {
  const { rules } = useRules();

  // Date range lives in the URL so it survives reloads and back/forward.
  const search = useSyncExternalStore(subscribeToUrl, getSearchSnapshot, () => '');
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const activeRange: DateRangePreset = parseRangePreset(searchParams.get('range'));
  const rangeDays = RANGE_DAYS[activeRange];

  const { items, stockAlerts, loading, error } = useClientsHealth(activeRange);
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

  const attention = useMemo(
    () =>
      items
        // A client with an open stock alert needs attention even when its MER and CPA are fine.
        .filter((c) => c.health.status !== 'stable' || (stockByClient.get(c.client.id)?.length ?? 0) > 0)
        .sort((a, b) => STATUS_ORDER[a.health.status] - STATUS_ORDER[b.health.status]),
    [items, stockByClient],
  );

  const attentionCount = attention.length;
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
      <div aria-busy className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-8 w-full max-w-md" />
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <Page>
        <PageHeader title="Overview" />
        <Section title="Clients">
          <p className="text-sm text-destructive">{error.message}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {import.meta.env.DEV
              ? 'Ensure your API server is running on port 4000. Try clicking “Seed demo data” in the sidebar.'
              : 'Try refreshing. If client data remains unavailable, contact your administrator.'}
          </p>
        </Section>
      </Page>
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title="No client accounts yet"
        description={
          import.meta.env.DEV
            ? 'Seed demo data from the sidebar to explore a full workspace, or add your first client.'
            : 'Add a client, or ask your administrator to assign you access.'
        }
        action={
          <Button onClick={() => navigate('/clients')}>Add a client</Button>
        }
      />
    );
  }

  const clientWord = items.length === 1 ? 'client' : 'clients';
  const allClientsHaveData = items.every((c) => !c.health.noData);

  return (
    <Page>
      <PageHeader
        title="Overview"
        description={`Last ${rangeDays} days across ${items.length} ${clientWord}, compared with the ${rangeDays} days before.`}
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
                  'rounded-sm px-2.5 py-1 font-medium transition-colors',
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
        aside={
          <>
            <DataHealth items={items} />

            <Section title="Portfolio mix" description="Each client's share of revenue and spend.">
              <PortfolioMix items={items} />
            </Section>
          </>
        }
      >
        <Section
          title={
            <span className="flex items-center gap-2">
              Needs attention
              {attentionCount > 0 && (
                <span className="rounded-full bg-destructive/10 px-1.5 text-xs font-medium tabular-nums text-destructive">
                  {attentionCount}
                </span>
              )}
            </span>
          }
          description={`Checked against your rules: MER floor ${rules.merFloor}x · MER drop ${rules.roasDrop}% · CPA ceiling ${formatCurrency(rules.cpaCeiling)}`}
          action={
            <Link href={ROUTES.alerts} className="text-sm text-muted-foreground transition-colors hover:text-foreground">
              Edit rules
            </Link>
          }
          contentClassName="lg:max-h-52 lg:overflow-y-auto [scrollbar-width:thin]"
        >
          {attentionCount === 0 ? (
            <p className="flex items-center gap-2.5 py-2 text-sm">
              <StatusDot status="stable" dotOnly />
              {!allClientsHaveData
                ? 'All clients with data are on track.'
                : items.length === 1
                  ? 'Your client is on track.'
                  : `All ${items.length} clients are on track.`}
            </p>
          ) : (
            <ul className="divide-y">
              {attention.map((c) => {
                const clientStock = stockByClient.get(c.client.id) ?? [];
                return (
                  <li key={c.client.id}>
                    <RowLink href={ROUTES.clientDetail(c.client.id)} className="gap-3 py-2">
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2.5">
                          <StatusDot status={c.health.status} dotOnly />
                          <span className="truncate text-sm font-medium">{c.client.name}</span>
                        </span>
                        <span className="mt-0.5 line-clamp-2 block pl-4 text-xs text-muted-foreground">
                          {c.health.reasons.join(' · ')}
                        </span>
                        {clientStock.length > 0 && (
                          <StockWarningLine alerts={clientStock} className="pl-4" />
                        )}
                      </span>
                      <span className="hidden w-16 shrink-0 text-right text-sm tabular-nums sm:block">
                        {primaryMetric(c)}
                      </span>
                    </RowLink>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section
          title="Clients"
          fill
          action={
            <Link href="/clients" className="text-sm text-muted-foreground transition-colors hover:text-foreground">
              View all
            </Link>
          }
        >
          <Table>
            <TableHeader className="sticky top-0 bg-background">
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
                  <TableCell className="max-w-[14rem] pl-0">
                    <span className="flex items-center gap-2.5">
                      <StatusDot status={c.health.status} noData={c.health.noData} dotOnly className="shrink-0" />
                      <Link
                        href={ROUTES.clientDetail(c.client.id)}
                        className="min-w-0 truncate font-medium"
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
                      <span className="ml-1.5">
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
