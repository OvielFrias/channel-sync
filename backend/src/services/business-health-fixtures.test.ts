import assert from 'node:assert/strict';
import test from 'node:test';
import { businessHealthFixtures, stockRunwayFixtures, type BusinessHealthFixtureInput } from './business-health-fixtures.js';
import { breakEven, stockRunway } from './business-health.js';
import { calculateCac, calculateProfit, type ProfitExpense } from './business-health-profit.js';

function activity(input: BusinessHealthFixtureInput) {
  return {
    orders: input.orders, refunds: input.refunds, fallbackCosts: input.settings.fallbackUnitCostByVariant,
    expenses: input.expenses.map((expense): ProfitExpense => {
      const { startDate, endDate } = expense;
      if (expense.type === 'FIXED_MONTHLY') return { type: expense.type, amount: expense.amount, startDate, endDate };
      return {
        startDate, endDate, category: expense.category,
        type: expense.type === 'PERCENT_REVENUE' ? 'PER_ORDER_PERCENT' : expense.type,
        amount: expense.type === 'PERCENT_REVENUE' ? expense.percent : expense.amount,
      };
    }),
  };
}

test('stock runway matches all worked fixtures', () => {
  for (const [name, { input, expected }] of Object.entries(stockRunwayFixtures)) {
    const { today, available, units30, units7, variantLeadTime, clientLeadTime } = input;
    assert.deepEqual(stockRunway(today, available, units30, units7, variantLeadTime, clientLeadTime), expected, name);
  }
});

test('profit per order matches the worked totals, averages, daily and product breakdowns', () => {
  for (const [name, { input, expected }] of Object.entries(businessHealthFixtures)) {
    if (!expected.profitPerOrder) continue;
    const { profitPerOrder } = calculateProfit(activity(input), input.range, input.metaByDay);
    const { products, unallocated, ...required } = expected.profitPerOrder;
    assert.deepEqual(profitPerOrder, {
      ...required,
      products: products ?? [],
      unallocated: unallocated ?? { netSales: '0.00', contributionBeforeAds: '0.00' },
    }, name);
  }
});

test('break-even and actual Meta ROAS match the worked fixtures', () => {
  for (const [name, { input, expected }] of Object.entries(businessHealthFixtures)) {
    if (!expected.breakEven) continue;
    const { totals, profitPerOrder } = calculateProfit(activity(input), input.range, input.metaByDay);
    const meta = input.metaByDay.map(row => ({ spend: row.spend, revenue: row.attributedPurchaseValue }));
    const { breakEvenRoas, actualMetaRoas, notReachable } = breakEven(totals.netSales, totals.contributionBeforeAds, meta);
    const { netSales, contributionBeforeAds } = profitPerOrder.totals;
    assert.deepEqual({ netSales, contributionBeforeAds, breakEvenRoas, actualMetaRoas, notReachable }, expected.breakEven, name);
  }
});

test('cost coverage matches the worked fixtures', () => {
  for (const [name, { input, expected }] of Object.entries(businessHealthFixtures)) {
    if (!expected.coverage) continue;
    assert.deepEqual(calculateProfit(activity(input), input.range, input.metaByDay).coverage, expected.coverage, name);
  }
});

test('max affordable and actual new-customer CAC match the worked fixtures', () => {
  for (const [name, { input, expected }] of Object.entries(businessHealthFixtures)) {
    if (!expected.cac) continue;
    const data = activity(input);
    const profit = calculateProfit(data, input.range, input.metaByDay);
    assert.deepEqual(calculateCac(data, input.range, {
      ...input.settings, metaSpend: profit.totals.adSpend.toFixed(),
    }), expected.cac, name);
  }
});

test('a same-day line refund removes coverage weight and reverses COGS at the resolved sale cost', () => {
  const input = businessHealthFixtures.partialMonthWithRefunds.input;
  const data = activity(input);
  const { coverage, profitPerOrder } = calculateProfit({
    ...data, refunds: [
      { kind: 'line', orderId: 'april-first', lineId: 'april-blue', day: '2026-04-01', units: 1, netSalesReduction: '40' },
      { kind: 'line', orderId: 'april-first', lineId: 'april-pouch', day: '2026-04-01', units: 1, netSalesReduction: '20' },
    ],
  }, { from: '2026-04-01', to: '2026-04-01' }, []);
  assert.deepEqual(coverage, { positiveSales: '40.00', knownCostSales: '40.00', costCoverage: '100', isEstimate: false });
  assert.equal(profitPerOrder.totals.netSales, '40.00');
  // Sale COGS 30.00 (white 15 stored, blue 15 fallback, pouch unknown) less the blue mug's 15.00 fallback.
  assert.equal(profitPerOrder.totals.cogs, '15.00');
  assert.equal(profitPerOrder.totals.paymentFees, '2.00');
  assert.equal(profitPerOrder.orderCount, 1);
  assert.equal(profitPerOrder.products[0].units, 2);
});
