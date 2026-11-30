import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AlertCircle, ChevronRight } from 'lucide-react';
import { useApolloClient, useQuery } from '@apollo/client/react';
import {
  CartesianGrid,
  ComposedChart,
  Bar,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { GET_CLIENTS, GET_CLIENT_OVERVIEW } from '../../lib/graphql';
import { useOrganization } from '../../context/OrganizationContext';
import type { Client, ClientOverview, ClientOverviewDay } from '../../types';
import { cn, formatConversions, formatCurrency } from '@/lib/utils';
import { computeDateRange, parseRangePreset, type DateRangePreset } from '@/lib/date-range';
import { replaceNavigate } from '@/lib/router';
import { ROUTES } from '@/lib/routes';
import { Page, PageBody } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Link } from '@/components/ui/link';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Delta, calcDelta } from '@/components/ui/delta';

type LineMetric = 'revenue' | 'conversionValue';
type BarMetric = 'spend' | 'clicks' | 'cpa';

const RANGE_DAYS: Record<DateRangePreset, number> = { '7d': 7, '30d': 30, '90d': 90 };

const LINE_LABEL: Record<LineMetric, string> = {
  revenue: 'Shopify revenue',
  conversionValue: 'Meta-reported revenue',
};

const BAR_LABEL: Record<BarMetric, string> = {
  spend: 'Meta ad spend',
  clicks: 'Ad clicks',
  cpa: 'Cost per acquisition',
};

const BAR_TOGGLE_LABEL: Record<BarMetric, string> = {
  spend: 'Spend',
  cpa: 'CPA',
  clicks: 'Clicks',
};

const BAR_KEYS = new Set<string>(Object.keys(BAR_LABEL));

export interface TrendRow {
  date: string;
  label: string;
  spend: number;
  revenue: number;
  metaRevenue: number;
  conversionValue: number;
  clicks: number;
  conversions: number;
  orders: number;
  roas: number | null;
  metaRoas: number | null;
  cpa: number | null;
}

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

// Spend-like metrics plot as grey bars; there are no coloured duplications between axes.
// MER is always the dashed foreground line on the right axis.
function compactNumber(n: number) {
  return n >= 1000 ? `${Math.round((n / 1000) * 10) / 10}k` : `${n}`;
}

function formatValue(key: string, value: number) {
  if (key === 'roas') return `${value}x`;
  if (key === 'clicks') return value.toLocaleString();
  return formatCurrency(value, 2);
}

function Swatch({ kind, color }: { kind: 'bar' | 'line' | 'dashed'; color: string }) {
  if (kind === 'bar') {
    return <span aria-hidden className="size-2 shrink-0 rounded-sm" style={{ background: color }} />;
  }
  if (kind === 'dashed') {
    return <span aria-hidden className="inline-block w-3 shrink-0 border-t border-dashed" style={{ borderColor: color }} />;
  }
  return <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: color }} />;
}

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground">
      <p className="mb-1.5 font-medium">{label}</p>
      <div className="space-y-1">
        {payload.map((entry: any) => (
          <div key={entry.dataKey} className="flex items-center gap-2">
            <Swatch
              kind={entry.dataKey === 'roas' ? 'dashed' : BAR_KEYS.has(entry.dataKey) ? 'bar' : 'line'}
              color={entry.color}
            />
            <span className="text-muted-foreground">{entry.name}</span>
            <span className="ml-auto pl-3 tabular-nums">{formatValue(entry.dataKey, entry.value)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Minimal segmented toggle group (Swiss style: no pill borders, muted until selected). */
function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  compact = false,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  label: string;
  /** Slightly smaller type and padding on narrow screens. */
  compact?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap items-center rounded-md border bg-muted/30 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'min-h-8 rounded-sm transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
            compact ? 'px-2 text-xs sm:px-2.5 sm:text-sm' : 'px-2.5 text-sm',
            value === option.value ? 'font-medium text-foreground' : 'text-muted-foreground',
            option.value === value && 'bg-background shadow-sm',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const axisTick = { fill: 'var(--muted-foreground)', fontSize: 12 };

/** Compact definition row: muted label left, mono value right, hairline separated. */
function DefRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 first:pt-0 last:pb-0">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right text-sm tabular-nums">{value}</span>
    </div>
  );
}

function cleanNum(n: number): number {
  return Math.round((n + Number.EPSILON) * 1e6) / 1e6;
}

function buildTrendRows(days: ClientOverviewDay[]): TrendRow[] {
  return days.map((d) => {
    const dt = new Date(d.date + 'T00:00:00Z');
    const label = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const spend = d.spend;
    const revenue = d.revenue;
    const metaRevenue = d.metaRevenue;
    const orders = d.orders;
    const clicks = d.clicks;
    const conversions = d.metaConversions;

    const roas = spend > 0 ? cleanNum(revenue / spend) : null;
    const metaRoas = spend > 0 ? cleanNum(metaRevenue / spend) : null;
    const cpa = orders > 0 ? cleanNum(spend / orders) : null;

    return {
      date: d.date,
      label,
      spend,
      revenue,
      metaRevenue,
      conversionValue: metaRevenue,
      clicks,
      conversions,
      orders,
      roas,
      metaRoas,
      cpa,
    };
  });
}

function aggregateDays(overviews: ClientOverview[]): { days: ClientOverviewDay[]; isMock: boolean } {
  const dateMap = new Map<string, {
    date: string;
    spend: number;
    metaRevenue: number;
    metaConversions: number;
    impressions: number;
    clicks: number;
    revenue: number;
    orders: number;
    sessions: number | null;
  }>();

  let isMock = false;
  for (const overview of overviews) {
    if (overview.isMock) isMock = true;
    for (const d of overview.days) {
      let existing = dateMap.get(d.date);
      if (!existing) {
        existing = {
          date: d.date,
          spend: 0,
          metaRevenue: 0,
          metaConversions: 0,
          impressions: 0,
          clicks: 0,
          revenue: 0,
          orders: 0,
          sessions: null,
        };
        dateMap.set(d.date, existing);
      }
      existing.spend += d.spend;
      existing.metaRevenue += d.metaRevenue;
      existing.metaConversions += d.metaConversions;
      existing.impressions += d.impressions;
      existing.clicks += d.clicks;
      existing.revenue += d.revenue;
      existing.orders += d.orders;
      if (d.sessions !== null) {
        existing.sessions = (existing.sessions ?? 0) + d.sessions;
      }
    }
  }

  const sortedDates = Array.from(dateMap.keys()).sort();
  const aggregatedDays: ClientOverviewDay[] = sortedDates.map((date) => {
    const entry = dateMap.get(date)!;
    return {
      date,
      spend: cleanNum(entry.spend),
      metaRevenue: cleanNum(entry.metaRevenue),
      metaConversions: cleanNum(entry.metaConversions),
      impressions: cleanNum(entry.impressions),
      clicks: cleanNum(entry.clicks),
      revenue: cleanNum(entry.revenue),
      orders: cleanNum(entry.orders),
      sessions: entry.sessions !== null ? cleanNum(entry.sessions) : null,
    };
  });

  return { days: aggregatedDays, isMock };
}

interface PeriodTotals {
  spend: number;
  revenue: number;
  orders: number;
  mer: number | null;
  cpa: number | null;
}

interface ClientBreakdownRow {
  id: string;
  name: string;
  revenue: number;
  mer: number | null;
  share: number;
  noData: boolean;
}

export function TrendsView() {
  // Scope and range live in the URL so a view can be shared and survives reloads.
  const search = useSyncExternalStore(subscribeToUrl, getSearchSnapshot, () => '');
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const rangePreset = parseRangePreset(searchParams.get('range'));
  const selectedClientId = searchParams.get('client') || 'all';
  const [lineMetric, setLineMetric] = useState<LineMetric>('revenue');
  const [barMetric, setBarMetric] = useState<BarMetric>('spend');
  const [reloadKey, setReloadKey] = useState(0);

  const { from, to } = useMemo(() => computeDateRange(rangePreset), [rangePreset]);

  const client = useApolloClient();

  const { organizationId, loading: organizationLoading } = useOrganization();
  const { data: clientsData, loading: clientsLoading, error: clientsError, refetch: refetchClients } = useQuery<{ clients: Client[] }>(
    GET_CLIENTS,
    { variables: { organizationId, limit: 500 }, skip: organizationLoading },
  );

  const clients = useMemo(() => clientsData?.clients ?? [], [clientsData?.clients]);

  // Single client query
  const isSingleClient = selectedClientId !== 'all';
  const {
    data: singleOverviewData,
    loading: singleLoading,
    error: singleError,
    refetch: refetchSingle,
  } = useQuery<{ clientOverview: ClientOverview }>(GET_CLIENT_OVERVIEW, {
    variables: { clientId: selectedClientId, from, to },
    skip: !isSingleClient,
  });

  // Multi-client portfolio query state
  const [portfolioState, setPortfolioState] = useState<{
    key: string;
    loading: boolean;
    error: Error | null;
    overviews: ClientOverview[];
  }>({
    key: '',
    loading: false,
    error: null,
    overviews: [],
  });

  // A stable id key keeps the portfolio request tied to the client set, not to a
  // fresh array reference (which would re-run the effect on every render).
  const clientIdsKey = clients.map((c) => c.id).sort().join(',');
  const portfolioKey = isSingleClient ? '' : `${from}:${to}:${clientIdsKey}`;

  useEffect(() => {
    const clientIds = clientIdsKey ? clientIdsKey.split(',') : [];
    if (isSingleClient || clientsLoading || clientIds.length === 0) {
      return;
    }

    let cancelled = false;

    Promise.all(
      clientIds.map((clientId) =>
        client.query<{ clientOverview: ClientOverview }>({
          query: GET_CLIENT_OVERVIEW,
          variables: { clientId, from, to },
        }),
      ),
    )
      .then((results) => {
        if (cancelled) return;
        setPortfolioState({
          key: portfolioKey,
          loading: false,
          error: null,
          overviews: results.flatMap((r) => (r.data?.clientOverview ? [r.data.clientOverview] : [])),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setPortfolioState({
          key: portfolioKey,
          loading: false,
          error: err instanceof Error ? err : new Error(String(err)),
          overviews: [],
        });
      });

    return () => {
      cancelled = true;
    };
  }, [isSingleClient, clientsLoading, clientIdsKey, from, to, client, portfolioKey, reloadKey]);

  const isPortfolioStale = !isSingleClient && !clientsLoading && clients.length > 0 && portfolioState.key !== portfolioKey;
  const portfolioLoading = (!isSingleClient && (isPortfolioStale || portfolioState.loading)) || false;
  const portfolioError = (!isSingleClient && !isPortfolioStale) ? portfolioState.error : null;
  const portfolioOverviews = useMemo(() => (!isSingleClient && !isPortfolioStale) ? portfolioState.overviews : [], [isSingleClient, isPortfolioStale, portfolioState.overviews]);

  const isLoading = clientsLoading || (isSingleClient ? singleLoading : portfolioLoading);
  const queryError = clientsError || (isSingleClient ? singleError : portfolioError);

  // Never show a previous client's overview while a newly selected client is loading.
  const singleOverview =
    isSingleClient && singleOverviewData?.clientOverview?.clientId === selectedClientId
      ? singleOverviewData.clientOverview
      : undefined;

  const { trendData, isMock } = useMemo(() => {
    if (isSingleClient) {
      if (!singleOverview) {
        return { trendData: [] as TrendRow[], isMock: false };
      }
      return {
        trendData: buildTrendRows(singleOverview.days),
        isMock: singleOverview.isMock,
      };
    } else {
      if (portfolioOverviews.length === 0) {
        return { trendData: [] as TrendRow[], isMock: false };
      }
      const aggregated = aggregateDays(portfolioOverviews);
      return {
        trendData: buildTrendRows(aggregated.days),
        isMock: aggregated.isMock,
      };
    }
  }, [isSingleClient, singleOverview, portfolioOverviews]);

  const totals = useMemo<PeriodTotals>(() => {
    const spend = trendData.reduce((acc, d) => acc + d.spend, 0);
    const revenue = trendData.reduce((acc, d) => acc + d.revenue, 0);
    const orders = trendData.reduce((acc, d) => acc + d.orders, 0);
    return {
      spend,
      revenue,
      orders,
      mer: spend > 0 ? revenue / spend : null,
      cpa: orders > 0 ? spend / orders : null,
    };
  }, [trendData]);

  // Each overview already carries the equal-length period before its range, so the
  // portfolio total is the sum of those per-client baselines.
  const previousTotals = useMemo<PeriodTotals | null>(() => {
    if (isSingleClient) {
      const prev = singleOverview?.previousTotals;
      if (!prev) return null;
      return {
        spend: prev.spend,
        revenue: prev.revenue,
        orders: prev.orders,
        mer: prev.spend > 0 ? prev.revenue / prev.spend : null,
        cpa: prev.orders > 0 ? prev.spend / prev.orders : null,
      };
    }

    if (portfolioOverviews.length === 0) return null;
    let spend = 0;
    let revenue = 0;
    let orders = 0;
    for (const overview of portfolioOverviews) {
      spend += overview.previousTotals.spend;
      revenue += overview.previousTotals.revenue;
      orders += overview.previousTotals.orders;
    }
    return {
      spend,
      revenue,
      orders,
      mer: spend > 0 ? revenue / spend : null,
      cpa: orders > 0 ? spend / orders : null,
    };
  }, [isSingleClient, singleOverview, portfolioOverviews]);

  const summary = useMemo(() => {
    if (trendData.length === 0) return null;
    const days = trendData.length;
    const totalClicks = trendData.reduce((acc, d) => acc + d.clicks, 0);
    const totalConversions = trendData.reduce((acc, d) => acc + d.conversions, 0);
    const daysWithRoas = trendData.filter((d): d is TrendRow & { roas: number } => d.roas !== null);
    const best = daysWithRoas.length > 0 ? daysWithRoas.reduce((a, d) => (d.roas > a.roas ? d : a)) : null;
    const worst = daysWithRoas.length > 0 ? daysWithRoas.reduce((a, d) => (d.roas < a.roas ? d : a)) : null;
    return {
      avgSpend: totals.spend / days,
      avgRevenue: totals.revenue / days,
      best,
      worst,
      totalClicks,
      totalConversions,
    };
  }, [trendData, totals]);

  const clientBreakdown = useMemo<ClientBreakdownRow[]>(() => {
    if (isSingleClient || portfolioOverviews.length === 0) return [];
    const portfolioRevenue = portfolioOverviews.reduce((acc, o) => acc + o.totals.revenue, 0);
    return portfolioOverviews
      .map((overview) => {
        const matched = clients.find((c) => c.id === overview.clientId);
        const spend = overview.totals.spend;
        const revenue = overview.totals.revenue;
        return {
          id: overview.clientId,
          name: matched?.name ?? overview.clientId,
          revenue,
          mer: spend > 0 ? revenue / spend : null,
          share: portfolioRevenue > 0 ? (revenue / portfolioRevenue) * 100 : 0,
          noData: spend === 0 && revenue === 0,
        };
      })
      .sort((a, b) => {
        if (a.noData !== b.noData) return a.noData ? 1 : -1;
        return b.revenue - a.revenue;
      });
  }, [isSingleClient, portfolioOverviews, clients]);

  const mixedCurrency = useMemo(() => {
    if (isSingleClient) return Boolean(singleOverview?.mixedCurrency);
    const currencies = new Set(
      portfolioOverviews.map((o) => o.currency).filter((currency): currency is string => Boolean(currency)),
    );
    return currencies.size > 1 || portfolioOverviews.some((o) => o.mixedCurrency);
  }, [isSingleClient, singleOverview, portfolioOverviews]);

  const rangeDays = RANGE_DAYS[rangePreset];
  const selectedClient = clients.find((c) => c.id === selectedClientId);
  const scopeLabel = isSingleClient ? (selectedClient?.name ?? 'this client') : 'the whole portfolio';
  const hasData = trendData.length > 0;

  const updateSearch = (changes: { range?: DateRangePreset; client?: string }) => {
    const params = new URLSearchParams(window.location.search);
    if (changes.range !== undefined) {
      if (changes.range === '30d') {
        params.delete('range');
      } else {
        params.set('range', changes.range);
      }
    }
    if (changes.client !== undefined) {
      if (changes.client === 'all') {
        params.delete('client');
      } else {
        params.set('client', changes.client);
      }
    }
    const qs = params.toString();
    replaceNavigate(`${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const retry = () => {
    if (isSingleClient) {
      void refetchSingle();
      return;
    }
    if (clientsError) {
      void refetchClients();
      return;
    }
    setPortfolioState((prev) => ({ ...prev, loading: true, error: null }));
    setReloadKey((key) => key + 1);
  };

  const header = (
    <PageHeader
      title="Trends"
      description={`Last ${rangeDays} days for ${scopeLabel}. Changes compare with the previous period.`}
      actions={
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex min-w-0 max-w-full items-center gap-2">
            <label htmlFor="trends-scope" className="text-xs font-medium text-muted-foreground">Scope</label>
            <Select
              id="trends-scope"
              className="h-9 w-44 max-w-full truncate py-0 leading-5 sm:w-52"
              value={selectedClientId}
              onChange={(e) => updateSearch({ client: e.target.value })}
            >
              <option value="all">Portfolio total (all clients)</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              {isSingleClient && !clientsLoading && !selectedClient && (
                <option value={selectedClientId}>Client unavailable</option>
              )}
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">Range</span>
            <Segmented
              label="Date range"
              value={rangePreset}
              onChange={(range) => updateSearch({ range })}
              options={[
                { value: '7d', label: '7D' },
                { value: '30d', label: '30D' },
                { value: '90d', label: '90D' },
              ]}
            />
          </div>
        </div>
      }
    />
  );

  if (queryError && !hasData) {
    return (
      <Page>
        {header}
        <Section title="Trends unavailable">
          <p role="alert" className="text-sm text-destructive">
            {queryError.message}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {import.meta.env.DEV
              ? 'Ensure the API server is running on port 4000, then try again.'
              : 'Try again. If the problem continues, contact your administrator.'}
          </p>
          <Button variant="outline" size="sm" className="mt-3" onClick={retry}>
            Try again
          </Button>
        </Section>
      </Page>
    );
  }

  const legend = [
    { key: barMetric, label: BAR_LABEL[barMetric], kind: 'bar' as const, color: 'var(--chart-muted)' },
    { key: lineMetric, label: LINE_LABEL[lineMetric], kind: 'line' as const, color: 'var(--accent-blue)' },
    { key: 'roas', label: 'MER (right axis)', kind: 'dashed' as const, color: 'var(--foreground)' },
  ];

  return (
    <Page className="lg:flex-none">
      {header}

      {queryError && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {queryError.message}
        </div>
      )}

      {(isMock || mixedCurrency) && (
        <div className="flex flex-wrap items-center gap-2">
          {isMock && <Badge variant="warning">Sample data</Badge>}
          {mixedCurrency && (
            <div
              role="alert"
              className="flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1 text-xs text-warning"
            >
              <AlertCircle className="size-3.5 shrink-0" />
              <span>Multiple currencies detected. Figures are summed without currency conversion.</span>
            </div>
          )}
        </div>
      )}

      <StatStrip
        items={[
          {
            label: 'Ad spend',
            value: hasData ? formatCurrency(totals.spend) : '—',
            hint: hasData && (
              <Delta delta={calcDelta(totals.spend, previousTotals?.spend)} type="neutral" />
            ),
          },
          {
            label: 'Revenue',
            value: hasData ? formatCurrency(totals.revenue) : '—',
            hint: hasData && (
              <Delta delta={calcDelta(totals.revenue, previousTotals?.revenue)} />
            ),
          },
          {
            label: 'MER (blended ROAS)',
            value: hasData && totals.mer != null ? `${totals.mer.toFixed(2)}x` : '—',
            hint: hasData && (
              <Delta delta={calcDelta(totals.mer, previousTotals?.mer)} />
            ),
          },
          {
            label: 'Blended CPA',
            value: hasData && totals.cpa != null ? formatCurrency(totals.cpa, 2) : '—',
            hint: hasData && (
              <Delta delta={calcDelta(totals.cpa, previousTotals?.cpa)} type="inverse" />
            ),
          },
          {
            label: 'Orders',
            value: hasData ? totals.orders.toLocaleString() : '—',
            hint: hasData && (
              <Delta delta={calcDelta(totals.orders, previousTotals?.orders)} />
            ),
          },
        ]}
      />

      <PageBody
        className="lg:flex-none lg:grid-rows-none lg:items-start"
        aside={
          <>
            <Section title="Period summary">
              {isLoading && !summary ? (
                <div className="space-y-2 py-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              ) : summary ? (
                <div className="divide-y">
                  <DefRow label="Avg daily spend" value={formatCurrency(summary.avgSpend, 2)} />
                  <DefRow label="Avg daily revenue" value={formatCurrency(summary.avgRevenue, 2)} />
                  <DefRow
                    label="Best day"
                    value={summary.best ? `${summary.best.label} · ${summary.best.roas!.toFixed(2)}x` : '—'}
                  />
                  <DefRow
                    label="Worst day"
                    value={summary.worst ? `${summary.worst.label} · ${summary.worst.roas!.toFixed(2)}x` : '—'}
                  />
                  <DefRow label="Total clicks" value={summary.totalClicks.toLocaleString()} />
                  <DefRow
                    label="Meta-reported conversions"
                    value={formatConversions(summary.totalConversions)}
                  />
                  <DefRow
                    label="Blended CPA"
                    value={totals.cpa != null ? formatCurrency(totals.cpa, 2) : '—'}
                  />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No observations for this selection.</p>
              )}
            </Section>

            {isSingleClient && selectedClient ? (
              <Section title="Client">
                <Link
                  href={ROUTES.clientDetail(selectedClientId)}
                  className="inline-flex items-center gap-1 text-sm text-accent-blue underline-offset-4 hover:underline"
                >
                  Open client
                  <ChevronRight aria-hidden className="size-3.5" />
                </Link>
              </Section>
            ) : !isSingleClient && (
              <Section
                title="Clients"
                description="Revenue share and MER by client."
                action={
                  <Link href={ROUTES.clients} className="text-sm text-muted-foreground transition-colors hover:text-foreground">
                    View all
                  </Link>
                }
              >
                {isLoading && clientBreakdown.length === 0 ? (
                  <div className="space-y-2 py-2">
                    <Skeleton className="h-6 w-full" />
                    <Skeleton className="h-6 w-full" />
                    <Skeleton className="h-6 w-full" />
                  </div>
                ) : clientBreakdown.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No client data for this selection.</p>
                ) : (
                  <ul className="space-y-3">
                    {clientBreakdown.map((row) => (
                      <li key={row.id} className="min-w-0">
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <Link
                            href={ROUTES.clientDetail(row.id)}
                            className="min-w-0 truncate transition-colors hover:text-accent-blue"
                          >
                            {row.name}
                          </Link>
                          <span className="shrink-0 font-medium tabular-nums">
                            {row.noData ? '—' : formatCurrency(row.revenue)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1 rounded-full bg-border/70">
                          {row.share > 0 && (
                            <div
                              className="h-full rounded-full bg-primary/55"
                              style={{ width: `${Math.max(2, row.share)}%` }}
                            />
                          )}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {row.noData
                            ? 'No data in this period'
                            : `${row.share.toFixed(0)}% of revenue · MER ${row.mer != null ? `${row.mer.toFixed(2)}x` : '—'}`}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            )}
          </>
        }
      >
        <Section title="Daily trend" description="MER is Shopify revenue divided by Meta ad spend.">
          {hasData && (
            <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-7 shrink-0 text-xs font-medium text-muted-foreground">Line</span>
                <Segmented
                  label="Line metric"
                  value={lineMetric}
                  onChange={setLineMetric}
                  compact
                  options={[
                    { value: 'revenue', label: LINE_LABEL.revenue },
                    { value: 'conversionValue', label: LINE_LABEL.conversionValue },
                  ]}
                />
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-7 shrink-0 text-xs font-medium text-muted-foreground">Bars</span>
                <Segmented
                  label="Bar metric"
                  value={barMetric}
                  onChange={setBarMetric}
                  compact
                  options={[
                    { value: 'spend', label: BAR_TOGGLE_LABEL.spend },
                    { value: 'cpa', label: BAR_TOGGLE_LABEL.cpa },
                    { value: 'clicks', label: BAR_TOGGLE_LABEL.clicks },
                  ]}
                />
              </div>
            </div>
          )}
          {isLoading && !hasData ? (
            <div aria-busy="true" aria-label="Loading daily trend" className="py-2">
              <Skeleton className="h-56 w-full lg:h-60 2xl:h-72" />
            </div>
          ) : !hasData ? (
            <EmptyState
              title="No daily data"
              description={`No performance data for ${scopeLabel} in the last ${rangeDays} days.`}
            />
          ) : (
            <div>
              <div className="h-56 w-full lg:h-60 2xl:h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={trendData}
                    margin={{ top: 10, right: 0, left: 0, bottom: 0 }}
                    barCategoryGap="25%"
                  >
                    <CartesianGrid stroke="var(--border)" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={axisTick}
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                    />
                    <YAxis
                      yAxisId="left"
                      tick={axisTick}
                      tickLine={false}
                      axisLine={false}
                      width={44}
                      tickFormatter={(v) => (barMetric === 'clicks' ? compactNumber(Number(v)) : `$${compactNumber(Number(v))}`)}
                    />
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={axisTick}
                      tickLine={false}
                      axisLine={false}
                      width={34}
                      tickFormatter={(v) => `${compactNumber(Number(v))}x`}
                    />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: 'var(--muted)', fillOpacity: 0.4 }} />
                    <Bar
                      yAxisId="left"
                      dataKey={barMetric}
                      name={BAR_LABEL[barMetric]}
                      fill="var(--chart-muted)"
                      radius={[2, 2, 0, 0]}
                      maxBarSize={40}
                    />
                    <Line
                      yAxisId="left"
                      type="monotone"
                      dataKey={lineMetric}
                      name={LINE_LABEL[lineMetric]}
                      stroke="var(--accent-blue)"
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 3 }}
                    />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="roas"
                      name="MER (right axis)"
                      stroke="var(--foreground)"
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      dot={false}
                      activeDot={{ r: 3 }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {legend.map((item) => (
                  <span key={item.key} className="inline-flex items-center gap-1.5">
                    <Swatch kind={item.kind} color={item.color} />
                    {item.label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </Section>

        {hasData && (
          <Section title="Daily performance">
            <Table aria-label="Daily performance, most recent date first" className="text-xs [&_td]:px-2 [&_td]:py-2 [&_th]:h-9 [&_th]:px-2">
              <TableHeader>
                <TableRow>
                  <TableHead className="sticky left-0 bg-background">Date</TableHead>
                  <TableHead className="text-right">Meta spend</TableHead>
                  <TableHead className="text-right">Shopify revenue</TableHead>
                  <TableHead className="text-right">MER</TableHead>
                  <TableHead className="text-right">Meta-reported ROAS</TableHead>
                  <TableHead className="text-right">CPA</TableHead>
                  <TableHead className="text-right">Clicks</TableHead>
                  <TableHead className="text-right">Conversions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...trendData].reverse().map((d) => (
                  <TableRow key={d.date}>
                    <TableCell className="sticky left-0 whitespace-nowrap bg-background font-medium">{d.label}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatCurrency(d.spend, 2)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(d.revenue, 2)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.roas != null ? `${d.roas.toFixed(2)}x` : '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.metaRoas != null ? `${d.metaRoas.toFixed(2)}x` : '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.cpa != null ? formatCurrency(d.cpa, 2) : '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.clicks.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatConversions(d.conversions)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>
        )}
      </PageBody>
    </Page>
  );
}
