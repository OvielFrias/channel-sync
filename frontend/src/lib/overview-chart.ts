import { useState } from 'react';
import type { ClientOverview, ClientOverviewDay } from '@/types';
import { formatConversions, formatCurrency } from '@/lib/utils';

export const SERIES_KEYS = [
  'revenue', 'spend', 'mer', 'orders', 'metaRevenue', 'metaConversions', 'cpa', 'aov', 'emailRevenue', 'emailOrders', 'sessions',
] as const;
export type SeriesKey = (typeof SERIES_KEYS)[number];

export const CHART_TYPES = ['combo', 'line', 'bar', 'area'] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const CHART_TYPE_LABEL: Record<ChartType, string> = { combo: 'Combo', line: 'Line', bar: 'Bar', area: 'Area' };

/**
 * money and count share no scale with each other, and the ratios (multiple: MER, unitMoney: CPA
 * and AOV) sit on the right. Each unit gets its own y axis so no series flattens another.
 */
export type SeriesUnit = 'money' | 'count' | 'multiple' | 'unitMoney';

export interface SeriesDef {
  key: SeriesKey;
  label: string;
  group: 'Shopify' | 'Meta' | 'Blended' | 'Email';
  unit: SeriesUnit;
  /** Fill for bars and areas, stroke for lines unless lineColor is set. */
  color: string;
  lineColor?: string;
  dash?: string;
  /** Mark in the Combo chart type, which matches the original spend-bars, revenue-line chart. */
  combo: 'bar' | 'line';
  available: (overview: ClientOverview) => boolean;
  /** Null when the vendor did not report it or a ratio has no denominator; never drawn as 0. */
  value: (day: ClientOverviewDay) => number | null;
}

const ratio = (top: number, bottom: number) => (bottom > 0 ? top / bottom : null);
const shopify = (o: ClientOverview) => o.hasShopify;
const meta = (o: ClientOverview) => o.hasMeta;
const blended = (o: ClientOverview) => o.hasShopify && o.hasMeta;
const email = (o: ClientOverview) => o.hasEmail === true;

export const SERIES: SeriesDef[] = [
  { key: 'revenue', label: 'Revenue', group: 'Shopify', unit: 'money', color: 'var(--chart-1)', combo: 'line', available: shopify, value: d => d.revenue },
  { key: 'spend', label: 'Ad spend', group: 'Meta', unit: 'money', color: 'var(--chart-muted)', lineColor: 'var(--muted-foreground)', combo: 'bar', available: meta, value: d => d.spend },
  { key: 'mer', label: 'MER', group: 'Blended', unit: 'multiple', color: 'var(--foreground)', dash: '4 3', combo: 'line', available: blended, value: d => ratio(d.revenue, d.spend) },
  { key: 'orders', label: 'Orders', group: 'Shopify', unit: 'count', color: 'var(--chart-2)', combo: 'line', available: shopify, value: d => d.orders },
  { key: 'metaRevenue', label: 'Meta revenue', group: 'Meta', unit: 'money', color: 'var(--chart-4)', combo: 'line', available: meta, value: d => d.metaRevenue },
  { key: 'metaConversions', label: 'Meta conversions', group: 'Meta', unit: 'count', color: 'var(--chart-4)', dash: '2 2', combo: 'line', available: meta, value: d => d.metaConversions },
  { key: 'cpa', label: 'Blended CPA', group: 'Blended', unit: 'unitMoney', color: 'var(--chart-5)', dash: '4 3', combo: 'line', available: blended, value: d => ratio(d.spend, d.orders) },
  { key: 'aov', label: 'AOV', group: 'Shopify', unit: 'unitMoney', color: 'var(--chart-5)', dash: '1 3', combo: 'line', available: shopify, value: d => ratio(d.revenue, d.orders) },
  { key: 'emailRevenue', label: 'Email revenue', group: 'Email', unit: 'money', color: 'var(--chart-3)', combo: 'bar', available: email, value: d => d.emailRevenue ?? null },
  { key: 'emailOrders', label: 'Email orders', group: 'Email', unit: 'count', color: 'var(--chart-3)', dash: '2 2', combo: 'line', available: email, value: d => d.emailOrders ?? null },
  { key: 'sessions', label: 'Sessions', group: 'Shopify', unit: 'count', color: 'var(--muted-foreground)', dash: '2 2', combo: 'line', available: o => o.days.some(d => d.sessions != null), value: d => d.sessions },
];

export const isRatio = (def: SeriesDef) => def.unit === 'multiple' || def.unit === 'unitMoney';

export function formatSeriesValue(def: SeriesDef, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (def.unit === 'multiple') return `${value.toFixed(2)}x`;
  if (def.unit === 'count') return formatConversions(value);
  return formatCurrency(value, 2);
}

export interface OverviewChartPrefs {
  series: SeriesKey[];
  chartType: ChartType;
  showEmailSends: boolean;
}

export const OVERVIEW_CHART_STORAGE_KEY = 'channelsync:overview-chart';
export const DEFAULT_CHART_PREFS: OverviewChartPrefs = { series: ['revenue', 'spend', 'mer'], chartType: 'combo', showEmailSends: true };

/** Stored choices, with each field checked; anything unreadable falls back to the default for that field. */
export function readChartPrefs(): OverviewChartPrefs {
  let stored: unknown;
  try {
    stored = JSON.parse(globalThis.localStorage?.getItem(OVERVIEW_CHART_STORAGE_KEY) ?? 'null');
  } catch {
    return DEFAULT_CHART_PREFS;
  }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return DEFAULT_CHART_PREFS;
  const { series, chartType, showEmailSends } = stored as Record<string, unknown>;
  const keys = Array.isArray(series) ? SERIES_KEYS.filter(key => series.includes(key)) : [];
  return {
    series: keys.length ? keys : DEFAULT_CHART_PREFS.series,
    chartType: CHART_TYPES.find(type => type === chartType) ?? DEFAULT_CHART_PREFS.chartType,
    showEmailSends: typeof showEmailSends === 'boolean' ? showEmailSends : DEFAULT_CHART_PREFS.showEmailSends,
  };
}

export function useOverviewChartPrefs() {
  const [prefs, setPrefs] = useState(readChartPrefs);
  const update = (patch: Partial<OverviewChartPrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      localStorage.setItem(OVERVIEW_CHART_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage can be full or blocked; the choice still applies for this visit.
    }
  };
  return [prefs, update] as const;
}

/** Series this client has data for, in picker order. */
export function availableSeries(overview: ClientOverview): SeriesDef[] {
  return SERIES.filter(def => def.available(overview));
}

/**
 * The series to draw: the stored choice limited to what this client has. A choice that matches
 * nothing here (say, email series on a client without email) falls back to the defaults.
 */
export function visibleSeries(prefs: OverviewChartPrefs, available: SeriesDef[]): SeriesDef[] {
  const chosen = available.filter(def => prefs.series.includes(def.key));
  if (chosen.length) return chosen;
  const defaults = available.filter(def => DEFAULT_CHART_PREFS.series.includes(def.key));
  return defaults.length ? defaults : available.slice(0, 1);
}

/** The stored series list after turning one series on or off; the last visible series stays on. */
export function toggleSeries(prefs: OverviewChartPrefs, available: SeriesDef[], key: SeriesKey): SeriesKey[] {
  const visible = visibleSeries(prefs, available).map(def => def.key);
  // Keep stored choices for series this client lacks, unless none of the stored ones apply here.
  const base = prefs.series.some(k => available.some(def => def.key === k)) ? prefs.series : visible;
  if (visible.includes(key)) {
    if (visible.length === 1) return base;
    return base.filter(k => k !== key);
  }
  return SERIES_KEYS.filter(k => k === key || base.includes(k));
}
