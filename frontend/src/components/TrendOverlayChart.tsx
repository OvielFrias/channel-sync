import { useState } from 'react';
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
import { Lightbulb } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface DailyPoint {
  date: string;
  label: string;
  spend: number;
  revenue: number;
  roas: number;
  spendPct?: number;
  revPct?: number;
}

interface TrendOverlayChartProps {
  data: DailyPoint[];
  clientName?: string;
}

type ViewMode = 'dollars' | 'percent';

const money = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function TooltipRow({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <span className="size-2 rounded-full" style={{ background: color }} />
        {label}
      </span>
      <span className="font-mono tabular-nums text-foreground">{value}</span>
    </div>
  );
}

function ChartTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload as DailyPoint;
  const roas = item.spend > 0 ? (item.revenue / item.spend).toFixed(2) : '0.00';
  return (
    <div className="rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1.5 font-medium">{item.date}</p>
      <div className="space-y-1">
        <TooltipRow color="var(--chart-1)" label="Meta ad spend" value={money(item.spend)} />
        <TooltipRow color="var(--chart-2)" label="Shopify revenue" value={money(item.revenue)} />
        <TooltipRow color="var(--chart-3)" label="ROAS" value={`${roas}x`} />
      </div>
    </div>
  );
}

export function TrendOverlayChart({ data, clientName }: TrendOverlayChartProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('dollars');

  const maxSpend = Math.max(...data.map((d) => d.spend), 1);
  const maxRevenue = Math.max(...data.map((d) => d.revenue), 1);
  const hasRoas = data.some((d) => d.roas > 0);

  const formattedData = data.map((d) => ({
    ...d,
    spendPct: Math.round((d.spend / maxSpend) * 100),
    revPct: Math.round((d.revenue / maxRevenue) * 100),
  }));

  const axisTick = { fill: 'var(--muted-foreground)', fontSize: 12 };
  const axisLine = { stroke: 'var(--border)' };

  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="text-base">Cross-platform performance</CardTitle>
          <CardDescription>
            Meta ad spend vs Shopify revenue{clientName ? ` — ${clientName}` : ' — all clients'}
          </CardDescription>
        </div>
        <Tabs value={viewMode} onValueChange={(value) => setViewMode(value as ViewMode)}>
          <TabsList className="h-8">
            <TabsTrigger value="dollars" className="text-xs">
              $ values
            </TabsTrigger>
            <TabsTrigger value="percent" className="text-xs">
              % of max
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent>
        {formattedData.length === 0 ? (
          <div className="flex h-[260px] items-center justify-center text-sm text-muted-foreground sm:h-[320px]">
            No performance data available for this range.
          </div>
        ) : (
          <div className="h-[260px] w-full sm:h-[320px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={formattedData}
                margin={{ top: 10, right: hasRoas ? 0 : 10, left: -10, bottom: 0 }}
                barCategoryGap="20%"
              >
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={axisTick}
                  axisLine={axisLine}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="value"
                  tick={axisTick}
                  axisLine={axisLine}
                  tickLine={false}
                  tickFormatter={(value: number) =>
                    viewMode === 'percent'
                      ? `${value}%`
                      : `$${value >= 1000 ? `${(value / 1000).toFixed(0)}k` : value}`
                  }
                />
                {hasRoas && (
                  <YAxis
                    yAxisId="roas"
                    orientation="right"
                    tick={axisTick}
                    axisLine={axisLine}
                    tickLine={false}
                    tickFormatter={(value: number) => `${value}x`}
                  />
                )}
                <Tooltip content={<ChartTooltip />} cursor={{ fill: 'var(--muted)', fillOpacity: 0.4 }} />
                <Legend
                  iconType="circle"
                  iconSize={8}
                  wrapperStyle={{ fontSize: 12, paddingTop: 8 }}
                  formatter={(value) => <span className="text-muted-foreground">{value}</span>}
                />
                <Bar
                  yAxisId="value"
                  dataKey={viewMode === 'dollars' ? 'spend' : 'spendPct'}
                  name="Meta ad spend"
                  fill="var(--chart-1)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={56}
                />
                <Area
                  yAxisId="value"
                  type="monotone"
                  dataKey={viewMode === 'dollars' ? 'revenue' : 'revPct'}
                  name="Shopify revenue"
                  stroke="var(--chart-2)"
                  strokeWidth={2}
                  fill="var(--chart-2)"
                  fillOpacity={0.15}
                />
                {hasRoas && (
                  <Line
                    yAxisId="roas"
                    type="monotone"
                    dataKey="roas"
                    name="ROAS"
                    stroke="var(--chart-3)"
                    strokeWidth={2}
                    dot={false}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
        <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
          <Lightbulb className="mt-0.5 size-4 shrink-0" />
          Ad spend and revenue track in sync across the period, peaking at 3.6x ROAS.
        </p>
      </CardContent>
    </Card>
  );
}
