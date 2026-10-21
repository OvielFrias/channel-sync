import { useEffect, useMemo, useState } from 'react';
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
import { cn, formatCurrency } from '@/lib/utils';
import { Page, PageBody } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { BarList } from '@/components/ui/bar-list';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { computeDateRange, type DateRangePreset } from '@/lib/date-range';

type LineMetric = 'revenue' | 'conversionValue';
type BarMetric = 'spend' | 'clicks' | 'cpa';

const LINE_LABEL: Record<LineMetric, string> = {
  revenue: 'Shopify revenue',
  conversionValue: 'Meta revenue',
};

const BAR_LABEL: Record<BarMetric, string> = {
  spend: 'Meta ad spend',
  clicks: 'Ad clicks',
  cpa: 'Cost per acquisition',
};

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

// Spend-like metrics plot as grey bars; there are no coloured duplications between axes.
// ROAS is always the dashed foreground line on the right axis.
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
              kind={entry.dataKey === 'roas' ? 'dashed' : 'line'}
              color={entry.color}
            />
            <span className="text-muted-foreground">{entry.name}</span>
            <span className="ml-auto pl-3 font-mono tabular-nums">{formatValue(entry.dataKey, entry.value)}</span>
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
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div role="group" className="inline-flex h-8 items-center rounded-md border p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-7 rounded-sm px-2.5 text-sm transition-colors hover:text-foreground',
            value === option.value ? 'font-medium text-foreground' : 'text-muted-foreground',
            option.value === value && 'bg-muted',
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
      <span className="min-w-0 truncate text-right font-mono text-sm tabular-nums">{value}</span>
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

export function TrendsView() {
  const [selectedClientId, setSelectedClientId] = useState<string>('all');
  const [rangePreset, setRangePreset] = useState<DateRangePreset>('30d');
  const [lineMetric, setLineMetric] = useState<LineMetric>('revenue');
  const [barMetric, setBarMetric] = useState<BarMetric>('spend');

  const { from, to } = useMemo(() => computeDateRange(rangePreset), [rangePreset]);

  const client = useApolloClient();

  const { organizationId, loading: organizationLoading } = useOrganization();
  const { data: clientsData, loading: clientsLoading, error: clientsError } = useQuery<{ clients: Client[] }>(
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

  const portfolioKey = isSingleClient ? '' : `${from}:${to}:${clients.map((c) => c.id).sort().join(',')}`;

  useEffect(() => {
    if (isSingleClient || clientsLoading || clients.length === 0) {
      return;
    }

    let cancelled = false;

    Promise.all(
      clients.map((c) =>
        client.query<{ clientOverview: ClientOverview }>({
          query: GET_CLIENT_OVERVIEW,
          variables: { clientId: c.id, from, to },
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
  }, [isSingleClient, clients, clientsLoading, from, to, client, portfolioKey]);

  const isPortfolioStale = !isSingleClient && !clientsLoading && clients.length > 0 && portfolioState.key !== portfolioKey;
  const portfolioLoading = (!isSingleClient && (isPortfolioStale || portfolioState.loading)) || false;
  const portfolioError = (!isSingleClient && !isPortfolioStale) ? portfolioState.error : null;
  const portfolioOverviews = useMemo(() => (!isSingleClient && !isPortfolioStale) ? portfolioState.overviews : [], [isSingleClient, isPortfolioStale, portfolioState.overviews]);

  const isLoading = clientsLoading || (isSingleClient ? singleLoading : portfolioLoading);
  const queryError = clientsError || (isSingleClient ? singleError : portfolioError);

  const { trendData, isMock } = useMemo(() => {
    if (isSingleClient) {
      if (!singleOverviewData?.clientOverview) {
        return { trendData: [] as TrendRow[], isMock: false };
      }
      const overview = singleOverviewData.clientOverview;
      return {
        trendData: buildTrendRows(overview.days),
        isMock: overview.isMock,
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
  }, [isSingleClient, singleOverviewData, portfolioOverviews]);

  const totals = useMemo(() => {
    const totalSpend = trendData.reduce((acc, d) => acc + d.spend, 0);
    const totalRev = trendData.reduce((acc, d) => acc + d.revenue, 0);
    const avgRoas = totalSpend > 0 ? totalRev / totalSpend : null;
    return { totalSpend, totalRev, avgRoas };
  }, [trendData]);

  const summary = useMemo(() => {
    if (trendData.length === 0) return null;
    const days = trendData.length;
    const totalClicks = trendData.reduce((acc, d) => acc + d.clicks, 0);
    const totalConversions = trendData.reduce((acc, d) => acc + d.conversions, 0);
    const totalOrders = trendData.reduce((acc, d) => acc + d.orders, 0);
    const daysWithRoas = trendData.filter((d): d is TrendRow & { roas: number } => d.roas !== null);
    const best = daysWithRoas.length > 0 ? daysWithRoas.reduce((a, d) => (d.roas > a.roas ? d : a)) : null;
    const worst = daysWithRoas.length > 0 ? daysWithRoas.reduce((a, d) => (d.roas < a.roas ? d : a)) : null;
    return {
      days,
      avgSpend: totals.totalSpend / days,
      avgRevenue: totals.totalRev / days,
      best,
      worst,
      totalClicks,
      totalConversions,
      blendedCpa: totalOrders > 0 ? totals.totalSpend / totalOrders : null,
    };
  }, [trendData, totals]);

  const legend = [
    { key: barMetric, label: BAR_LABEL[barMetric], kind: 'bar' as const, color: 'var(--chart-muted)' },
    { key: lineMetric, label: LINE_LABEL[lineMetric], kind: 'line' as const, color: 'var(--accent-blue)' },
    { key: 'roas', label: 'MER (blended ROAS) (right axis)', kind: 'dashed' as const, color: 'var(--foreground)' },
  ];

  return (
    <Page>
      <PageHeader
        title="Trends"
        description="Day-by-day performance for a client or the whole portfolio."
        actions={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {isMock && <Badge variant="warning">Sample data</Badge>}
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Scope</span>
              <Select
                id="trends-scope"
                aria-label="Scope"
                className="h-8 w-56 truncate py-0 leading-5"
                value={selectedClientId}
                onChange={(e) => setSelectedClientId(e.target.value)}
              >
                <option value="all">Portfolio total (all clients)</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Range</span>
              <Segmented
                value={rangePreset}
                onChange={setRangePreset}
                options={[
                  { value: '7d', label: '7D' },
                  { value: '30d', label: '30D' },
                  { value: '90d', label: '90D' },
                ]}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Line</span>
              <Segmented
                value={lineMetric}
                onChange={setLineMetric}
                options={[
                  { value: 'revenue', label: 'Revenue' },
                  { value: 'conversionValue', label: 'Meta revenue' },
                ]}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Bars</span>
              <Segmented
                value={barMetric}
                onChange={setBarMetric}
                options={[
                  { value: 'spend', label: 'Spend' },
                  { value: 'cpa', label: 'CPA' },
                  { value: 'clicks', label: 'Clicks' },
                ]}
              />
            </div>
          </div>
        }
      />

      {queryError && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {queryError.message}
        </div>
      )}

      <StatStrip
        items={[
          { label: 'Ad spend', value: formatCurrency(totals.totalSpend) },
          { label: 'Shopify revenue', value: formatCurrency(totals.totalRev) },
          { label: 'MER (blended ROAS)', value: totals.avgRoas != null ? `${totals.avgRoas.toFixed(2)}x` : '—' },
        ]}
      />

      <PageBody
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
                  <DefRow label="Days" value={String(summary.days)} />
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
                  <DefRow label="Total conversions" value={summary.totalConversions.toLocaleString()} />
                  <DefRow
                    label="Blended CPA"
                    value={summary.blendedCpa != null ? formatCurrency(summary.blendedCpa, 2) : '—'}
                  />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No observations for this selection.</p>
              )}
            </Section>

            <Section title="Revenue by day" fill>
              {isLoading && trendData.length === 0 ? (
                <div className="space-y-2 py-2">
                  <Skeleton className="h-6 w-full" />
                  <Skeleton className="h-6 w-full" />
                  <Skeleton className="h-6 w-full" />
                </div>
              ) : trendData.length === 0 ? (
                <p className="text-sm text-muted-foreground">No daily revenue for this selection.</p>
              ) : (
                <BarList
                  items={[...trendData].reverse().map((d) => ({
                    key: d.date,
                    label: d.label,
                    value: d.revenue,
                    display: formatCurrency(d.revenue, 2),
                    hint: d.roas != null ? `MER ${d.roas.toFixed(2)}x` : 'MER —',
                  }))}
                />
              )}
            </Section>
          </>
        }
      >
        <Section title={`${LINE_LABEL[lineMetric]} vs ${BAR_LABEL[barMetric]}`}>
          {isLoading && trendData.length === 0 ? (
            <div className="space-y-3 py-6">
              <Skeleton className="h-48 w-full" />
            </div>
          ) : trendData.length === 0 ? (
            <EmptyState
              title="No trend data"
              description="No overview data available for this selection."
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
                      name="MER (blended ROAS) (right axis)"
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

        <Section title="Daily" fill>
          {isLoading && trendData.length === 0 ? (
            <div className="space-y-2 py-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : trendData.length === 0 ? (
            <EmptyState title="No observations" description="There is no daily data for this selection yet." />
          ) : (
            <Table className="text-xs [&_td]:px-2 [&_td]:py-1.5 [&_th]:h-8 [&_th]:px-2">
              <TableHeader className="sticky top-0 bg-background">
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Meta spend</TableHead>
                  <TableHead className="text-right">Shopify rev</TableHead>
                  <TableHead className="text-right">MER</TableHead>
                  <TableHead className="text-right">Meta ROAS</TableHead>
                  <TableHead className="text-right">CPA</TableHead>
                  <TableHead className="text-right">Clicks</TableHead>
                  <TableHead className="text-right">Conversions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {trendData.map((d) => (
                  <TableRow key={d.date}>
                    <TableCell className="whitespace-nowrap font-medium">{d.label}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                      {formatCurrency(d.spend, 2)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatCurrency(d.revenue, 2)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {d.roas != null ? `${d.roas.toFixed(2)}x` : '—'}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {d.metaRoas != null ? `${d.metaRoas.toFixed(2)}x` : '—'}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {d.cpa != null ? formatCurrency(d.cpa, 2) : '—'}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {d.clicks.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {d.conversions.toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>
      </PageBody>
    </Page>
  );
}
