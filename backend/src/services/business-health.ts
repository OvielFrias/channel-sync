import { Prisma } from '../../generated/client.js';

export const Decimal = Prisma.Decimal.clone({ precision: 40 });
const dayMs = 86_400_000;

export interface HealthExpense {
  type: string;
  amount: string;
  startDate: string;
  endDate: string | null;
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

export function breakEven(sales: Prisma.Decimal, contribution: Prisma.Decimal, meta: MetaMoney[]) {
  const notReachable = !sales.gt(0) || !contribution.gt(0);
  const actual = actualMetaRoas(meta);
  return {
    netSales: sales.toFixed(),
    contribution: contribution.toFixed(),
    breakEvenRoas: notReachable ? null : sales.div(contribution).toFixed(),
    actualMetaRoas: actual.ratio,
    notReachable,
    belowBreakEven: !notReachable && actual.spend.gt(0)
      && actual.revenue.times(contribution).lt(sales.times(actual.spend)),
  };
}

export function fixedExpenseTotal(expenses: readonly HealthExpense[], from: string, to: string) {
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
  return total;
}

export function fixedExpenses(expenses: readonly HealthExpense[], from: string, to: string): string {
  return fixedExpenseTotal(expenses, from, to).toDecimalPlaces(4).toFixed();
}
