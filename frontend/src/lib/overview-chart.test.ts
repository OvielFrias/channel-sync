import { beforeEach, describe, expect, it } from 'vitest';
import type { ClientOverview } from '@/types';
import {
  DEFAULT_CHART_PREFS,
  OVERVIEW_CHART_STORAGE_KEY,
  SERIES,
  availableSeries,
  readChartPrefs,
  toggleSeries,
  visibleSeries,
} from './overview-chart';

const day = { date: '2026-10-01', spend: 0, metaRevenue: 0, metaConversions: 0, impressions: 0, clicks: 0, revenue: 50, orders: 0, sessions: null };
const overview = (overrides: Partial<ClientOverview>) => ({ hasShopify: true, hasMeta: true, days: [day], ...overrides }) as ClientOverview;
const keys = (defs: { key: string }[]) => defs.map(def => def.key);

beforeEach(() => localStorage.clear());

describe('readChartPrefs', () => {
  it('returns the defaults when nothing is stored', () => {
    expect(readChartPrefs()).toEqual(DEFAULT_CHART_PREFS);
  });

  it('reads valid stored choices', () => {
    localStorage.setItem(OVERVIEW_CHART_STORAGE_KEY, JSON.stringify({ series: ['emailRevenue', 'orders'], chartType: 'area', showEmailSends: false }));
    // Series come back in picker order.
    expect(readChartPrefs()).toEqual({ series: ['orders', 'emailRevenue'], chartType: 'area', showEmailSends: false });
  });

  it.each([
    ['broken JSON', '{series:'],
    ['a non-object', '"bar"'],
    ['an array', '["revenue"]'],
    ['wrong field types', JSON.stringify({ series: 'revenue', chartType: 'pie', showEmailSends: 'yes' })],
    ['only unknown series', JSON.stringify({ series: ['profit', 42] })],
  ])('falls back to the defaults for %s', (_, stored) => {
    localStorage.setItem(OVERVIEW_CHART_STORAGE_KEY, stored);
    expect(readChartPrefs()).toEqual(DEFAULT_CHART_PREFS);
  });

  it('keeps the valid fields and drops unknown series', () => {
    localStorage.setItem(OVERVIEW_CHART_STORAGE_KEY, JSON.stringify({ series: ['profit', 'aov'], chartType: 'donut', showEmailSends: false }));
    expect(readChartPrefs()).toEqual({ series: ['aov'], chartType: 'combo', showEmailSends: false });
  });
});

describe('series availability', () => {
  it('offers email series only with an email integration and sessions only when reported', () => {
    expect(keys(availableSeries(overview({})))).toEqual(['revenue', 'spend', 'mer', 'orders', 'metaRevenue', 'metaConversions', 'cpa', 'aov']);
    expect(keys(availableSeries(overview({ hasEmail: true, days: [{ ...day, sessions: 10 }] })))).toContain('emailRevenue');
    expect(keys(availableSeries(overview({ hasEmail: true, days: [{ ...day, sessions: 10 }] })))).toContain('sessions');
    expect(keys(availableSeries(overview({ hasMeta: false })))).toEqual(['revenue', 'orders', 'aov']);
  });

  it('leaves ratios without a denominator and unreported email days empty instead of 0', () => {
    const value = (key: string) => SERIES.find(def => def.key === key)!.value(day);
    expect(value('mer')).toBeNull();
    expect(value('cpa')).toBeNull();
    expect(value('emailRevenue')).toBeNull();
  });

  it('falls back to the defaults when no stored series applies to this client', () => {
    const available = availableSeries(overview({}));
    expect(keys(visibleSeries({ ...DEFAULT_CHART_PREFS, series: ['emailRevenue'] }, available))).toEqual(['revenue', 'spend', 'mer']);
  });
});

describe('toggleSeries', () => {
  const available = availableSeries(overview({}));

  it('adds and removes series in picker order', () => {
    expect(toggleSeries(DEFAULT_CHART_PREFS, available, 'orders')).toEqual(['revenue', 'spend', 'mer', 'orders']);
    expect(toggleSeries(DEFAULT_CHART_PREFS, available, 'spend')).toEqual(['revenue', 'mer']);
  });

  it('keeps the last visible series on', () => {
    expect(toggleSeries({ ...DEFAULT_CHART_PREFS, series: ['aov'] }, available, 'aov')).toEqual(['aov']);
  });

  it('keeps stored email series while editing a client without email', () => {
    expect(toggleSeries({ ...DEFAULT_CHART_PREFS, series: ['revenue', 'emailRevenue'] }, available, 'orders'))
      .toEqual(['revenue', 'orders', 'emailRevenue']);
  });
});
