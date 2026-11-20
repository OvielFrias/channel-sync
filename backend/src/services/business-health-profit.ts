import type { Prisma } from '../../generated/client.js';
import { Decimal, fixedExpenseTotal, type HealthExpense } from './business-health.js';
import { addDays } from './shopify-daily.js';

export const paybackWindows = [30, 60, 90, 180, 365] as const;
export const defaultPaybackDays = 90;

export interface ProfitOrder {
  id: string;
  day: string;
  customerId: string | null;
  currency?: string;
  isTest?: boolean;
  isCancelled?: boolean;
  lines: readonly {
    id: string;
    productId: string | null;
    variantId: string | null;
    units: number;
    netSales: string;
    storedUnitCost: string | null;
  }[];
}

export type ProfitRefund = { day: string; orderId: string; netSalesReduction: string } & (
  | { kind: 'line'; lineId: string; units: number }
  | { kind: 'standalone' }
);

const expenseCategories = ['shippingAndFulfilment', 'paymentFees', 'otherExpenses'] as const;
type ExpenseCategory = typeof expenseCategories[number];
export interface ProfitExpense extends HealthExpense {
  category?: ExpenseCategory;
}

interface Activity {
  orders: readonly ProfitOrder[];
  refunds: readonly ProfitRefund[];
  expenses: readonly ProfitExpense[];
  fallbackCosts?: Readonly<Record<string, string>>;
}

type Range = { from: string; to: string };
const inRange = (day: string, range: Range) => day >= range.from && day <= range.to;
const zero = () => new Decimal(0);
const money = (amount: Prisma.Decimal) => amount.toFixed(2);
const eligible = (order: ProfitOrder) => !order.isTest && !order.isCancelled;
const salesOnOrder = (order: ProfitOrder) => order.lines.reduce((total, line) => total.plus(line.netSales), zero());

type ExpenseAmounts = Record<ExpenseCategory, Prisma.Decimal>;

interface Entry {
  day: string;
  // A null line denotes a standalone adjustment. Deleted products can have a line with no product ID.
  lineId: string | null;
  productId: string | null;
  soldUnits: number;
  refundedUnits: number;
  knownCost: boolean;
  sales: Prisma.Decimal;
  cogs: Prisma.Decimal;
  expenses: ExpenseAmounts;
}

function contribution(entry: Entry) {
  return expenseCategories.reduce((amount, key) => amount.minus(entry.expenses[key]), entry.sales.minus(entry.cogs));
}

function ledger(activity: Activity) {
  const entries: Entry[] = [];
  const countedOrders: ProfitOrder[] = [];
  const lines = new Map<string, { orderId: string; line: ProfitOrder['lines'][number]; unitCost: string | null }>();
  const orders = new Set<string>();
  const expensesByDay = new Map<string, { flat: ExpenseAmounts; rate: ExpenseAmounts }>();
  const zeroExpenses = (): ExpenseAmounts => ({ shippingAndFulfilment: zero(), paymentFees: zero(), otherExpenses: zero() });
  function expensesOn(day: string) {
    const cached = expensesByDay.get(day);
    if (cached) return cached;
    const flat = zeroExpenses();
    const rate = zeroExpenses();
    for (const expense of activity.expenses) {
      if (expense.type === 'FIXED_MONTHLY' || day < expense.startDate || (expense.endDate && day > expense.endDate)) continue;
      const category = expense.category ?? 'otherExpenses';
      const target = expense.type === 'PER_ORDER_FLAT' ? flat : rate;
      target[category] = target[category].plus(expense.amount);
    }
    const result = { flat, rate };
    expensesByDay.set(day, result);
    return result;
  }

  function addEntry(
    day: string, lineId: string | null, productId: string | null, sales: Prisma.Decimal,
    cogs: Prisma.Decimal, knownCost: boolean, soldUnits: number, refundedUnits: number,
    flat = zeroExpenses(),
  ) {
    const { rate } = expensesOn(day);
    for (const key of expenseCategories) flat[key] = flat[key].plus(sales.times(rate[key]).div(100));
    entries.push({ day, lineId, productId, sales, cogs, knownCost, soldUnits, refundedUnits, expenses: flat });
  }

  for (const order of activity.orders) {
    if (!eligible(order)) continue;
    orders.add(order.id);
    const orderSales = salesOnOrder(order);
    if (orderSales.gt(0)) countedOrders.push(order);
    const { flat } = expensesOn(order.day);
    const remaining = { ...flat };
    const lastPaidLine = order.lines.findLastIndex(line => !new Decimal(line.netSales).isZero());
    for (const [index, line] of order.lines.entries()) {
      const unitCost = line.storedUnitCost ?? (line.variantId == null ? null : activity.fallbackCosts?.[line.variantId]) ?? null;
      const sales = new Decimal(line.netSales);
      const allocation = zeroExpenses();
      if (orderSales.gt(0) && !sales.isZero()) {
        for (const key of expenseCategories) {
          // Assign the division remainder to the final paid line so allocations sum to the flat fee.
          allocation[key] = index === lastPaidLine ? remaining[key] : sales.times(flat[key]).div(orderSales);
          remaining[key] = remaining[key].minus(allocation[key]);
        }
      }
      lines.set(line.id, { orderId: order.id, line, unitCost });
      addEntry(order.day, line.id, line.productId, sales, new Decimal(unitCost ?? 0).times(line.units),
        unitCost !== null, line.units, 0, allocation);
    }
  }

  for (const refund of activity.refunds) {
    if (!orders.has(refund.orderId)) continue;
    const sales = new Decimal(refund.netSalesReduction).negated();
    if (refund.kind === 'standalone') {
      addEntry(refund.day, null, null, sales, zero(), false, 0, 0);
    } else {
      const original = lines.get(refund.lineId);
      if (!original || original.orderId !== refund.orderId) continue;
      // Reverse at the same resolved cost the sale used (stored, else fallback), so a
      // refunded unit never leaves its fallback cost behind in COGS.
      const cogs = new Decimal(original.unitCost ?? 0).times(-refund.units);
      addEntry(refund.day, refund.lineId, original.line.productId, sales, cogs, original.unitCost !== null, 0, refund.units);
    }
  }

  return { entries, countedOrders };
}

const coveragePercent = (knownCostSales: Prisma.Decimal, positiveSales: Prisma.Decimal) =>
  positiveSales.gt(0) ? knownCostSales.times(100).div(positiveSales).toFixed() : null;

const amountKeys = [
  'netSales', 'cogs', ...expenseCategories, 'contributionBeforeAds', 'adSpend', 'contributionAfterAds', 'fixedCosts', 'netProfit',
] as const;
type AmountKey = typeof amountKeys[number];
const amountsByKey = <T>(value: (key: AmountKey) => T) =>
  Object.fromEntries(amountKeys.map(key => [key, value(key)])) as Record<AmountKey, T>;

export function calculateProfit(
  activity: Activity, range: Range,
  metaByDay: readonly { day: string; spend: string }[],
  metaCurrencyMismatch = false,
) {
  const { entries, countedOrders } = ledger(activity);
  const days = new Map<string, { amounts: Record<AmountKey, Prisma.Decimal>; orderCount: number }>();
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
    days.set(day, { amounts: amountsByKey(zero), orderCount: 0 });
    if (day === range.to) break;
  }
  for (const order of countedOrders) {
    const day = days.get(order.day);
    if (day) day.orderCount++;
  }
  for (const row of metaByDay) {
    const day = days.get(row.day);
    if (day) day.amounts.adSpend = day.amounts.adSpend.plus(row.spend);
  }

  const products = new Map<string | null, {
    units: number; sales: Prisma.Decimal; cogs: Prisma.Decimal; contribution: Prisma.Decimal;
    positiveSales: Prisma.Decimal; knownCostSales: Prisma.Decimal;
  }>();
  const lineDays = new Map<string, { entry: Entry; sales: Prisma.Decimal; retainedUnits: number }>();
  let unallocatedSales = zero();
  let unallocatedContribution = zero();

  for (const entry of entries) {
    const amounts = days.get(entry.day)?.amounts;
    if (!amounts) continue;
    const entryContribution = contribution(entry);
    amounts.netSales = amounts.netSales.plus(entry.sales);
    amounts.cogs = amounts.cogs.plus(entry.cogs);
    for (const key of expenseCategories) amounts[key] = amounts[key].plus(entry.expenses[key]);
    if (entry.lineId === null) {
      unallocatedSales = unallocatedSales.plus(entry.sales);
      unallocatedContribution = unallocatedContribution.plus(entryContribution);
      continue;
    }
    const product = products.get(entry.productId) ?? {
      units: 0, sales: zero(), cogs: zero(), contribution: zero(), positiveSales: zero(), knownCostSales: zero(),
    };
    product.units += entry.soldUnits;
    product.sales = product.sales.plus(entry.sales);
    product.cogs = product.cogs.plus(entry.cogs);
    product.contribution = product.contribution.plus(entryContribution);
    products.set(entry.productId, product);

    const key = entry.day + ':' + entry.lineId;
    const lineDay = lineDays.get(key) ?? { entry, sales: zero(), retainedUnits: 0 };
    lineDay.sales = lineDay.sales.plus(entry.sales);
    lineDay.retainedUnits += entry.soldUnits - entry.refundedUnits;
    lineDays.set(key, lineDay);
  }

  let positiveSales = zero();
  let knownCostSales = zero();
  let isEstimate = false;
  for (const { entry, sales, retainedUnits } of lineDays.values()) {
    if (!entry.knownCost && (sales.gt(0) || retainedUnits > 0)) isEstimate = true;
    if (!sales.gt(0)) continue;
    const product = products.get(entry.productId)!;
    positiveSales = positiveSales.plus(sales);
    product.positiveSales = product.positiveSales.plus(sales);
    if (entry.knownCost) {
      knownCostSales = knownCostSales.plus(sales);
      product.knownCostSales = product.knownCostSales.plus(sales);
    }
  }

  const totals = amountsByKey(zero);
  let orderCount = 0;
  const withhold = (key: AmountKey) => metaCurrencyMismatch
    && (key === 'adSpend' || key === 'contributionAfterAds' || key === 'netProfit');
  const daily = Array.from(days, ([day, row]) => {
    const { amounts } = row;
    amounts.contributionBeforeAds = expenseCategories.reduce((sum, key) => sum.minus(amounts[key]), amounts.netSales.minus(amounts.cogs));
    amounts.contributionAfterAds = amounts.contributionBeforeAds.minus(amounts.adSpend);
    amounts.fixedCosts = fixedExpenseTotal(activity.expenses, day, day);
    amounts.netProfit = amounts.contributionAfterAds.minus(amounts.fixedCosts);
    for (const key of amountKeys) totals[key] = totals[key].plus(amounts[key]);
    orderCount += row.orderCount;
    return { day, orderCount: row.orderCount, amounts: amountsByKey(key => withhold(key) ? null : money(amounts[key])) };
  });

  totals.fixedCosts = fixedExpenseTotal(activity.expenses, range.from, range.to);
  totals.netProfit = totals.contributionAfterAds.minus(totals.fixedCosts);

  const productBreakdown = Array.from(products, ([productId, product]) => ({
    productId, units: product.units, netSales: money(product.sales), cogs: money(product.cogs),
    contributionBeforeAds: money(product.contribution),
    costCoverage: coveragePercent(product.knownCostSales, product.positiveSales),
  }));
  return {
    totals,
    profitPerOrder: {
      orderCount, totals: amountsByKey(key => withhold(key) ? null : money(totals[key])),
      perOrder: amountsByKey(key => !orderCount || withhold(key) || key === 'fixedCosts' || key === 'netProfit'
        ? null : money(totals[key].div(orderCount))),
      daily, products: productBreakdown,
      unallocated: { netSales: money(unallocatedSales), contributionBeforeAds: money(unallocatedContribution) },
    },
    coverage: {
      positiveSales: money(positiveSales), knownCostSales: money(knownCostSales),
      costCoverage: coveragePercent(knownCostSales, positiveSales), isEstimate,
    },
  };
}

export function calculateCac(activity: Activity, range: Range, options: {
  fullOrderHistoryStored: boolean;
  oldestShopOrderDay: string | null;
  paybackDays?: number;
  metaSpend: string | null;
  currency?: string | null;
  firstOrderDays?: ReadonlyMap<string, string>;
}) {
  const guestOrdersExcluded = activity.orders.filter(order => eligible(order) && order.customerId === null
    && inRange(order.day, range)).length;
  if (!options.fullOrderHistoryStored) {
    return {
      guestOrdersExcluded, newCustomers: null, actualNewCustomerCac: null,
      maxAffordableCac: null, cohortSize: null, isFirstOrderFloor: null, reason: 'history_unavailable',
    };
  }

  const paybackDays = options.paybackDays ?? defaultPaybackDays;
  const cohortEnd = addDays(range.to, -paybackDays);
  const cohortRange = { from: addDays(cohortEnd, -364), to: cohortEnd };
  const firstOrders = new Map<string, ProfitOrder>();
  for (const order of activity.orders) {
    if (!eligible(order) || order.customerId === null) continue;
    const firstDay = options.firstOrderDays?.get(order.customerId);
    if (options.firstOrderDays && order.day !== firstDay) continue;
    const previous = firstOrders.get(order.customerId);
    if (!previous || order.day < previous.day) firstOrders.set(order.customerId, order);
  }

  const newCustomers = [...firstOrders.values()].filter(order => inRange(order.day, range));
  const mature = [...firstOrders.values()].filter(order => inRange(order.day, cohortRange));
  const isFirstOrderFloor = mature.length < 30 || !options.oldestShopOrderDay || options.oldestShopOrderDay > cohortEnd;
  const cohort = isFirstOrderFloor ? newCustomers : mature;
  const cohortByCustomer = new Map(cohort.map(order => [order.customerId, order]));
  const windows = new Map<string, Range>();
  const currencies = new Set(options.currency ? [options.currency] : []);
  const orders = activity.orders.filter(order => {
    const first = order.customerId === null ? undefined : cohortByCustomer.get(order.customerId);
    if (!first || !eligible(order)) return false;
    const window = isFirstOrderFloor ? range : { from: first.day, to: addDays(first.day, paybackDays - 1) };
    if (isFirstOrderFloor ? order.id !== first.id : !inRange(order.day, window)) return false;
    windows.set(order.id, window);
    if (order.currency) currencies.add(order.currency);
    return true;
  });
  const refunds = activity.refunds.filter(refund => {
    const window = windows.get(refund.orderId);
    return window && inRange(refund.day, window);
  });
  const total = ledger({ ...activity, orders, refunds }).entries.reduce((sum, entry) => sum.plus(contribution(entry)), zero());

  return {
    guestOrdersExcluded, newCustomers: newCustomers.length,
    actualNewCustomerCac: newCustomers.length && options.metaSpend !== null
      ? money(new Decimal(options.metaSpend).div(newCustomers.length)) : null,
    maxAffordableCac: cohort.length && currencies.size <= 1 ? money(total.div(cohort.length)) : null,
    cohortSize: cohort.length, isFirstOrderFloor, reason: null,
  };
}
