import { DropdownMenu } from 'radix-ui';
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, ChevronDown, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn, formatCurrency } from '@/lib/utils';
import {
  CHART_TYPES,
  CHART_TYPE_LABEL,
  availableSeries,
  formatSeriesValue,
  isRatio,
  toggleSeries,
  visibleSeries,
  type ChartType,
  type OverviewChartPrefs,
  type SeriesDef,
  type SeriesUnit,
} from '@/lib/overview-chart';
import type { ClientOverview, OverviewEmailSend } from '@/types';
import type { ChartNoteMarker } from '@/components/TrendOverlayChart';

export interface OverviewChartProps {
  overview: ClientOverview;
  notes?: ChartNoteMarker[];
  prefs: OverviewChartPrefs;
  onPrefsChange: (patch: Partial<OverviewChartPrefs>) => void;
}

type Row = { date: string; emailRevenueDay: number | null; sends: OverviewEmailSend[] } & Record<string, unknown>;

const CHART_HEIGHT = 'h-64 lg:h-72 2xl:h-80';
const axisTick = { fill: 'var(--muted-foreground)', fontSize: 12 };
const menuItem =
  'relative flex cursor-pointer select-none items-center gap-2 rounded-sm py-1.5 pl-7 pr-2 text-xs outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent';
const menuContent = 'z-50 min-w-44 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md';

function shortDate(date: string) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function longDate(date: string) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

function compact(value: number) {
  return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k` : `${Math.round(value * 100) / 100}`;
}

const tickFormat: Record<SeriesUnit, (value: number) => string> = {
  money: value => `$${compact(value)}`,
  unitMoney: value => `$${compact(value)}`,
  multiple: value => `${value.toFixed(1)}x`,
  count: compact,
};

/** Which unit labels the left and right axes; units beyond those two still scale on a hidden axis. */
function axisLayout(units: Set<SeriesUnit>) {
  const left = (['money', 'count', 'multiple', 'unitMoney'] as const).find(unit => units.has(unit));
  const right = (['multiple', 'unitMoney', 'count'] as const).find(unit => units.has(unit) && unit !== left);
  return { left, right };
}

function markFor(def: SeriesDef, chartType: ChartType): 'bar' | 'line' | 'area' {
  // Ratios stay lines in every type: a bar of MER beside dollar bars reads as a dollar amount.
  if (isRatio(def)) return 'line';
  return chartType === 'combo' ? def.combo : chartType;
}

function Swatch({ def, mark }: { def: SeriesDef; mark: 'bar' | 'line' | 'area' }) {
  if (mark !== 'line') {
    return <span aria-hidden className="size-2 shrink-0 rounded-sm" style={{ background: def.color }} />;
  }
  return (
    <span
      aria-hidden
      className={cn('h-0 w-4 shrink-0 border-t-2', def.dash && 'border-dashed')}
      style={{ borderColor: def.lineColor ?? def.color }}
    />
  );
}

export function OverviewChartTooltip({
  active,
  payload,
  series,
  chartType,
  showSends,
}: {
  active?: boolean;
  payload?: Array<{ payload?: Row }>;
  series: SeriesDef[];
  chartType: ChartType;
  showSends: boolean;
}) {
  const row = active ? payload?.[0]?.payload : undefined;
  if (!row) return null;
  const values = series.flatMap(def => {
    const value = row[def.key] as number | null;
    return value == null ? [] : [{ def, value }];
  });
  const showEmailRevenue = showSends && row.emailRevenueDay != null && !series.some(def => def.key === 'emailRevenue');
  return (
    <div className="max-w-64 rounded-md border bg-popover p-2.5 text-xs text-popover-foreground shadow-sm">
      <p className="mb-1.5 font-medium">{longDate(row.date)}</p>
      <div className="space-y-1">
        {values.map(({ def, value }) => (
          <div key={def.key} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Swatch def={def} mark={markFor(def, chartType)} />
              {def.label}
            </span>
            <span className="tabular-nums">{formatSeriesValue(def, value)}</span>
          </div>
        ))}
        {showEmailRevenue && (
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">Email revenue</span>
            <span className="tabular-nums">{formatCurrency(row.emailRevenueDay ?? 0, 2)}</span>
          </div>
        )}
      </div>
      {showSends && row.sends.length > 0 && (
        <div className="mt-2 border-t pt-1.5">
          <p className="flex items-center gap-1 text-muted-foreground">
            <Mail className="size-3" />
            {row.sends.length === 1 ? '1 campaign sent' : `${row.sends.length} campaigns sent`}
          </p>
          <ul className="mt-0.5 space-y-0.5">
            {row.sends.map(send => (
              <li key={send.activityId} className="truncate">{send.name ?? 'Untitled campaign'}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Daily chart for the client Overview: the user picks the series, the chart type and whether
 * email campaign sends are marked. Bare chart with its controls; the caller places it in a Section.
 */
export function OverviewChart({ overview, notes, prefs, onPrefsChange }: OverviewChartProps) {
  const available = availableSeries(overview);
  const series = visibleSeries(prefs, available);
  const hasEmail = overview.hasEmail === true;
  const showSends = hasEmail && prefs.showEmailSends;

  const sendsByDate = new Map<string, OverviewEmailSend[]>();
  for (const send of overview.emailCampaigns ?? []) {
    sendsByDate.set(send.date, [...(sendsByDate.get(send.date) ?? []), send]);
  }
  const rows: Row[] = overview.days.map(day => ({
    date: day.date,
    emailRevenueDay: day.emailRevenue ?? null,
    sends: sendsByDate.get(day.date) ?? [],
    ...Object.fromEntries(series.map(def => [def.key, def.value(day)])),
  }));
  const sendDates = showSends ? rows.filter(row => row.sends.length > 0).map(row => row.date) : [];

  const units = new Set(series.map(def => def.unit));
  const { left, right } = axisLayout(units);
  const anchorAxis = left ?? 'money';

  const first = rows[0]?.date;
  const last = rows.at(-1)?.date;
  const notesInRange = !first || !last ? [] : (notes ?? []).flatMap(note => {
    const start = note.startDate.slice(0, 10);
    const end = note.endDate ? note.endDate.slice(0, 10) : start;
    if (start > last || end < first) return [];
    return [{ ...note, x1: start < first ? first : start, x2: end > last ? last : end }];
  });

  const groups = (['Shopify', 'Meta', 'Blended', 'Email'] as const)
    .map(group => ({ group, defs: available.filter(def => def.group === group) }))
    .filter(entry => entry.defs.length > 0);

  const controls = (
    <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Chart options">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="outline" size="sm" className="text-xs" disabled={available.length === 0}>
            Series · {series.length}
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="start" sideOffset={4} className={menuContent}>
            {groups.map(({ group, defs }, index) => (
              <DropdownMenu.Group key={group}>
                {index > 0 && <DropdownMenu.Separator className="-mx-1 my-1 h-px bg-border" />}
                <DropdownMenu.Label className="px-2 py-1 text-[11px] font-medium text-muted-foreground">{group}</DropdownMenu.Label>
                {defs.map(def => {
                  const checked = series.includes(def);
                  return (
                    <DropdownMenu.CheckboxItem
                      key={def.key}
                      className={menuItem}
                      checked={checked}
                      disabled={checked && series.length === 1}
                      onSelect={event => event.preventDefault()}
                      onCheckedChange={() => onPrefsChange({ series: toggleSeries(prefs, available, def.key) })}
                    >
                      <DropdownMenu.ItemIndicator className="absolute left-2 inline-flex">
                        <Check className="size-3.5" />
                      </DropdownMenu.ItemIndicator>
                      <Swatch def={def} mark={markFor(def, prefs.chartType)} />
                      {def.label}
                    </DropdownMenu.CheckboxItem>
                  );
                })}
              </DropdownMenu.Group>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="outline" size="sm" className="text-xs" aria-label={`Chart type: ${CHART_TYPE_LABEL[prefs.chartType]}`}>
            {CHART_TYPE_LABEL[prefs.chartType]}
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="start" sideOffset={4} className={cn(menuContent, 'min-w-32')}>
            <DropdownMenu.RadioGroup
              value={prefs.chartType}
              onValueChange={value => onPrefsChange({ chartType: value as ChartType })}
            >
              {CHART_TYPES.map(type => (
                <DropdownMenu.RadioItem key={type} value={type} className={menuItem}>
                  <DropdownMenu.ItemIndicator className="absolute left-2 inline-flex">
                    <Check className="size-3.5" />
                  </DropdownMenu.ItemIndicator>
                  {CHART_TYPE_LABEL[type]}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      {hasEmail && (
        <Button
          variant={prefs.showEmailSends ? 'secondary' : 'outline'}
          size="sm"
          className="text-xs"
          aria-pressed={prefs.showEmailSends}
          onClick={() => onPrefsChange({ showEmailSends: !prefs.showEmailSends })}
        >
          <Mail className="size-3.5" />
          Email sends
        </Button>
      )}
    </div>
  );

  if (rows.length === 0 || series.length === 0) {
    return (
      <div className="space-y-3">
        {controls}
        <div className={cn('flex items-center justify-center text-sm text-muted-foreground', CHART_HEIGHT)}>
          No performance data available for this range.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {controls}
      <div className={cn('w-full', CHART_HEIGHT)} data-testid="overview-chart" data-chart-type={prefs.chartType}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 8, right: 2, left: 0, bottom: 0 }} barGap={2}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="date" tickFormatter={shortDate} tick={axisTick} axisLine={{ stroke: 'var(--border)' }} tickLine={false} minTickGap={16} />
            {[...units].map(unit => (
              <YAxis
                key={unit}
                yAxisId={unit}
                hide={unit !== left && unit !== right}
                orientation={unit === right ? 'right' : 'left'}
                width={unit === right ? 40 : 48}
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                tickFormatter={tickFormat[unit]}
              />
            ))}
            <Tooltip
              content={<OverviewChartTooltip series={series} chartType={prefs.chartType} showSends={showSends} />}
              cursor={{ stroke: 'var(--border)', fill: 'var(--muted)', fillOpacity: 0.4 }}
            />

            {notesInRange.map(note =>
              note.x1 !== note.x2 ? (
                <ReferenceArea
                  key={note.id}
                  yAxisId={anchorAxis}
                  x1={note.x1}
                  x2={note.x2}
                  fill="var(--accent-blue)"
                  fillOpacity={0.12}
                  stroke="var(--accent-blue)"
                  strokeOpacity={0.4}
                  strokeDasharray="2 2"
                />
              ) : (
                <ReferenceLine key={note.id} yAxisId={anchorAxis} x={note.x1} stroke="var(--accent-blue)" strokeDasharray="3 3" strokeWidth={2} />
              ),
            )}
            {sendDates.map(date => (
              <ReferenceLine
                key={`send-${date}`}
                yAxisId={anchorAxis}
                x={date}
                stroke="var(--chart-3)"
                strokeOpacity={0.7}
                strokeDasharray="1 3"
                strokeWidth={1.5}
              />
            ))}

            {series.map(def => {
              const mark = markFor(def, prefs.chartType);
              if (mark === 'bar') {
                return <Bar key={def.key} yAxisId={def.unit} dataKey={def.key} name={def.label} fill={def.color} maxBarSize={28} isAnimationActive={false} />;
              }
              const stroke = def.lineColor ?? def.color;
              if (mark === 'area') {
                return (
                  <Area key={def.key} yAxisId={def.unit} type="monotone" dataKey={def.key} name={def.label} stroke={stroke}
                    fill={def.color} fillOpacity={0.15} strokeWidth={2} strokeDasharray={def.dash} isAnimationActive={false} />
                );
              }
              return (
                <Line key={def.key} yAxisId={def.unit} type="monotone" dataKey={def.key} name={def.label} stroke={stroke}
                  strokeWidth={isRatio(def) ? 1.5 : 2} strokeDasharray={def.dash} dot={false} isAnimationActive={false} />
              );
            })}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5" data-testid="chart-legend">
          {series.map(def => (
            <span key={def.key} className="flex items-center gap-1.5">
              <Swatch def={def} mark={markFor(def, prefs.chartType)} />
              {def.label}
            </span>
          ))}
          {showSends && (
            <span className="flex items-center gap-1.5" data-testid="email-send-markers">
              <span aria-hidden className="h-3 w-0 border-l-2 border-dotted" style={{ borderColor: 'var(--chart-3)' }} />
              Email sends ({sendDates.length === 1 ? '1 day' : `${sendDates.length} days`})
            </span>
          )}
        </div>

        {notesInRange.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="chart-note-markers">
            <span className="text-[11px] text-muted-foreground">Notes:</span>
            {notesInRange.map(note => (
              <span
                key={note.id}
                data-testid={`note-marker-${note.id}`}
                title={`${note.title}${note.body ? `: ${note.body}` : ''}`}
                className="inline-flex items-center gap-1 rounded border border-accent-blue/20 bg-accent-blue/10 px-1.5 py-0.5 text-[11px] text-accent-blue"
              >
                <span className="size-1.5 rounded-full bg-accent-blue" />
                <span className="font-medium">{note.title}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
