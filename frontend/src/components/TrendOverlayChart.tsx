import {
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
} from 'recharts';
import { formatCurrency } from '@/lib/utils';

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

const axisTick = { fill: 'var(--muted-foreground)', fontSize: 12 };
const axisLine = { stroke: 'var(--border)' };

function moneyTick(value: number) {
  return value >= 1000
    ? `$${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`
    : `$${value}`;
}

function money(value: number) {
  return formatCurrency(value, 2);
}

function LegendSwatch({ series }: { series: 'spend' | 'revenue' | 'roas' }) {
  if (series === 'spend') {
    return <span aria-hidden className="size-2 shrink-0 rounded-sm bg-chart-muted" />;
  }
  if (series === 'revenue') {
    return <span aria-hidden className="h-0.5 w-4 shrink-0 rounded-full bg-accent-blue" />;
  }
  return (
    <span
      aria-hidden
      className="h-0 w-4 shrink-0 border-t border-dashed border-foreground"
    />
  );
}

function ChartTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: DailyPoint }>;
}) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload;
  if (!item) return null;
  const roas = item.spend > 0 ? (item.revenue / item.spend).toFixed(2) : '0.00';
  return (
    <div className="rounded-md border bg-popover p-2.5 text-xs text-popover-foreground">
      <p className="mb-1.5 font-medium">{item.date}</p>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <LegendSwatch series="spend" />
            Meta ad spend
          </span>
          <span className="font-mono tabular-nums">{money(item.spend)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <LegendSwatch series="revenue" />
            Shopify revenue
          </span>
          <span className="font-mono tabular-nums">{money(item.revenue)}</span>
        </div>
        {item.roas > 0 && (
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <LegendSwatch series="roas" />
              ROAS
            </span>
            <span className="font-mono tabular-nums">{roas}x</span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Spend bars (grey) + revenue line (accent blue) + dashed ROAS line on a right
 * axis. Bare chart — no card or border; callers place it inside a Section.
 */
export function TrendOverlayChart({ data, clientName }: TrendOverlayChartProps) {
  const hasRoas = data.some((d) => d.roas > 0);

  if (data.length === 0) {
    return (
      <div className="flex h-60 items-center justify-center text-sm text-muted-foreground sm:h-72">
        No performance data available for this range.
      </div>
    );
  }

  return (
    <div>
      {clientName && (
        <p className="mb-3 text-xs text-muted-foreground">
          Meta ad spend vs Shopify revenue &mdash; {clientName}
        </p>
      )}
      <div className="h-60 w-full sm:h-72">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 2, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="label" tick={axisTick} axisLine={axisLine} tickLine={false} />
            <YAxis
              yAxisId="amount"
              width={44}
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={moneyTick}
            />
            {hasRoas && (
              <YAxis
                yAxisId="roas"
                orientation="right"
                width={40}
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                tickFormatter={(value: number) => `${value.toFixed(1)}x`}
              />
            )}
            <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'var(--border)' }} />
            <Bar
              yAxisId="amount"
              dataKey="spend"
              name="Meta ad spend"
              fill="var(--chart-muted)"
              maxBarSize={28}
            />
            <Line
              yAxisId="amount"
              type="monotone"
              dataKey="revenue"
              name="Shopify revenue"
              stroke="var(--accent-blue)"
              strokeWidth={2}
              dot={false}
            />
            {hasRoas && (
              <Line
                yAxisId="roas"
                type="monotone"
                dataKey="roas"
                name="ROAS"
                stroke="var(--foreground)"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                dot={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <LegendSwatch series="spend" />
          Meta ad spend
        </span>
        <span className="flex items-center gap-1.5">
          <LegendSwatch series="revenue" />
          Shopify revenue
        </span>
        {hasRoas && (
          <span className="flex items-center gap-1.5">
            <LegendSwatch series="roas" />
            ROAS
          </span>
        )}
      </div>
    </div>
  );
}
