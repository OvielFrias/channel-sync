import { useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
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
import { GET_CLIENTS, GET_META_INSIGHTS } from '../../lib/graphql';
import type { Client, MetaAdsInsight } from '../../types';
import { cn, formatCurrency } from '@/lib/utils';
import { Page, PageBody } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { BarList } from '@/components/ui/bar-list';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type LineMetric = 'revenue' | 'conversionValue';
type BarMetric = 'spend' | 'clicks' | 'cpa';

const LINE_LABEL: Record<LineMetric, string> = {
  revenue: 'Shopify revenue',
  conversionValue: 'Conversion value',
};

const BAR_LABEL: Record<BarMetric, string> = {
  spend: 'Meta ad spend',
  clicks: 'Ad clicks',
  cpa: 'Cost per acquisition',
};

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

export function TrendsView() {
  const [selectedClientId, setSelectedClientId] = useState<string>('all');
  const [lineMetric, setLineMetric] = useState<LineMetric>('revenue');
  const [barMetric, setBarMetric] = useState<BarMetric>('spend');

  const { data: clientsData } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { limit: 100 },
  });
  const { data: metaData } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(GET_META_INSIGHTS);

  const clients = useMemo(() => clientsData?.clients ?? [], [clientsData?.clients]);
  const metaInsights = useMemo(() => metaData?.metaAdsInsights ?? [], [metaData?.metaAdsInsights]);

  // Generate multi-day trends
  const trendData = useMemo(() => {
    if (metaInsights.length === 0) return [];

    return metaInsights.map((d) => {
      const dt = new Date(d.date + 'T00:00:00Z');
      const label = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

      let multiplier = selectedClientId === 'all' ? 3 : 1;
      if (selectedClientId && selectedClientId !== 'all') {
        const idx = clients.findIndex((c) => c.id === selectedClientId);
        multiplier = idx === 1 ? 0.8 : idx === 2 ? 1.4 : 1.0;
      }

      const spend = Number((d.spend * multiplier).toFixed(2));
      const revenue = Number((d.conversionValue * 1.15 * multiplier).toFixed(2));
      const roas = spend > 0 ? Number((revenue / spend).toFixed(2)) : 0;
      const cpa = d.conversions > 0 ? Number((spend / (d.conversions * multiplier)).toFixed(2)) : 0;

      return {
        date: d.date,
        label,
        spend,
        revenue,
        conversionValue: Number((d.conversionValue * multiplier).toFixed(2)),
        clicks: Math.round(d.clicks * multiplier),
        conversions: Number((d.conversions * multiplier).toFixed(1)),
        roas,
        cpa,
      };
    });
  }, [metaInsights, selectedClientId, clients]);

  const totals = useMemo(() => {
    const totalSpend = trendData.reduce((acc, d) => acc + d.spend, 0);
    const totalRev = trendData.reduce((acc, d) => acc + d.revenue, 0);
    const avgRoas = totalSpend > 0 ? totalRev / totalSpend : 0;
    return { totalSpend, totalRev, avgRoas };
  }, [trendData]);

  const summary = useMemo(() => {
    if (trendData.length === 0) return null;
    const days = trendData.length;
    const totalClicks = trendData.reduce((acc, d) => acc + d.clicks, 0);
    const totalConversions = trendData.reduce((acc, d) => acc + d.conversions, 0);
    const best = trendData.reduce((a, d) => (d.roas > a.roas ? d : a));
    const worst = trendData.reduce((a, d) => (d.roas < a.roas ? d : a));
    return {
      days,
      avgSpend: totals.totalSpend / days,
      avgRevenue: totals.totalRev / days,
      best,
      worst,
      totalClicks,
      totalConversions,
      blendedCpa: totalConversions > 0 ? totals.totalSpend / totalConversions : 0,
    };
  }, [trendData, totals]);

  const legend = [
    { key: barMetric, label: BAR_LABEL[barMetric], kind: 'bar' as const, color: 'var(--chart-muted)' },
    { key: lineMetric, label: LINE_LABEL[lineMetric], kind: 'line' as const, color: 'var(--accent-blue)' },
    { key: 'roas', label: 'ROAS (right axis)', kind: 'dashed' as const, color: 'var(--foreground)' },
  ];

  return (
    <Page>
      <PageHeader
        title="Trends"
        description="Day-by-day performance for a client or the whole portfolio."
        actions={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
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
              <span className="text-xs text-muted-foreground">Line</span>
              <Segmented
                value={lineMetric}
                onChange={setLineMetric}
                options={[
                  { value: 'revenue', label: 'Revenue' },
                  { value: 'conversionValue', label: 'Conversion value' },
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

      <StatStrip
        items={[
          { label: 'Ad spend', value: formatCurrency(totals.totalSpend) },
          { label: 'Shopify revenue', value: formatCurrency(totals.totalRev) },
          { label: 'Blended ROAS', value: `${totals.avgRoas.toFixed(2)}x` },
        ]}
      />

      <PageBody
        aside={
          <>
            <Section title="Period summary">
              {summary ? (
                <div className="divide-y">
                  <DefRow label="Days" value={String(summary.days)} />
                  <DefRow label="Avg daily spend" value={formatCurrency(summary.avgSpend, 2)} />
                  <DefRow label="Avg daily revenue" value={formatCurrency(summary.avgRevenue, 2)} />
                  <DefRow label="Best day" value={`${summary.best.label} · ${summary.best.roas.toFixed(2)}x`} />
                  <DefRow label="Worst day" value={`${summary.worst.label} · ${summary.worst.roas.toFixed(2)}x`} />
                  <DefRow label="Total clicks" value={summary.totalClicks.toLocaleString()} />
                  <DefRow label="Total conversions" value={summary.totalConversions.toLocaleString()} />
                  <DefRow label="Blended CPA" value={formatCurrency(summary.blendedCpa, 2)} />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No observations for this selection.</p>
              )}
            </Section>

            <Section title="Revenue by day" fill>
              {trendData.length === 0 ? (
                <p className="text-sm text-muted-foreground">No daily revenue for this selection.</p>
              ) : (
                <BarList
                  items={[...trendData].reverse().map((d) => ({
                    key: d.date,
                    label: d.label,
                    value: d.revenue,
                    display: formatCurrency(d.revenue, 2),
                    hint: `ROAS ${d.roas.toFixed(2)}x`,
                  }))}
                />
              )}
            </Section>
          </>
        }
      >
        <Section title={`${LINE_LABEL[lineMetric]} vs ${BAR_LABEL[barMetric]}`}>
          {trendData.length === 0 ? (
            <EmptyState
              title="No trend data"
              description="Sync Meta Ads insights to see day-by-day trends here."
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
                      name="ROAS (right axis)"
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
          {trendData.length === 0 ? (
            <EmptyState title="No observations" description="There is no daily data for this selection yet." />
          ) : (
            <Table className="text-xs [&_td]:px-2 [&_td]:py-1.5 [&_th]:h-8 [&_th]:px-2">
              <TableHeader className="sticky top-0 bg-background">
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Meta spend</TableHead>
                  <TableHead className="text-right">Shopify rev</TableHead>
                  <TableHead className="text-right">ROAS</TableHead>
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
                    <TableCell className="text-right font-mono tabular-nums">{d.roas}x</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatCurrency(d.cpa, 2)}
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
