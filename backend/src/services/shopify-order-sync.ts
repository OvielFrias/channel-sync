import { Prisma } from '../../generated/client.js';
import { prisma } from '../prisma.js';
import { hasShopifyAllOrders } from './shopify-oauth.js';
import { shopifyGraphql } from './shopify-orders.js';

const DAY = 86_400_000;
const OVERLAP = 2 * DAY;
const RECENT_HISTORY = 60 * DAY;
const REQUEST_OPTIONS = { allowMissingUnitCost: true, retryThrottled: true };
const MONEY = '{ shopMoney { amount } }';
const PAGE_INFO = 'pageInfo { hasNextPage endCursor }';
const LINE_FIELDS = `
  id currentQuantity isGiftCard product { id }
  priceAfterAllDiscountsBeforeTaxesSet ${MONEY}
  variant { id inventoryItem { unitCost { amount } } }`;
const LINES = `nodes { ${LINE_FIELDS} } ${PAGE_INFO}`;

const INSTALLATION_QUERY = `#graphql
  query OrderSyncInstallation {
    currentAppInstallation { accessScopes { handle } }
    shop { id createdAt currencyCode }
  }`;

const ORDERS_QUERY = `#graphql
  query OrderSyncOrders($after: String, $search: String!, $sort: OrderSortKeys!) {
    orders(first: 20, after: $after, query: $search, sortKey: $sort) {
      nodes {
        id createdAt processedAt updatedAt cancelledAt test currencyCode customer { id }
        lineItems(first: 5) { ${LINES} }
        refunds { id processedAt totalRefundedSet ${MONEY} duties { amountSet ${MONEY} } }
      }
      ${PAGE_INFO}
    }
  }`;

const LINES_QUERY = `#graphql
  query OrderSyncLines($id: ID!, $after: String!) {
    order(id: $id) { lineItems(first: 50, after: $after) { ${LINES} } }
  }`;

const REFUND_QUERY = `#graphql
  query OrderSyncRefund($id: ID!, $linesAfter: String, $shippingAfter: String, $adjustmentsAfter: String,
    $lines: Boolean!, $shipping: Boolean!, $adjustments: Boolean!) {
    node(id: $id) {
      ... on Refund {
        refundLineItems(first: 25, after: $linesAfter) @include(if: $lines) {
          nodes { id quantity subtotalSet ${MONEY} totalTaxSet ${MONEY} lineItem { ${LINE_FIELDS} } }
          ${PAGE_INFO}
        }
        refundShippingLines(first: 25, after: $shippingAfter) @include(if: $shipping) {
          nodes { subtotalAmountSet ${MONEY} taxAmountSet ${MONEY} }
          ${PAGE_INFO}
        }
        orderAdjustments(first: 25, after: $adjustmentsAfter) @include(if: $adjustments) {
          nodes { taxAmountSet ${MONEY} }
          ${PAGE_INFO}
        }
      }
    }
  }`;

type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Money = { shopMoney: { amount: string } };
type Line = {
  id: string;
  currentQuantity: number;
  isGiftCard: boolean;
  product: { id: string } | null;
  priceAfterAllDiscountsBeforeTaxesSet: Money;
  variant: { id: string; inventoryItem: { unitCost: { amount: string } | null } | null } | null;
};
type RefundLine = { id: string | null; quantity: number; subtotalSet: Money; totalTaxSet: Money; lineItem: Line };
type RefundShipping = { subtotalAmountSet: Money; taxAmountSet: Money };
type Adjustment = { taxAmountSet: Money };
type RefundPage = {
  refundLineItems?: Page<RefundLine>;
  refundShippingLines?: Page<RefundShipping>;
  orderAdjustments?: Page<Adjustment>;
};
type Refund = { id: string; processedAt: string; totalRefundedSet: Money; duties: Array<{ amountSet: Money }> | null };
type Order = {
  id: string; createdAt: string; processedAt: string; updatedAt: string; cancelledAt: string | null;
  test: boolean; currencyCode: string; customer: { id: string } | null; lineItems: Page<Line>; refunds: Refund[];
};

function nextPage<T>(page: Page<T>, current: string | null): string | null {
  if (!page.pageInfo.hasNextPage) return null;
  const cursor = page.pageInfo.endCursor;
  if (!cursor || cursor === current) throw new Error('Shopify order sync received an invalid pagination cursor');
  return cursor;
}

function total(values: Money[]) {
  return values.reduce((sum, value) => sum.plus(value.shopMoney.amount), new Prisma.Decimal(0));
}

async function fetchRefund(integrationId: string, refund: Refund) {
  const lines: RefundLine[] = [];
  const shipping: RefundShipping[] = [];
  const adjustments: Adjustment[] = [];
  let linesAfter: string | null = null, shippingAfter: string | null = null, adjustmentsAfter: string | null = null;
  let first = true;
  do {
    const response: { node: RefundPage | null } = await shopifyGraphql(integrationId, REFUND_QUERY, {
      id: refund.id, linesAfter, shippingAfter, adjustmentsAfter,
      lines: first || !!linesAfter, shipping: first || !!shippingAfter, adjustments: first || !!adjustmentsAfter,
    }, undefined, REQUEST_OPTIONS);
    const { node } = response;
    if (!node || ((first || linesAfter) && !node.refundLineItems)
      || ((first || shippingAfter) && !node.refundShippingLines)
      || ((first || adjustmentsAfter) && !node.orderAdjustments)) {
      throw new Error('Shopify refund disappeared during order sync');
    }
    if (node.refundLineItems) lines.push(...node.refundLineItems.nodes);
    if (node.refundShippingLines) shipping.push(...node.refundShippingLines.nodes);
    if (node.orderAdjustments) adjustments.push(...node.orderAdjustments.nodes);
    linesAfter = node.refundLineItems ? nextPage(node.refundLineItems, linesAfter) : null;
    shippingAfter = node.refundShippingLines ? nextPage(node.refundShippingLines, shippingAfter) : null;
    adjustmentsAfter = node.orderAdjustments ? nextPage(node.orderAdjustments, adjustmentsAfter) : null;
    first = false;
  } while (linesAfter || shippingAfter || adjustmentsAfter);

  const shippingAmount = total(shipping.map(line => line.subtotalAmountSet));
  const taxAmount = total(lines.map(line => line.totalTaxSet)).plus(total(shipping.map(line => line.taxAmountSet)))
    // Shopify's discrepancy adjustments are signed against the calculated refund.
    .minus(total(adjustments.map(adjustment => adjustment.taxAmountSet)));
  const standaloneAmount = new Prisma.Decimal(refund.totalRefundedSet.shopMoney.amount)
    .minus(total(lines.map(line => line.subtotalSet))).minus(shippingAmount).minus(taxAmount)
    .minus(total((refund.duties ?? []).map(duty => duty.amountSet)));
  return {
    shopifyId: refund.id,
    processedAt: new Date(refund.processedAt),
    standaloneAmount: standaloneAmount.toFixed(),
    shippingAmount: shippingAmount.toFixed(),
    taxAmount: taxAmount.toFixed(),
    lines,
  };
}

async function fetchOrderDetails(integrationId: string, order: Order) {
  const lines = new Map(order.lineItems.nodes.map(line => [line.id, line]));
  let after = nextPage(order.lineItems, null);
  while (after) {
    const { order: next }: { order: { lineItems: Page<Line> } | null } =
      await shopifyGraphql(integrationId, LINES_QUERY, { id: order.id, after }, undefined, REQUEST_OPTIONS);
    if (!next) throw new Error('Shopify order disappeared during order sync');
    for (const line of next.lineItems.nodes) lines.set(line.id, line);
    after = nextPage(next.lineItems, after);
  }
  const refunds = [];
  const refunded = new Map<string, { quantity: number; subtotal: Prisma.Decimal }>();
  for (const refund of order.refunds) {
    const details = await fetchRefund(integrationId, refund);
    refunds.push(details);
    for (const line of details.lines) {
      const id = line.lineItem.id;
      if (!lines.has(id)) lines.set(id, line.lineItem);
      const previous = refunded.get(id) ?? { quantity: 0, subtotal: new Prisma.Decimal(0) };
      refunded.set(id, { quantity: previous.quantity + line.quantity, subtotal: previous.subtotal.plus(line.subtotalSet.shopMoney.amount) });
    }
  }
  return { lines, refunds, refunded };
}

async function storeOrder(
  integrationId: string, encryptedAccessToken: string, order: Order, syncStartedAt: Date,
) {
  const { lines, refunds, refunded } = await fetchOrderDetails(integrationId, order);
  const processedAt = new Date(order.processedAt);
  const shopifyUpdatedAt = new Date(order.updatedAt);
  const orderData = {
    createdAt: new Date(order.createdAt), processedAt, shopifyUpdatedAt,
    cancelledAt: order.cancelledAt ? new Date(order.cancelledAt) : null,
    test: order.test, currency: order.currencyCode,
  };
  const age = syncStartedAt.getTime() - processedAt.getTime();
  const recent = age >= 0 && age <= OVERLAP;
  await prisma.$transaction(async db => {
    await connectedInstallation(db, integrationId, encryptedAccessToken);
    const where = { integrationId_shopifyId: { integrationId, shopifyId: order.id } };
    const existing = await db.shopifyOrder.findUnique({
      where, include: { lines: { select: { shopifyId: true, variantId: true, productId: true, unitCost: true } } },
    });
    if (existing && existing.shopifyUpdatedAt > shopifyUpdatedAt) return;
    const customerId = order.customer?.id ?? null;
    // A customers/redact webhook names the customer, the orders, or both; either keeps the customer off this order.
    const customerRedacted = existing?.customerRedacted
      || !!await db.shopifyRedactedOrder.findUnique({ where: { integrationId_orderId: { integrationId, orderId: order.id } } })
      || (customerId !== null && !!await db.shopifyRedactedCustomer.findUnique({
        where: { integrationId_customerId: { integrationId, customerId } },
      }));
    const data = { ...orderData, customerId: customerRedacted ? null : customerId, customerRedacted };
    const saved = await db.shopifyOrder.upsert({
      where, create: { integrationId, shopifyId: order.id, ...data }, update: data,
    });
    const orderId = saved.id;
    const previousLines = new Map(existing?.lines.map(line => [line.shopifyId, line]));
    const lineIds = new Map<string, string>();
    for (const [shopifyId, line] of lines) {
      const previous = previousLines.get(shopifyId);
      const reversed = refunded.get(shopifyId);
      // Shopify's current subtotal and quantity already exclude refunds and removals.
      // Add back line refunds so reporting can reverse them on their own date.
      const lineData = {
        variantId: line.variant?.id ?? previous?.variantId ?? null,
        productId: line.product?.id ?? previous?.productId ?? null,
        quantity: line.currentQuantity + (reversed?.quantity ?? 0),
        discountedSubtotal: new Prisma.Decimal(line.priceAfterAllDiscountsBeforeTaxesSet.shopMoney.amount)
          .plus(reversed?.subtotal ?? 0).toFixed(),
        isGiftCard: line.isGiftCard,
      };
      const unitCost = line.variant?.inventoryItem?.unitCost?.amount ?? null;
      const { id } = await db.shopifyOrderLine.upsert({
        where: { orderId_shopifyId: { orderId, shopifyId } },
        create: {
          ...lineData, orderId, shopifyId, unitCost,
          costSource: unitCost === null ? 'none' : recent ? 'shopify_at_sync' : 'shopify_backfill',
        },
        update: lineData,
        select: { id: true },
      });
      if (recent && unitCost !== null && previous?.unitCost === null) {
        await db.shopifyOrderLine.updateMany({ where: { id, unitCost: null }, data: { unitCost, costSource: 'shopify_at_sync' } });
      }
      lineIds.set(shopifyId, id);
    }
    // Preserve the cost snapshot even if an edit drops a line from Shopify's
    // connection entirely. Refund-referenced lines are included in `lines`.
    for (const shopifyId of previousLines.keys()) {
      if (lines.has(shopifyId)) continue;
      await db.shopifyOrderLine.update({
        where: { orderId_shopifyId: { orderId, shopifyId } },
        data: { quantity: 0, discountedSubtotal: '0' },
      });
    }
    for (const { lines: refundLines, shopifyId, ...refundData } of refunds) {
      const refund = await db.shopifyRefund.upsert({
        where: { orderId_shopifyId: { orderId, shopifyId } },
        create: { ...refundData, orderId, shopifyId }, update: refundData,
      });
      const occurrences = new Map<string, number>();
      for (const line of refundLines) {
        const original = line.lineItem.id;
        const occurrence = (occurrences.get(original) ?? 0) + 1;
        occurrences.set(original, occurrence);
        // The Admin API permits a null refund line ID.
        const sourceKey = line.id ?? `line:${original}:${occurrence}`;
        const data = {
          shopifyId: line.id, orderLineId: lineIds.get(original)!,
          quantity: line.quantity, subtotal: line.subtotalSet.shopMoney.amount,
        };
        await db.shopifyRefundLine.upsert({
          where: { refundId_sourceKey: { refundId: refund.id, sourceKey } },
          create: { ...data, refundId: refund.id, sourceKey }, update: data,
        });
      }
    }
  });
}

async function connectedInstallation(db: Prisma.TransactionClient, integrationId: string, token: string) {
  return db.shopifyCredential.findFirstOrThrow({
    where: { integrationId, encryptedAccessToken: token, integration: { enabled: true, platform: 'shopify' } },
    select: { grantedScopes: true },
  });
}

export async function syncShopifyOrderHistory(integrationId: string, now = new Date()) {
  const credential = await prisma.shopifyCredential.findUniqueOrThrow({
    where: { integrationId }, select: { encryptedAccessToken: true, grantedScopes: true, shopifyShopId: true },
  });
  const token = credential.encryptedAccessToken;
  if (!token) throw new Error('Shopify store is not connected');
  const { currentAppInstallation, shop } = await shopifyGraphql<{
    currentAppInstallation: { accessScopes: Array<{ handle: string }> };
    shop: { id?: string; createdAt: string; currencyCode: string };
  }>(integrationId, INSTALLATION_QUERY, {}, undefined, REQUEST_OPTIONS);
  // Stores connected before the shop id was recorded at install get it here; it binds uninstall webhooks.
  const shopId = /^gid:\/\/shopify\/Shop\/([1-9]\d{0,19})$/.exec(shop.id ?? '')?.[1];
  if (shopId && !credential.shopifyShopId) {
    await prisma.shopifyCredential.updateMany({ where: { integrationId, encryptedAccessToken: token, shopifyShopId: null }, data: { shopifyShopId: shopId } });
  }
  const scopes = currentAppInstallation.accessScopes.map(scope => scope.handle).join(',');
  const readAllOrdersGranted = hasShopifyAllOrders(scopes);
  if (readAllOrdersGranted !== hasShopifyAllOrders(credential.grantedScopes)) {
    const { count } = await prisma.shopifyCredential.updateMany({
      where: { integrationId, encryptedAccessToken: token }, data: { grantedScopes: scopes },
    });
    if (!count) throw new Error('Shopify install changed during order sync');
  }

  const state = await prisma.shopifyOrderSync.findUnique({ where: { integrationId } });
  const recentStart = now.getTime() - RECENT_HISTORY;
  const backfill = !state?.backfillComplete || state.readAllOrdersGranted !== readAllOrdersGranted
    || (!readAllOrdersGranted && state.lastSyncCursor.getTime() < recentStart);
  let from = backfill ? (readAllOrdersGranted ? 0 : recentStart) : state.lastSyncCursor.getTime() - OVERLAP;
  const field = backfill ? 'created_at' : 'updated_at';
  const sort = backfill ? 'CREATED_AT' : 'UPDATED_AT';
  const until = now.toISOString();
  let ordersSynced = 0;
  let after: string | null = null;
  let scanned = 0;
  do {
    const search = `${field}:>='${new Date(from).toISOString()}' ${field}:<'${until}'`;
    const { orders }: { orders: Page<Order> } =
      await shopifyGraphql(integrationId, ORDERS_QUERY, { after, search, sort }, undefined, REQUEST_OPTIONS);
    after = nextPage(orders, after);
    scanned += orders.nodes.length;
    for (const order of orders.nodes) {
      await storeOrder(integrationId, token, order, now);
      ordersSynced++;
    }
    // Restart the connection before Shopify's 25,000-node cap. Replay the
    // boundary second so orders that share a timestamp can never be skipped.
    if (after && scanned >= 24_000) {
      const last = orders.nodes.at(-1);
      const lastTimestamp = last ? Date.parse(backfill ? last.createdAt : last.updatedAt) : NaN;
      const boundary = Math.floor(lastTimestamp / 1_000) * 1_000;
      if (!(boundary > from)) throw new Error('Shopify order sync cannot advance beyond its pagination limit');
      from = boundary;
      scanned = 0;
      after = null;
      continue;
    }
    if (!after) break;
  } while (true);
  await prisma.$transaction(async db => {
    const current = await connectedInstallation(db, integrationId, token);
    if (hasShopifyAllOrders(current.grantedScopes) !== readAllOrdersGranted) throw new Error('Shopify scopes changed during order sync');
    if (shop.currencyCode) {
      await db.integration.updateMany({
        where: { id: integrationId, OR: [{ currency: null }, { currency: { not: shop.currencyCode } }] },
        data: { currency: shop.currencyCode },
      });
    }
    const { _min } = await db.shopifyOrder.aggregate({ where: { integrationId }, _min: { processedAt: true } });
    const next = {
      readAllOrdersGranted,
      backfillComplete: true,
      historyComplete: backfill ? readAllOrdersGranted || Date.parse(shop.createdAt) >= recentStart : state.historyComplete,
      oldestOrderAt: _min.processedAt,
      lastSyncCursor: now,
    };
    await db.shopifyOrderSync.upsert({ where: { integrationId }, create: { integrationId, ...next }, update: next });
  });
  return { ordersSynced, backfill, readAllOrdersGranted };
}
