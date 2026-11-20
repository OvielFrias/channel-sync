import { test } from 'node:test';
import assert from 'node:assert/strict';
import { breakEven as calculateBreakEven, stockRunway, fixedExpenses, type MetaMoney } from './business-health.js';
import { calculateProfit } from './business-health-profit.js';

const order = {
  day: '2026-11-10',
  lines: [{ netSales: '100.00', units: 2, unitCost: '20.00' }],
};
const expenses = [
  { type: 'PER_ORDER_FLAT', amount: '5', startDate: '2026-11-01', endDate: '2026-11-10' },
  { type: 'PER_ORDER_PERCENT', amount: '5', startDate: '2026-11-10', endDate: null },
  { type: 'FIXED_MONTHLY', amount: '300', startDate: '2026-11-01', endDate: null },
];

function breakEven(
  orders: { day: string; lines: { netSales: string; units: number; unitCost: string | null }[] }[],
  activeExpenses: typeof expenses,
  meta: MetaMoney[],
) {
  const day = orders[0]?.day ?? '2026-11-10';
  const { totals, coverage } = calculateProfit({
    orders: orders.map((value, index) => ({
      ...value, id: String(index), customerId: null,
      lines: value.lines.map((line, lineIndex) => ({
        ...line, id: index + ':' + lineIndex, productId: null, variantId: null, storedUnitCost: line.unitCost,
      })),
    })),
    expenses: activeExpenses, refunds: [],
  }, { from: day, to: day }, []);
  return { ...calculateBreakEven(totals.netSales, totals.contributionBeforeAds, meta),
    costCoverage: coverage.costCoverage, isEstimate: coverage.isEstimate };
}

test('margin uses effective expenses, decimal money and same-period Meta totals', () => {
  assert.deepEqual(breakEven([order], expenses, [{ spend: '30.1', revenue: '60.2' }]), {
    netSales: '100', contribution: '50', breakEvenRoas: '2', actualMetaRoas: '2',
    notReachable: false, costCoverage: '100', isEstimate: false, belowBreakEven: false,
  });
  assert.equal(fixedExpenses(expenses, '2026-11-10', '2026-11-12'), '30');
});

test('flat expense expires after its inclusive end day', () => {
  assert.equal(breakEven([{ ...order, day: '2026-11-11' }], expenses, []).contribution, '55');
});

test('no sales or spend has no ratio or coverage', () => {
  assert.deepEqual(breakEven([], [], []), {
    netSales: '0', contribution: '0', breakEvenRoas: null, actualMetaRoas: null,
    notReachable: true, costCoverage: null, isEstimate: false, belowBreakEven: false,
  });
});

test('missing cost reports revenue coverage and an optimistic estimate', () => {
  const result = breakEven([{ ...order, lines: [...order.lines, { netSales: '100', units: 1, unitCost: null }] }], [], []);
  assert.equal(result.costCoverage, '50');
  assert.equal(result.contribution, '160');
  assert.equal(result.isEstimate, true);
});

for (const unitCost of ['50', '51']) {
  test(`margin at unit cost ${unitCost} is not reachable`, () => {
    const result = breakEven([{ ...order, lines: [{ ...order.lines[0], unitCost }] }], [], [{ spend: '20', revenue: '10' }]);
    assert.equal(result.notReachable, true);
    assert.equal(result.breakEvenRoas, null);
    assert.equal(result.belowBreakEven, false);
  });
}

test('compares actual and required ratios without rounding through Float', () => {
  const result = breakEven([order], expenses, [{ spend: '50', revenue: '99.99999999999999999' }]);
  assert.equal(result.belowBreakEven, true);
  assert.equal(result.actualMetaRoas, '1.9999999999999999998');
});

test('runway uses both windows and resolves lead time in priority order', () => {
  assert.deepEqual(stockRunway('2026-11-18', 21, 60, 21, null, null), {
    velocity30: 2, velocity7: 3, daysLeft: 10.5, stockOutDate: '2026-11-28', leadTimeDays: 14, belowLeadTime: true,
  });
  assert.equal(stockRunway('2026-11-18', 21, 60, 21, null, 7).belowLeadTime, false);
  assert.equal(stockRunway('2026-11-18', 21, 60, 21, 0, 14).leadTimeDays, 0);
});

test('no velocity and untracked stock have no projection, oversold stock runs out today', () => {
  assert.equal(stockRunway('2026-11-18', 10, 0, 0, null, null).daysLeft, null);
  assert.equal(stockRunway('2026-11-18', null, 60, 21, null, null).daysLeft, null);
  assert.equal(stockRunway('2026-11-18', -5, 60, 21, null, null).stockOutDate, '2026-11-18');
  assert.equal(stockRunway('2026-11-18', 2_147_483_647, 1, 1, null, null).stockOutDate, null);
});
