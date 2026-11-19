/**
 * Issue #71 decisions for this slice:
 * - Runway uses the trailing 30 closed reporting days, with 7 days alongside it.
 *   Include out-of-stock days because inventory history is unavailable. Lead time
 *   comes from variant settings, then client defaults, then 14 days.
 * - Net merchandise sales exclude tax and customer-paid shipping, subtract allocated
 *   discounts, and attribute merchandise refunds to the original order day. Reverse
 *   returned units at the same cost. Current Shopify cost wins over the entered
 *   fallback; costs at sale time will require historical line-item sync.
 * - Subtract COGS, one flat fee per order and the applicable percentage of its net
 *   sales. Expense dates are inclusive. Payment fees are blank until entered.
 * - Fixed expenses are a separate period total, prorated by active calendar days
 *   divided by days in each month. They do not enter break-even ROAS.
 * - Use one currency with no FX conversion. Match closed Meta account-day labels to the
 *   same reporting calendar day; stored daily totals cannot be split across timezones.
 * - Break-even is net sales divided by positive contribution before ads. A range
 *   with no positive sales or contribution has no reachable threshold. Actual
 *   ROAS is attributed Meta purchase value divided by Meta spend.
 * - Coverage is the share of positive net merchandise sales with a known unit cost.
 *   Any missing cost on retained units makes the margin an estimate; missing cost
 *   contributes zero to COGS and can make the estimate optimistic.
 * - CAC and its cohort, payback and new-customer decisions are deferred.
 */
import { Prisma } from '../../generated/client.js';

const Decimal = Prisma.Decimal.clone({ precision: 40 });
const dayMs = 86_400_000;

export interface HealthExpense {
  type: string;
  amount: string;
  startDate: string;
  endDate: string | null;
}

interface HealthOrder {
  day: string;
  lines: Array<{ netSales: string; units: number; unitCost: string | null }>;
}

export interface MetaMoney {
  spend: string;
  revenue: string;
}

export function stockRunway(
  today: string, available: number | null, units30: number, units7: number,
  variantLeadTime: number | null, clientLeadTime: number | null,
) {
  const velocity30 = units30 / 30;
  const velocity7 = units7 / 7;
  const leadTimeDays = variantLeadTime ?? clientLeadTime ?? 14;
  const daysLeft = available === null || units30 <= 0 ? null : Math.max(available, 0) * 30 / units30;
  const stockOutMs = daysLeft === null ? null : Date.parse(today) + Math.floor(daysLeft) * dayMs;
  const stockOutDate = stockOutMs === null || stockOutMs >= Date.UTC(10_000, 0, 1)
    ? null : new Date(stockOutMs).toISOString().slice(0, 10);
  return { velocity30, velocity7, daysLeft, stockOutDate, leadTimeDays, belowLeadTime: daysLeft !== null && daysLeft < leadTimeDays };
}

export function actualMetaRoas(meta: MetaMoney[]) {
  const spend = meta.reduce((sum, row) => sum.plus(row.spend), new Decimal(0));
  const revenue = meta.reduce((sum, row) => sum.plus(row.revenue), new Decimal(0));
  return { spend, revenue, ratio: spend.gt(0) ? revenue.div(spend).toFixed() : null };
}

export function breakEven(orders: HealthOrder[], expenses: HealthExpense[], meta: MetaMoney[]) {
  let sales = new Decimal(0);
  let positiveSales = new Decimal(0);
  let coveredSales = new Decimal(0);
  let costs = new Decimal(0);
  let isEstimate = false;
  const variableExpenses = expenses.filter(expense => expense.type !== 'FIXED_MONTHLY');
  for (const order of orders) {
    let orderSales = new Decimal(0);
    for (const line of order.lines) {
      const net = new Decimal(line.netSales);
      orderSales = orderSales.plus(net);
      if (net.gt(0)) positiveSales = positiveSales.plus(net);
      if (line.unitCost !== null) {
        costs = costs.plus(new Decimal(line.unitCost).times(line.units));
        if (net.gt(0)) coveredSales = coveredSales.plus(net);
      } else if (line.units > 0 || net.gt(0)) {
        isEstimate = true;
      }
    }
    sales = sales.plus(orderSales);
    for (const expense of variableExpenses) {
      if (order.day < expense.startDate || (expense.endDate && order.day > expense.endDate)) continue;
      costs = costs.plus(expense.type === 'PER_ORDER_FLAT' ? expense.amount
        : orderSales.times(expense.amount).div(100));
    }
  }

  const contribution = sales.minus(costs);
  const notReachable = !sales.gt(0) || !contribution.gt(0);
  const actual = actualMetaRoas(meta);
  return {
    netSales: sales.toFixed(),
    contribution: contribution.toFixed(),
    breakEvenRoas: notReachable ? null : sales.div(contribution).toFixed(),
    actualMetaRoas: actual.ratio,
    notReachable,
    costCoverage: positiveSales.gt(0) ? coveredSales.times(100).div(positiveSales).toFixed() : null,
    isEstimate,
    belowBreakEven: !notReachable && actual.spend.gt(0)
      && actual.revenue.times(contribution).lt(sales.times(actual.spend)),
  };
}

export function fixedExpenses(expenses: HealthExpense[], from: string, to: string): string {
  let total = new Decimal(0);
  for (const expense of expenses) {
    if (expense.type !== 'FIXED_MONTHLY') continue;
    let start = Date.parse(expense.startDate > from ? expense.startDate : from);
    const end = Date.parse(expense.endDate && expense.endDate < to ? expense.endDate : to);
    while (start <= end) {
      const next = new Date(start);
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + 1);
      const monthEnd = next.getTime() - dayMs;
      const daysInMonth = new Date(monthEnd).getUTCDate();
      const activeDays = (Math.min(monthEnd, end) - start) / dayMs + 1;
      total = total.plus(new Decimal(expense.amount).times(activeDays).div(daysInMonth));
      start = next.getTime();
    }
  }
  return total.toDecimalPlaces(4).toFixed();
}
