import type { Prisma } from '../../generated/client.js';
import { prisma } from '../prisma.js';
import { hasShopifyAllOrders } from './shopify-oauth.js';
import { addDays, localMidnightInstant, storeDate } from './shopify-daily.js';
import type { ProfitExpense, ProfitOrder, ProfitRefund } from './business-health-profit.js';

type Range = { from: string; to: string };

export function businessHealthStores(clientId: string) {
  return prisma.integration.findMany({
    where: { clientId, enabled: true, platform: 'shopify', shopifyCredential: { is: { encryptedAccessToken: { not: null } } } },
    select: {
      id: true, currency: true, shopifyOrderSync: true,
      shopifyCredential: { select: { grantedScopes: true } },
    },
    orderBy: { id: 'asc' },
  });
}

type Store = Awaited<ReturnType<typeof businessHealthStores>>[number];

export function hasOrderBackfill(store: Store) {
  const state = store.shopifyOrderSync;
  return !!state?.backfillComplete
    && state.readAllOrdersGranted === hasShopifyAllOrders(store.shopifyCredential?.grantedScopes ?? null);
}

export function eligibleShopifyOrders(stores: Store[]): Prisma.ShopifyOrderWhereInput {
  return { integrationId: { in: stores.map(store => store.id) }, test: false, cancelledAt: null };
}

// Shopify customer IDs are scoped to their originating store.
export const customerKey = (integrationId: string, customerId: string) => integrationId + ':' + customerId;

export async function storedBusinessHealthActivity(
  stores: Store[], salesRanges: Range[], refundRange: Range, reportingTimezone: string,
  options: { guestsOnly?: boolean; ordersFrom?: string } = {},
) {
  const bounds = (range: Range) => ({
    gte: new Date(localMidnightInstant(range.from, reportingTimezone)),
    lt: new Date(localMidnightInstant(addDays(range.to, 1), reportingTimezone)),
  });
  const refundDates = refundRange.from <= refundRange.to ? bounds(refundRange) : undefined;
  const orderDates = salesRanges.filter(range => range.from <= range.to).map(range => ({ processedAt: bounds(range) }));
  if (!stores.length || (!orderDates.length && !refundDates)) return { orders: [], refunds: [] };
  const rows = await prisma.shopifyOrder.findMany({
    where: {
      ...eligibleShopifyOrders(stores),
      ...(options.guestsOnly ? { customerId: null } : {}),
      ...(options.ordersFrom && { processedAt: { gte: new Date(localMidnightInstant(options.ordersFrom, reportingTimezone)) } }),
      OR: [...orderDates, ...(refundDates ? [{ refunds: { some: { processedAt: refundDates } } }] : [])],
    },
    orderBy: [{ processedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, integrationId: true, processedAt: true, customerId: true, currency: true,
      lines: { where: { isGiftCard: false }, orderBy: { id: 'asc' } },
      refunds: {
        where: refundDates ? { processedAt: refundDates } : { id: { in: [] } },
        include: { lines: { where: { orderLine: { isGiftCard: false } } } },
      },
    },
  });

  const orders: (ProfitOrder & { storeId: string })[] = [];
  const refunds: ProfitRefund[] = [];
  for (const row of rows) {
    const day = storeDate(row.processedAt.getTime(), reportingTimezone);
    orders.push({
      id: row.id, day, storeId: row.integrationId, currency: row.currency,
      customerId: row.customerId === null ? null : customerKey(row.integrationId, row.customerId),
      lines: row.lines.map(line => ({
        id: line.id, productId: line.productId, variantId: line.variantId, units: line.quantity,
        netSales: line.discountedSubtotal, storedUnitCost: line.unitCost,
      })),
    });
    for (const refund of row.refunds) {
      const day = storeDate(refund.processedAt.getTime(), reportingTimezone);
      for (const line of refund.lines) {
        refunds.push({ kind: 'line', day, orderId: row.id, lineId: line.orderLineId, units: line.quantity, netSalesReduction: line.subtotal });
      }
      if (refund.standaloneAmount !== '0') {
        refunds.push({ kind: 'standalone', day, orderId: row.id, netSalesReduction: refund.standaloneAmount });
      }
    }
  }
  return { orders, refunds };
}

const expenseCategories = {
  SHIPPING_AND_FULFILMENT: 'shippingAndFulfilment',
  PAYMENT_FEES: 'paymentFees',
  OTHER: 'otherExpenses',
} as const;

export async function businessHealthExpenses(clientId: string, { from, to }: Range): Promise<ProfitExpense[]> {
  const expenses = await prisma.clientExpense.findMany({
    where: { clientId, startDate: { lte: to }, OR: [{ endDate: null }, { endDate: { gte: from } }] },
  });
  return expenses.map(expense => ({ ...expense, category: expenseCategories[expense.category] }));
}

export function businessHealthFallbackCosts(settings: { productKey: string; fallbackUnitCost: string | null }[]) {
  return Object.fromEntries(settings.flatMap(setting => setting.fallbackUnitCost === null
    ? [] : [[setting.productKey, setting.fallbackUnitCost]]));
}
