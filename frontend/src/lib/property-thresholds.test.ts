import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { evaluateHealth, healthLabel } from './client-health';
import { thresholdProblem } from './stock-alerts';
import { addDays, isCalendarDay, parseCustomRange, rangeLength, MAX_RANGE_DAYS } from './date-range';
import type { ClientOverviewTotals, ThresholdRules } from '@/types';

// Property-based checks of the thresholds the dashboard shows. The seed is fixed unless
// FAST_CHECK_SEED is set, so CI reproduces a failure exactly; FAST_CHECK_RUNS tunes the volume.

const options = {
  seed: Number(import.meta.env.VITE_FAST_CHECK_SEED ?? 20261202),
  numRuns: Number(import.meta.env.VITE_FAST_CHECK_RUNS ?? 100),
};

const DEFAULT_RULES: ThresholdRules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };

function makeTotals(overrides: Partial<ClientOverviewTotals> = {}): ClientOverviewTotals {
  return {
    spend: 1000, revenue: 3000, orders: 50, metaRevenue: 2500, metaConversions: 40,
    impressions: 10000, clicks: 500, sessions: 600, mer: 3, blendedCpa: 20, aov: 60,
    metaRoas: 2.5, ctr: 5, cpm: 100, conversionRate: 8, ...overrides,
  };
}

/** The values a report can hold: finite amounts, plus the special doubles a bad sum produces. */
const ratio = fc.oneof(
  fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
  fc.constant(0), fc.constant(-1), fc.constant(Number.MAX_SAFE_INTEGER),
  fc.constant(Infinity), fc.constant(-Infinity), fc.constant(NaN), fc.constant(null),
);

/** Any rule set the settings screen can produce, at and beyond its boundaries. */
const rules = fc.record({
  roasDrop: fc.oneof(fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }), fc.constant(0), fc.constant(100)),
  merFloor: fc.oneof(fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }), fc.constant(0.1), fc.constant(20)),
  cpaCeiling: fc.oneof(fc.double({ min: 0, max: 200_000, noNaN: true, noDefaultInfinity: true }), fc.constant(1), fc.constant(100_000)),
  stockDays: fc.oneof(fc.integer({ min: 0, max: 400 }), fc.constant(1), fc.constant(365)),
});

describe('evaluateHealth properties', () => {
  it('flags a MER breach exactly when spend is positive and MER is under the floor', () => {
    fc.assert(fc.property(
      fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
      rules,
      (spend, mer, revenue, thresholds) => {
        const result = evaluateHealth({ totals: makeTotals({ spend, mer, revenue }) }, thresholds);
        // The MER rule only applies once money was spent; MER 0 is a real ratio, not "no data".
        expect(result.breaches.mer).toBe(spend > 0 && mer < thresholds.merFloor);
      },
    ), options);
  });

  it('flags a CPA breach exactly when blended CPA is above the ceiling', () => {
    fc.assert(fc.property(
      fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true }),
      rules,
      (blendedCpa, thresholds) => {
        const result = evaluateHealth({ totals: makeTotals({ blendedCpa }) }, thresholds);
        expect(result.breaches.cpa).toBe(blendedCpa > thresholds.cpaCeiling);
      },
    ), options);
  });

  it('flags a MER drop exactly when it reaches the configured percentage', () => {
    fc.assert(fc.property(
      fc.double({ min: 0.01, max: 1e6, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }),
      (previousMer, keptFraction, roasDrop) => {
        const mer = previousMer * keptFraction;
        const result = evaluateHealth(
          { totals: makeTotals({ mer }), previousTotals: makeTotals({ mer: previousMer }) },
          { ...DEFAULT_RULES, roasDrop },
        );
        const dropPct = ((previousMer - mer) / previousMer) * 100;
        expect(result.breaches.merDrop).toBe(dropPct >= roasDrop);
        // The reported change is the same comparison, with its sign.
        expect(result.merChangePct).toBeCloseTo(((mer - previousMer) / previousMer) * 100, 6);
      },
    ), options);
  });

  it('is monotonic: improving MER or CPA never introduces a breach', () => {
    fc.assert(fc.property(
      fc.double({ min: 0.01, max: 1e6, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0.01, max: 1, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 1e5, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
      (mer, previousMer, betterFraction, cpa, lowerCpaFraction) => {
        const worse = evaluateHealth(
          { totals: makeTotals({ mer, blendedCpa: cpa }), previousTotals: makeTotals({ mer: previousMer }) },
          DEFAULT_RULES,
        );
        const better = evaluateHealth(
          { totals: makeTotals({ mer: mer / betterFraction, blendedCpa: cpa * lowerCpaFraction }), previousTotals: makeTotals({ mer: previousMer }) },
          DEFAULT_RULES,
        );
        // The improved values are at least as good on both rules, so a rule that did not breach
        // cannot start breaching. (A rule that did breach may or may not recover.)
        if (!worse.breaches.cpa) expect(better.breaches.cpa).toBe(false);
        if (!worse.breaches.mer) expect(better.breaches.mer).toBe(false);
        // A better MER is also a smaller drop, so it cannot start a drop alert either.
        if (!worse.breaches.merDrop) expect(better.breaches.merDrop).toBe(false);
      },
    ), options);
  });

  it('returns a known status, a label and no NaN reason for any totals and rules', () => {
    fc.assert(fc.property(ratio, ratio, ratio, ratio, rules, (spend, mer, cpa, revenue, thresholds) => {
      const result = evaluateHealth(
        { totals: makeTotals({ spend: spend as number, mer: mer as number, blendedCpa: cpa as number, revenue: revenue as number }) },
        thresholds,
      );
      expect(['stable', 'warn', 'bad']).toContain(result.status);
      expect(['On track', 'Warning', 'Needs attention', 'No data']).toContain(healthLabel(result));
      for (const reason of result.reasons) {
        expect(reason).not.toMatch(/NaN|Infinity|undefined/);
      }
      if (result.merChangePct !== null) expect(Number.isFinite(result.merChangePct)).toBe(true);
    }), options);
  });

  it('reports no data only when both spend and revenue are zero', () => {
    fc.assert(fc.property(
      fc.double({ min: 0, max: 1e7, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 1e7, noNaN: true, noDefaultInfinity: true }),
      (spend, revenue) => {
        const result = evaluateHealth({ totals: makeTotals({ spend, revenue }) }, DEFAULT_RULES);
        expect(result.noData).toBe(spend === 0 && revenue === 0);
        // "No data" always wins the label, and it never reports a breach.
        if (result.noData) {
          expect(healthLabel(result)).toBe('No data');
          expect(result.breaches).toEqual({ mer: false, cpa: false, merDrop: false });
        }
      },
    ), options);
  });

  it('a bad client never shows "On track", whatever the comparison period held', () => {
    fc.assert(fc.property(ratio, ratio, ratio, (mer, cpa, previousMer) => {
      const result = evaluateHealth(
        { totals: makeTotals({ mer: mer as number, blendedCpa: cpa as number }), previousTotals: makeTotals({ mer: previousMer as number }) },
        DEFAULT_RULES,
      );
      if (result.status === 'bad') expect(healthLabel(result)).toBe('Needs attention');
      if (result.breaches.mer || result.breaches.cpa) expect(result.status).toBe('bad');
      // A warning is only a drop alert with neither absolute rule broken.
      if (result.status === 'warn') {
        expect(result.breaches.merDrop).toBe(true);
        expect(result.breaches.mer).toBe(false);
        expect(result.breaches.cpa).toBe(false);
      }
    }), options);
  });
});

describe('stock threshold input properties', () => {
  it('accepts exactly the whole numbers 0..1,000,000', () => {
    fc.assert(fc.property(fc.integer({ min: -100_000, max: 1_100_000 }), (units) => {
      const problem = thresholdProblem(String(units));
      expect(problem === null).toBe(units >= 0 && units <= 1_000_000);
    }), options);
  });

  it('refuses anything that is not a whole number of units', () => {
    for (const value of ['', ' ', '1.5', '-1', '1e6', '0x10', '1,000', 'NaN', 'Infinity', '1000001', '١٢٣']) {
      expect(thresholdProblem(value)).not.toBeNull();
    }
    for (const value of ['0', '1', ' 42 ', '1000000']) {
      expect(thresholdProblem(value)).toBeNull();
    }
  });
});

describe('date range properties', () => {
  const realDay = fc.date({ min: new Date('1900-01-01T00:00:00Z'), max: new Date('2100-12-31T00:00:00Z'), noInvalidDate: true })
    .map((date) => date.toISOString().slice(0, 10));

  it('round-trips addDays and measures the length it walked', () => {
    // MAX_RANGE_DAYS counts both ends, so the longest walk is 365 days from the first.
    fc.assert(fc.property(realDay, fc.integer({ min: 0, max: MAX_RANGE_DAYS - 1 }), (from, offset) => {
      const to = addDays(from, offset);
      // The length is inclusive, so offset + 1 days, and walking backwards returns the start.
      expect(rangeLength(from, to)).toBe(offset + 1);
      expect(addDays(to, -offset)).toBe(from);
      expect(parseCustomRange(from, to)).toEqual({ from, to });
      // One day past the limit is not a range any more.
      expect(parseCustomRange(from, addDays(from, MAX_RANGE_DAYS))).toBeNull();
    }), options);
  });

  it('refuses a reversed or over-long range and never throws', () => {
    fc.assert(fc.property(realDay, fc.integer({ min: 1, max: 5_000 }), (from, span) => {
      const to = addDays(from, span);
      const parsed = parseCustomRange(from, to);
      if (span + 1 > MAX_RANGE_DAYS) expect(parsed).toBeNull();
      else expect(parsed).toEqual({ from, to });
      // The reversed pair is never a range, even though both days are real.
      expect(parseCustomRange(to, from)).toBeNull();
    }), options);
  });

  it('treats only real calendar days as days', () => {
    fc.assert(fc.property(fc.string({ maxLength: 12 }), (text) => {
      // A day-shaped string is a day only when it round-trips through a real date.
      const dayShaped = /^\d{4}-\d{2}-\d{2}$/.test(text);
      const expected = dayShaped && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text;
      expect(isCalendarDay(text)).toBe(expected);
    }), options);
  });

  it('never throws for malformed days that used to break the parser', () => {
    // Date parsing throws a RangeError for a month 13 and year 0000; parsing a custom range must not.
    for (const value of ['0000-00-00', '2026-13-01', '9999-99-99', '-0001-01-01', '2026-02-30']) {
      expect(isCalendarDay(value)).toBe(false);
      expect(parseCustomRange(value, '2026-01-01')).toBeNull();
      expect(parseCustomRange('2026-01-01', value)).toBeNull();
    }
    expect(parseCustomRange('9999-12-31', '9999-12-31')).toBeNull();
    expect(parseCustomRange('9999-12-30', '9999-12-30')).toEqual({ from: '9999-12-30', to: '9999-12-30' });
  });
});
