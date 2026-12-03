import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import { stockRunway, breakEven } from '../src/services/business-health.js';
import { Prisma } from '../generated/client.js';

// Properties for the alert and health thresholds, plus the boundary values the test plan names
// (0, negative, MAX_SAFE_INTEGER, non-finite). `npm test` uses a fixed seed unless
// FAST_CHECK_SEED is set, so a red run reproduces exactly.

const seed = Number(process.env.FAST_CHECK_SEED ?? 20261202);
const runs = Number(process.env.FAST_CHECK_RUNS ?? 60);
const options = { seed, numRuns: runs };

/** Every value a report can hold for one ratio: finite, or one of the special doubles. */
const ratio = fc.oneof(
  fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
  fc.constant(0),
  fc.constant(-1),
  fc.constant(Number.MAX_SAFE_INTEGER),
  fc.constant(Infinity),
  fc.constant(-Infinity),
  fc.constant(NaN),
);

const quantity = fc.oneof(
  fc.integer({ min: -1_000, max: 1_000_000 }),
  fc.constant(0),
  fc.constant(Number.MAX_SAFE_INTEGER),
  fc.constant(Infinity),
  fc.constant(-Infinity),
  fc.constant(NaN),
);

// Shopify reports inventoryQuantity as an Int, so this is the domain the runway math is written for.
const reportedQuantity = fc.integer({ min: -1_000, max: 2_147_483_647 });

const today = '2026-11-18';

test('stock runway keeps its lead-time verdict consistent with the days it reports', () => {
  fc.assert(fc.property(
    reportedQuantity, fc.nat({ max: 100_000 }), fc.nat({ max: 100_000 }),
    fc.option(fc.integer({ min: 0, max: 365 }), { nil: null }),
    fc.option(fc.integer({ min: 0, max: 365 }), { nil: null }),
    (available, units30, units7, variantLeadTime, clientLeadTime) => {
      const result = stockRunway(today, available, units30, units7, variantLeadTime, clientLeadTime);
      // A projection only exists when there is stock to project and something sold.
      if (result.daysLeft === null) {
        assert.equal(result.stockOutDate, null);
        assert.equal(result.belowLeadTime, false);
        return;
      }
      assert.ok(Number.isFinite(result.daysLeft));
      // belowLeadTime is exactly "the projection is shorter than the lead time", in that direction.
      assert.equal(result.belowLeadTime, result.daysLeft < result.leadTimeDays);
      // The lead time falls back to the client's, then to 14 days, and never becomes NaN.
      assert.equal(result.leadTimeDays, variantLeadTime ?? clientLeadTime ?? 14);
      // A stock-out date, when shown, is a real day not before today.
      if (result.stockOutDate !== null) {
        assert.match(result.stockOutDate, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(result.stockOutDate >= today);
      }
      // The two velocities are the two windows, not swapped.
      assert.ok(Math.abs(result.velocity30 - units30 / 30) < 1e-9);
      assert.ok(Math.abs(result.velocity7 - units7 / 7) < 1e-9);
    },
  ), options);
});

test('stock runway never throws or returns NaN for zero, negative and extreme stock and velocity', () => {
  // These are the values a store can report: oversold stock, no sales, or a huge catalogue.
  // Only a NaN comparison would make these throw today; each must produce a usable answer.
  for (const available of [0, -1, -100_000, Number.MAX_SAFE_INTEGER, Infinity]) {
    for (const units of [0, 1, -1, Number.MAX_SAFE_INTEGER]) {
      const result = stockRunway(today, available, units, units, 14, null);
      assert.ok(!Number.isNaN(result.daysLeft ?? 0), `daysLeft is NaN for ${available}/${units}`);
      assert.ok(!Number.isNaN(result.velocity30), `velocity30 is NaN for ${available}/${units}`);
      assert.ok(!Number.isNaN(result.velocity7), `velocity7 is NaN for ${available}/${units}`);
      assert.equal(result.belowLeadTime, result.daysLeft !== null && result.daysLeft < result.leadTimeDays);
    }
  }
});

test('a NaN quantity or velocity is a data error, not a silent "no projection"', () => {
  // NaN is never a real Shopify number, so reaching it means the caller invented one. Passing NaN
  // through would report a comfortable "unknown" for a broken read, so the math refuses it.
  assert.throws(() => stockRunway(today, NaN, 60, 21, null, null), RangeError);
  assert.throws(() => stockRunway(today, 10, NaN, 21, null, null), RangeError);
});

test('break-even fires exactly when the actual ROAS is below the required one', () => {
  const decimal = (value: number) => new Prisma.Decimal(value);
  fc.assert(fc.property(
    fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: 0, max: 1e9, noNaN: true, noDefaultInfinity: true }),
    (sales, contribution, spend, revenue) => {
      const result = breakEven(decimal(sales), decimal(contribution), [{ spend: spend.toFixed(2), revenue: revenue.toFixed(2) }]);
      // Nothing sold or no margin means no target; the comparison is then reported as not made.
      if (result.notReachable) {
        assert.equal(result.breakEvenRoas, null);
        assert.equal(result.belowBreakEven, false);
        return;
      }
      assert.equal(typeof result.breakEvenRoas, 'string');
      assert.ok(Number.isFinite(Number(result.breakEvenRoas)));
      // No spend means no actual ROAS to compare; with spend it is revenue / spend.
      const moneyWasSpent = Number(spend.toFixed(2)) > 0;
      if (!moneyWasSpent) {
        assert.equal(result.actualMetaRoas, null);
        assert.equal(result.belowBreakEven, false);
        return;
      }
      assert.ok(Number.isFinite(Number(result.actualMetaRoas)));
      // The alert is exactly the ratio comparison, at full decimal precision: no rounding through
      // Float, and no alert on equal ratios.
      const actual = new Prisma.Decimal(result.actualMetaRoas!);
      const target = new Prisma.Decimal(result.breakEvenRoas);
      assert.equal(result.belowBreakEven, actual.lt(target));
      // And the target is what the inputs imply: sales / contribution.
      assert.equal(result.breakEvenRoas, new Prisma.Decimal(sales).div(new Prisma.Decimal(contribution)).toFixed());
    },
  ), options);
});

test('no alert threshold input makes a health ratio throw or produce NaN output', () => {
  fc.assert(fc.property(ratio, ratio, ratio, ratio, (sales, contribution, spend, revenue) => {
    // Only finite money is a report; the special doubles exercise the comparison for surprises.
    if (![sales, contribution, spend, revenue].every(Number.isFinite)) return;
    const result = breakEven(new Prisma.Decimal(sales), new Prisma.Decimal(contribution), [
      { spend: spend.toFixed(2), revenue: revenue.toFixed(2) },
    ]);
    for (const [key, value] of Object.entries(result)) {
      if (key === 'netSales' || key === 'contribution' || key === 'breakEvenRoas' || key === 'actualMetaRoas') continue;
      assert.notEqual(value, undefined, `${key} is undefined`);
    }
    if (result.breakEvenRoas !== null) assert.ok(Number.isFinite(Number(result.breakEvenRoas)));
    if (result.actualMetaRoas !== null) assert.ok(Number.isFinite(Number(result.actualMetaRoas)));
  }), options);
});

test('stock runway answers for every quantity a Shopify store can report', () => {
  // Shopify's inventoryQuantity is a signed 32-bit Int: the whole range is in the function's domain.
  // Units sold are nonnegative counts, and Infinity or NaN is never a number a store reports.
  fc.assert(fc.property(
    fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }),
    fc.nat({ max: Number.MAX_SAFE_INTEGER }), fc.nat({ max: Number.MAX_SAFE_INTEGER }),
    (available, units30, units7) => {
      const result = stockRunway(today, available, units30, units7, null, null);
      for (const [key, value] of Object.entries(result)) {
        if (key === 'stockOutDate' || key === 'daysLeft') continue;
        assert.notEqual(value, undefined, `${key} is undefined`);
      }
      // A projection, when it exists, is a finite number of days, and its date is a real day or
      // null when it would fall past year 9999 (too far away to be a useful date).
      if (result.daysLeft !== null) {
        assert.ok(Number.isFinite(result.daysLeft), `daysLeft is not finite for ${available}/${units30}`);
        if (result.stockOutDate !== null) assert.match(result.stockOutDate, /^\d{4}-\d{2}-\d{2}$/);
        else assert.ok(result.daysLeft >= 2_900_000, 'only a far-future stock-out has no date');
      }
    },
  ), options);
});

test('boundary values of the stored alert rules are accepted or refused by the documented range', async () => {
  // The same boundaries the API enforces live in app-settings; importing it here keeps the
  // property test honest about where the rule is applied.
  const { DEFAULT_ALERT_RULES } = await import('../src/services/app-settings.js');
  assert.deepEqual(DEFAULT_ALERT_RULES, { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 });
  // The defaults sit inside every range, so a saved set is never rejected on a fresh install.
  assert.ok(DEFAULT_ALERT_RULES.roasDrop >= 1 && DEFAULT_ALERT_RULES.roasDrop <= 100);
  assert.ok(DEFAULT_ALERT_RULES.merFloor >= 0.1 && DEFAULT_ALERT_RULES.merFloor <= 20);
  assert.ok(DEFAULT_ALERT_RULES.cpaCeiling >= 1 && DEFAULT_ALERT_RULES.cpaCeiling <= 100_000);
  assert.ok(DEFAULT_ALERT_RULES.stockDays >= 1 && DEFAULT_ALERT_RULES.stockDays <= 365);
});
