import { describe, expect, it } from 'vitest';
import { evaluateHealth, healthLabel } from './client-health';
import type { ClientOverviewTotals, ThresholdRules } from '@/types';

const defaultRules: ThresholdRules = {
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
    mer: 3.0,
    blendedCpa: 20,
    aov: 60,
    metaRoas: 2.5,
    ctr: 5.0,
    cpm: 100,
    conversionRate: 0.08,
    ...overrides,
  };
}

describe('evaluateHealth', () => {
  it('uses the MER floor from the rules', () => {
    const summary = { totals: makeTotals({ mer: 2.5 }), previousTotals: makeTotals({ mer: 2.5 }) };
    expect(evaluateHealth(summary, defaultRules).status).toBe('stable');
    expect(evaluateHealth(summary, { ...defaultRules, merFloor: 3 }).status).toBe('bad');
  });

  it('labels statuses for display, with No data taking precedence', () => {
    expect(healthLabel({ status: 'bad', noData: false })).toBe('Needs attention');
    expect(healthLabel({ status: 'warn', noData: false })).toBe('Warning');
    expect(healthLabel({ status: 'stable', noData: false })).toBe('On track');
    expect(healthLabel({ status: 'stable', noData: true })).toBe('No data');
  });

  it('returns stable with noData: true and specific reason when spend and revenue are 0', () => {
    const summary = {
      totals: makeTotals({ spend: 0, revenue: 0, mer: null, blendedCpa: null }),
      previousTotals: makeTotals(),
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('stable');
    expect(result.noData).toBe(true);
    expect(result.reasons).toEqual(['No channel data in this range']);
    expect(result.breaches).toEqual({ mer: false, cpa: false, merDrop: false });
    expect(result.merChangePct).toBeNull();
  });

  it('flags bad when spend > 0 and MER is below MER_FLOOR (2.0)', () => {
    const summary = {
      totals: makeTotals({ spend: 1000, revenue: 1800, mer: 1.8 }),
      previousTotals: makeTotals({ mer: 2.5 }),
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('bad');
    expect(result.breaches.mer).toBe(true);
    expect(result.reasons).toContain('MER 1.8x is below the 2.0x floor');
  });

  it('flags bad when blended CPA breaches rules.cpaCeiling', () => {
    const summary = {
      totals: makeTotals({ spend: 1000, revenue: 3000, mer: 3.0, blendedCpa: 42.1 }),
      previousTotals: makeTotals({ mer: 3.0 }),
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('bad');
    expect(result.breaches.cpa).toBe(true);
    expect(result.reasons).toContain('Blended CPA $42.10 is above your $35 ceiling');
  });

  it('flags bad with multiple reasons when both MER and CPA breach', () => {
    const summary = {
      totals: makeTotals({ spend: 1000, revenue: 1500, mer: 1.5, blendedCpa: 50.0 }),
      previousTotals: makeTotals({ mer: 1.5 }),
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('bad');
    expect(result.breaches.mer).toBe(true);
    expect(result.breaches.cpa).toBe(true);
    expect(result.breaches.merDrop).toBe(false);
    expect(result.reasons).toHaveLength(2);
  });

  it('flags warn when MER dropped by >= rules.roasDrop% vs previous period', () => {
    // Current MER = 2.16 (28% drop from 3.0), above MER_FLOOR of 2.0
    const summary = {
      totals: makeTotals({ spend: 1000, revenue: 2160, mer: 2.16, blendedCpa: 25 }),
      previousTotals: makeTotals({ mer: 3.0 }),
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('warn');
    expect(result.breaches.merDrop).toBe(true);
    expect(result.breaches.mer).toBe(false);
    expect(result.breaches.cpa).toBe(false);
    expect(result.reasons).toContain('MER down 28% vs previous period');
    expect(result.merChangePct).toBeCloseTo(-28, 1);
  });

  it('remains stable when MER drop is less than rules.roasDrop%', () => {
    // Drop from 3.0 to 2.7 = 10% drop, rules.roasDrop is 20%
    const summary = {
      totals: makeTotals({ spend: 1000, revenue: 2700, mer: 2.7, blendedCpa: 25 }),
      previousTotals: makeTotals({ mer: 3.0 }),
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('stable');
    expect(result.breaches).toEqual({ mer: false, cpa: false, merDrop: false });
    expect(result.reasons).toHaveLength(0);
    expect(result.merChangePct).toBeCloseTo(-10, 1);
  });

  it('handles null ratios gracefully without throwing or false alerts', () => {
    const summary = {
      totals: makeTotals({
        spend: 1000,
        revenue: 2000,
        mer: null,
        blendedCpa: null,
      }),
      previousTotals: null,
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('stable');
    expect(result.breaches).toEqual({ mer: false, cpa: false, merDrop: false });
    expect(result.merChangePct).toBeNull();
    expect(result.noData).toBe(false);
  });

  it('handles zero previous MER without divide-by-zero errors', () => {
    const summary = {
      totals: makeTotals({
        spend: 1000,
        revenue: 3000,
        mer: 3.0,
      }),
      previousTotals: makeTotals({
        mer: 0,
      }),
    };
    const result = evaluateHealth(summary, defaultRules);
    expect(result.status).toBe('stable');
    expect(result.breaches.merDrop).toBe(false);
  });

  describe('exactly at a threshold', () => {
    it('treats MER equal to the floor as healthy, because the rule is "below"', () => {
      const summary = { totals: makeTotals({ spend: 1000, revenue: 2000, mer: 2 }), previousTotals: makeTotals({ mer: 2 }) };
      const result = evaluateHealth(summary, defaultRules);
      expect(result.breaches.mer).toBe(false);
      expect(result.status).toBe('stable');
      expect(result.reasons).toEqual([]);
    });

    it('breaches MER one hundredth below the floor', () => {
      const summary = { totals: makeTotals({ spend: 1000, revenue: 1999.99, mer: 1.9999 }), previousTotals: makeTotals({ mer: 2 }) };
      const result = evaluateHealth(summary, defaultRules);
      expect(result.breaches.mer).toBe(true);
      expect(result.status).toBe('bad');
    });

    it('treats blended CPA equal to the ceiling as healthy, because the rule is "above"', () => {
      const summary = { totals: makeTotals({ spend: 1000, revenue: 3000, mer: 3, blendedCpa: 35 }), previousTotals: makeTotals({ mer: 3 }) };
      const result = evaluateHealth(summary, defaultRules);
      expect(result.breaches.cpa).toBe(false);
      expect(result.status).toBe('stable');
    });

    it('breaches CPA one hundredth above the ceiling', () => {
      const summary = { totals: makeTotals({ spend: 1000, revenue: 3000, mer: 3, blendedCpa: 35.01 }), previousTotals: makeTotals({ mer: 3 }) };
      const result = evaluateHealth(summary, defaultRules);
      expect(result.breaches.cpa).toBe(true);
      expect(result.reasons).toContain('Blended CPA $35.01 is above your $35 ceiling');
    });

    it('warns at a drop exactly equal to the percentage threshold', () => {
      // 2.5 to 2.0 is exactly 20%, the configured roasDrop.
      const summary = { totals: makeTotals({ spend: 1000, revenue: 2000, mer: 2, blendedCpa: 25 }), previousTotals: makeTotals({ mer: 2.5 }) };
      const result = evaluateHealth(summary, defaultRules);
      expect(result.breaches.merDrop).toBe(true);
      expect(result.status).toBe('warn');
      expect(result.reasons).toContain('MER down 20% vs previous period');
    });

    it('stays stable just under the drop threshold', () => {
      const summary = { totals: makeTotals({ spend: 1000, revenue: 2010, mer: 2.01, blendedCpa: 25 }), previousTotals: makeTotals({ mer: 2.5 }) };
      const result = evaluateHealth(summary, defaultRules);
      expect(result.breaches.merDrop).toBe(false);
      expect(result.status).toBe('stable');
      expect(result.merChangePct).toBeCloseTo(-19.6, 6);
    });

    it('recovers in both directions: a breach on either side alone clears when its value returns to the threshold', () => {
      const previousTotals = makeTotals({ mer: 3 });
      const both = { totals: makeTotals({ spend: 1000, revenue: 1500, mer: 1.5, blendedCpa: 50 }), previousTotals };
      expect(evaluateHealth(both, defaultRules).status).toBe('bad');
      // MER back to its floor only: no longer bad, though the drop still warns.
      const merAtFloor = { totals: makeTotals({ spend: 1000, revenue: 2000, mer: 2, blendedCpa: 20 }), previousTotals };
      const result = evaluateHealth(merAtFloor, defaultRules);
      expect(result.breaches).toEqual({ mer: false, cpa: false, merDrop: true });
      expect(result.status).toBe('warn');
    });
  });
});
