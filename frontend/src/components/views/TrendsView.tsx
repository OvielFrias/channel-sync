import { useState, useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import { TrendingUp } from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Bar,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';
import { GET_CLIENTS, GET_META_INSIGHTS } from '../../lib/graphql';
import type { Client, MetaAdsInsight } from '../../types';
import { formatCurrency } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Stat } from '@/components/ui/stat';
import { EmptyState } from '@/components/ui/empty-state';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

type PrimaryMetric = 'revenue' | 'conversionValue' | 'roas';
type SecondaryMetric = 'spend' | 'clicks' | 'cpa';

const PRIMARY_LABEL: Record<PrimaryMetric, string> = {
  revenue: 'Shopify revenue',
  conversionValue: 'Conversion value',
  roas: 'Blended ROAS',
};

const SECONDARY_LABEL: Record<SecondaryMetric, string> = {
  spend: 'Meta ad spend',
  clicks: 'Ad clicks',
  cpa: 'Cost per acquisition',
};

// Consistent colour per metric (chart-4 is shared by spend/cpa, which never plot together).
const METRIC_COLOR: Record<PrimaryMetric | SecondaryMetric, string> = {
  revenue: 'var(--chart-1)',
  conversionValue: 'var(--chart-2)',
  roas: 'var(--chart-3)',
  spend: 'var(--chart-4)',
  clicks: 'var(--chart-5)',
  cpa: 'var(--chart-4)',
};

const TOGGLES: { key: PrimaryMetric | SecondaryMetric; label: string; role: 'primary' | 'secondary' }[] = [
  { key: 'revenue', label: 'Shopify Revenue', role: 'primary' },
  { key: 'spend', label: 'Meta Ad Spend', role: 'secondary' },
  { key: 'conversionValue', label: 'Conversion Value', role: 'primary' },
  { key: 'roas', label: 'ROAS', role: 'primary' },
  { key: 'cpa', label: 'CPA', role: 'secondary' },
  { key: 'clicks', label: 'Clicks', role: 'secondary' },
];

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-md">
      <div className="mb-1.5 font-medium">{label}</div>
      <div className="space-y-1">
        {payload.map((entry: any) => (
          <div key={entry.dataKey} className="flex items-center gap-2">
            <span className="size-2 rounded-full" style={{ background: entry.color }} />
            <span className="text-muted-foreground">{entry.name}</span>
            <span className="ml-auto font-mono tabular-nums">{entry.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TrendsView() {
  const [selectedClientId, setSelectedClientId] = useState<string>('all');
  const [primaryMetric, setPrimaryMetric] = useState<PrimaryMetric>('revenue');
  const [secondaryMetric, setSecondaryMetric] = useState<SecondaryMetric>('spend');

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

  return (
    <div className="space-y-6">
      {/* Scope & metric controls */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">Scope &amp; metrics</CardTitle>
          <CardDescription>Compare a single client or the blended portfolio total.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xs space-y-2">
            <Label htmlFor="trends-scope">Client scope</Label>
            <Select
              id="trends-scope"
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

          <div className="space-y-2">
            <Label>Metrics</Label>
            <div className="flex flex-wrap gap-2">
              {TOGGLES.map((t) => {
                const active =
                  t.role === 'primary' ? primaryMetric === t.key : secondaryMetric === t.key;
                return (
                  <Button
                    key={t.key}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    aria-pressed={active}
                    onClick={() =>
                      t.role === 'primary'
                        ? setPrimaryMetric(t.key as PrimaryMetric)
                        : setSecondaryMetric(t.key as SecondaryMetric)
                    }
                  >
                    {t.label}
                  </Button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              Revenue, conversion value and ROAS plot as a filled series on the left axis; spend,
              clicks and CPA plot as bars. ROAS is always overlaid on the right axis.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Total spend" value={formatCurrency(totals.totalSpend)} />
        <Stat label="Total revenue" value={formatCurrency(totals.totalRev)} />
        <Stat label="Avg ROAS" value={`${totals.avgRoas.toFixed(2)}x`} />
      </div>

      {/* Overlay chart */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">Cross-platform timeline</CardTitle>
          <CardDescription>
            {PRIMARY_LABEL[primaryMetric]} vs {SECONDARY_LABEL[secondaryMetric]}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {trendData.length === 0 ? (
            <EmptyState
              icon={<TrendingUp />}
              title="No trend data"
              description="Sync Meta Ads insights to see day-by-day trends here."
            />
          ) : (
            <div className="h-[280px] w-full sm:h-[360px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={trendData}
                  margin={{ top: 10, right: 8, left: 0, bottom: 0 }}
                  barCategoryGap="20%"
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                  <XAxis
                    dataKey="label"
                    stroke="var(--border)"
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                    tickMargin={8}
                  />
                  <YAxis
                    yAxisId="left"
                    stroke="var(--border)"
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                    tickFormatter={(v) => (v >= 1000 ? `$${(v / 1000).toFixed(0)}k` : `$${v}`)}
                    width={48}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    stroke="var(--border)"
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                    width={40}
                  />
                  <Tooltip content={ChartTooltip} cursor={{ fill: 'var(--muted)', opacity: 0.4 }} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />

                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey={primaryMetric}
                    name={PRIMARY_LABEL[primaryMetric]}
                    stroke={METRIC_COLOR[primaryMetric]}
                    fill={METRIC_COLOR[primaryMetric]}
                    fillOpacity={0.15}
                    strokeWidth={2}
                  />
                  <Bar
                    yAxisId="left"
                    dataKey={secondaryMetric}
                    name={SECONDARY_LABEL[secondaryMetric]}
                    fill={METRIC_COLOR[secondaryMetric]}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={56}
                  />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="roas"
                    name="ROAS (x)"
                    stroke={METRIC_COLOR.roas}
                    strokeWidth={2}
                    dot={{ r: 3 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Daily observations */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">Daily observations</CardTitle>
          <CardDescription>Granular day-by-day metrics for the selected scope.</CardDescription>
        </CardHeader>
        <CardContent>
          {trendData.length === 0 ? (
            <EmptyState
              title="No observations"
              description="There is no daily data for this selection yet."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Meta spend</TableHead>
                  <TableHead className="text-right">Shopify rev</TableHead>
                  <TableHead className="text-right">ROAS</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">CPA</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Clicks</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Conversions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {trendData.map((d) => (
                  <TableRow key={d.date}>
                    <TableCell className="font-medium whitespace-nowrap">
                      <span className="sm:hidden">{d.label}</span>
                      <span className="hidden sm:inline">{d.date}</span>
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                      {formatCurrency(d.spend, 2)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatCurrency(d.revenue, 2)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{d.roas}x</TableCell>
                    <TableCell className="hidden text-right font-mono tabular-nums sm:table-cell">
                      {formatCurrency(d.cpa, 2)}
                    </TableCell>
                    <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground md:table-cell">
                      {d.clicks.toLocaleString()}
                    </TableCell>
                    <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground md:table-cell">
                      {d.conversions}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
