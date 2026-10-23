import { describe, expect, it } from 'vitest';
import { buildAlerts } from './AlertsFeed';
import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewSummary, ClientOverviewTotals, ThresholdRules } from '@/types';

const rules: ThresholdRules = {
  roasDrop: 20,
  merFloor: 2,
  cpaCeiling: 35,
  stockDays: 14,
};

function makeTotals(overrides: Partial<ClientOverviewTotals> = {}): ClientOverviewTotals {
  return {
    spend: 1000,
    revenue: 3000,
    orders: 50,
    metaRevenue: 2500,
    metaConversions: 40,
    impressions: 10000,
    clicks: 500,
    sessions: 600,
    mer: 3,
    blendedCpa: 20,
    aov: 60,
    metaRoas: 2.5,
    ctr: 5,
    cpm: 100,
    conversionRate: 0.08,
    ...overrides,
  };
}

function makeItem(
  id: string,
  name: string,
  current: Partial<ClientOverviewTotals> = {},
  previous: Partial<ClientOverviewTotals> = {},
  lastDataAt: string | null = '2026-10-22T09:00:00Z',
): ClientHealthItem {
  const summary: ClientOverviewSummary = {
    clientId: id,
    currency: 'USD',
    mixedCurrency: false,
    isMock: false,
    hasShopify: true,
    hasMeta: true,
    lastDataAt,
    totals: makeTotals(current),
    previousTotals: makeTotals(previous),
  };
  return {
    client: { id, name, reportingTimezone: 'UTC' },
    summary,
    health: evaluateHealth(summary, rules),
  };
}

describe('buildAlerts', () => {
  it('returns nothing for healthy clients instead of inventing good or system items', () => {
    const alerts = buildAlerts([makeItem('c1', 'Alpha Brand')], rules);

    expect(alerts).toEqual([]);
  });

  it('creates one alert per breached rule with the actual value and threshold', () => {
    const alerts = buildAlerts(
      [
        makeItem(
          'c1',
          'Beta Apparel',
          { revenue: 1680, mer: 1.68, blendedCpa: 44.62 },
          { revenue: 2400, mer: 2.4, blendedCpa: 20 },
        ),
      ],
      rules,
    );

    expect(alerts).toHaveLength(3);
    expect(alerts.map((alert) => alert.title)).toEqual([
      'MER below floor',
      'CPA above ceiling',
      'MER dropped',
    ]);
    expect(alerts.map((alert) => alert.severity)).toEqual(['bad', 'bad', 'warn']);
    expect(alerts.map((alert) => alert.message)).toEqual([
      '1.68x vs 2.0x floor',
      '$44.62 vs $35 ceiling',
      'Down 30% vs previous period',
    ]);
    expect(alerts.every((alert) => alert.clientId === 'c1')).toBe(true);
    expect(alerts.every((alert) => alert.lastDataAt === '2026-10-22T09:00:00Z')).toBe(true);
  });

  it('skips clients with no data in the range', () => {
    const noData = makeItem(
      'c1',
      'Delta No Data',
      { spend: 0, revenue: 0, orders: 0, mer: null, blendedCpa: null },
      { revenue: 3000, mer: 3 },
    );

    expect(buildAlerts([noData], rules)).toEqual([]);
  });

  it('changes the alert id when a breaching value changes', () => {
    const [before] = buildAlerts([makeItem('c1', 'Alpha Brand', { revenue: 1680, mer: 1.68 })], rules);
    const [after] = buildAlerts([makeItem('c1', 'Alpha Brand', { revenue: 1580, mer: 1.58 })], rules);

    expect(before.title).toBe('MER below floor');
    expect(after.title).toBe('MER below floor');
    expect(before.id).not.toBe(after.id);
  });

  it('changes the alert id when the rule threshold changes', () => {
    const [before] = buildAlerts([makeItem('c1', 'Alpha Brand', { revenue: 1200, mer: 1.2 })], rules);
    const [after] = buildAlerts(
      [makeItem('c1', 'Alpha Brand', { revenue: 1200, mer: 1.2 })],
      { ...rules, merFloor: 1.5 },
    );

    expect(before.id).not.toBe(after.id);
  });

  it('sorts bad before warn, then by client name', () => {
    const alerts = buildAlerts(
      [
        makeItem('c1', 'Zeta Store', { revenue: 2400, mer: 2.4 }, { revenue: 3000, mer: 3 }),
        makeItem('c2', 'Beta Apparel', { revenue: 1680, mer: 1.68 }, { revenue: 1680, mer: 1.68 }),
        makeItem('c3', 'Able Goods', { revenue: 1680, mer: 1.68 }, { revenue: 1680, mer: 1.68 }),
      ],
      rules,
    );

    expect(alerts.map((alert) => alert.clientName)).toEqual([
      'Able Goods',
      'Beta Apparel',
      'Zeta Store',
    ]);
  });
});
