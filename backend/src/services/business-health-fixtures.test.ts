import assert from 'node:assert/strict';
import test from 'node:test';
import { businessHealthFixtures } from './business-health-fixtures.js';

function cents(amount: string): bigint {
  return BigInt(amount.replace('.', ''));
}

test('Business Health fixtures reconcile daily totals and per-order averages', () => {
  for (const [name, { expected }] of Object.entries(businessHealthFixtures)) {
    const profit = expected.profitPerOrder;
    if (!profit) continue;

    const { daily, orderCount, totals, perOrder } = profit;
    assert.equal(daily.reduce((sum, day) => sum + day.orderCount, 0), orderCount, name);
    for (const key of Object.keys(totals) as Array<keyof typeof totals>) {
      const label = `${name}.${key}`;
      const total = cents(totals[key]);
      assert.equal(daily.reduce((sum, day) => sum + cents(day.amounts[key]), 0n), total, label);
      if (orderCount === 0 || key === 'fixedCosts' || key === 'netProfit') {
        assert.equal(perOrder[key], null, label);
      } else {
        const orders = BigInt(orderCount);
        const magnitude = total < 0n ? -total : total;
        const rounded = (magnitude + orders / 2n) / orders;
        const average = perOrder[key];
        assert.ok(average !== null, label);
        assert.equal(cents(average), total < 0n ? -rounded : rounded, label);
      }
    }
  }
});
