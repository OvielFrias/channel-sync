import {
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
  ReferenceArea,
  ReferenceLine,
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

export interface ChartNoteMarker {
  id: string;
  startDate: string;
  endDate?: string | null;
  title: string;
  type?: string;
  body?: string;
}

export interface TrendOverlayChartProps {
  data: DailyPoint[];
  /** Name of the line series; the Ads tab plots Meta-reported conversion value, not Shopify revenue. */
  revenueLabel?: string;
  roasLabel?: string;
  notes?: ChartNoteMarker[];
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
  revenueLabel = 'Shopify revenue',
  roasLabel = 'ROAS',
}: {
  active?: boolean;
  payload?: Array<{ payload?: DailyPoint }>;
  revenueLabel?: string;
  roasLabel?: string;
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
          <span className="tabular-nums">{money(item.spend)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <LegendSwatch series="revenue" />
            {revenueLabel}
          </span>
          <span className="tabular-nums">{money(item.revenue)}</span>
        </div>
        {item.roas > 0 && (
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <LegendSwatch series="roas" />
              {roasLabel}
            </span>
            <span className="tabular-nums">{roas}x</span>
          </div>
        )}
      </div>
    </div>
  );
}

/** Standard plot height for every chart in the app. */
const CHART_HEIGHT = 'h-56 lg:h-60 2xl:h-72';

/**
 * Spend bars (grey) + revenue line (accent blue) + dashed ROAS/MER line on a right
 * axis. Bare chart — no card or border; callers place it inside a Section.
 */
export function TrendOverlayChart({
  data,
  revenueLabel = 'Shopify revenue',
  roasLabel = 'ROAS',
  notes,
}: TrendOverlayChartProps) {
  const hasRoas = data.some((d) => d.roas > 0);

  // Map notes to chart data bounds
  const notesInRange = (notes ?? []).flatMap((note) => {
    if (data.length === 0) return [];
    const firstDate = data[0].date;
    const lastDate = data[data.length - 1].date;
    const startYmd = note.startDate.slice(0, 10);
    const endYmd = note.endDate ? note.endDate.slice(0, 10) : startYmd;

    // Skip notes entirely outside range
    if (startYmd > lastDate || endYmd < firstDate) return [];

    // Find closest or matching data points
    let startPoint = data.find((d) => d.date >= startYmd);
    if (!startPoint || startYmd < firstDate) startPoint = data[0];

    let endPoint = [...data].reverse().find((d) => d.date <= endYmd);
    if (!endPoint || endYmd > lastDate) endPoint = data[data.length - 1];

    return [{ ...note, startPoint, endPoint }];
  });

  if (data.length === 0) {
    return (
      <div
        className={`flex ${CHART_HEIGHT} items-center justify-center text-sm text-muted-foreground`}
      >
        No performance data available for this range.
      </div>
    );
  }

  return (
    <div>
      <div className={`w-full ${CHART_HEIGHT}`}>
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
            <Tooltip content={<ChartTooltip revenueLabel={revenueLabel} roasLabel={roasLabel} />} cursor={{ stroke: 'var(--border)' }} />

            {notesInRange.map((note) => {
              const isSpan = note.startPoint.label !== note.endPoint.label;
              if (isSpan) {
                return (
                  <ReferenceArea
                    key={note.id}
                    yAxisId="amount"
                    x1={note.startPoint.label}
                    x2={note.endPoint.label}
                    fill="var(--accent-blue)"
                    fillOpacity={0.12}
                    stroke="var(--accent-blue)"
                    strokeOpacity={0.4}
                    strokeDasharray="2 2"
                  >
                    <title>{note.title}{note.body ? `: ${note.body}` : ''}</title>
                  </ReferenceArea>
                );
              }
              return (
                <ReferenceLine
                  key={note.id}
                  yAxisId="amount"
                  x={note.startPoint.label}
                  stroke="var(--accent-blue)"
                  strokeDasharray="3 3"
                  strokeWidth={2}
                >
                  <title>{note.title}{note.body ? `: ${note.body}` : ''}</title>
                </ReferenceLine>
              );
            })}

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
              name={revenueLabel}
              stroke="var(--accent-blue)"
              strokeWidth={2}
              dot={false}
            />
            {hasRoas && (
              <Line
                yAxisId="roas"
                type="monotone"
                dataKey="roas"
                name={roasLabel}
                stroke="var(--foreground)"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                dot={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="flex items-center gap-1.5">
            <LegendSwatch series="spend" />
            Meta ad spend
          </span>
          <span className="flex items-center gap-1.5">
            <LegendSwatch series="revenue" />
            {revenueLabel}
          </span>
          {hasRoas && (
            <span className="flex items-center gap-1.5">
              <LegendSwatch series="roas" />
              {roasLabel}
            </span>
          )}
        </div>

        {notesInRange.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="chart-note-markers">
            <span className="text-[11px] text-muted-foreground">Notes:</span>
            {notesInRange.map((n) => (
              <span
                key={n.id}
                data-testid={`note-marker-${n.id}`}
                title={`${n.title}${n.body ? `: ${n.body}` : ''}`}
                className="inline-flex items-center gap-1 rounded bg-accent-blue/10 px-1.5 py-0.5 text-[11px] text-accent-blue border border-accent-blue/20"
              >
                <span className="size-1.5 rounded-full bg-accent-blue" />
                <span className="font-medium">{n.title}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
