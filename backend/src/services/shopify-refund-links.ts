import { prisma } from '../prisma.js';
import { shopifyGraphql } from './shopify-orders.js';

/**
 * Refund amounts (refund_amount metrics) name the order they refund in parentKey, so a customer data
 * export finds an amount stored before its refund details were. Amounts imported before that link
 * existed (migration 20261120000800) have none, and a re-sync only links the refunds still inside the
 * sync window. This links the rest: first from refund details already stored, then by asking Shopify
 * which order each remaining refund belongs to. It only fills a missing link, never replaces one, and
 * never links a refund to an order Shopify asked to redact.
 */
export type RefundLinkResult = { linkedFromHistory: number; linkedFromShopify: number; failedLookups: number; unresolved: number };

const REFUND_KEY = /^refund:([1-9]\d{0,19})$/;
const ORDER_GID = /^gid:\/\/shopify\/Order\/([1-9]\d{0,19})$/;
const READ_PAGE = 500;
const LOOKUP_PAGE = 50;

const REFUND_ORDERS_QUERY = `#graphql
  query RefundOrders($ids: [ID!]!) {
    nodes(ids: $ids) { ... on Refund { id order { id } } }
  }`;

type RefundOrdersResponse = { nodes: Array<{ id?: string; order?: { id?: string } | null } | null> };
type Candidate = { id: string; refundGid: string };
type Installation = { token: string | null; clientId: string; sourceAccountId: string };

/** Unlinked refund amounts after `afterId`, in id order. Malformed keys are skipped (and stay unresolved). */
async function unlinkedPage(integrationId: string, afterId: string | null, take: number): Promise<{ rows: Candidate[]; lastId: string | null }> {
  const rows = await prisma.metric.findMany({
    where: { integrationId, metricKey: 'refund_amount', isMock: false, parentKey: null, ...(afterId ? { id: { gt: afterId } } : {}) },
    select: { id: true, sourceKey: true }, orderBy: { id: 'asc' }, take,
  });
  return {
    rows: rows.flatMap(row => {
      const refund = REFUND_KEY.exec(row.sourceKey)?.[1];
      return refund ? [{ id: row.id, refundGid: 'gid://shopify/Refund/' + refund }] : [];
    }),
    lastId: rows.at(-1)?.id ?? null,
  };
}

/** Throws unless the store is still enabled, not erased, and on the installation the backfill started with. */
async function assertSameInstallation(db: Pick<typeof prisma, 'integration'>, integrationId: string, installation: Installation) {
  const current = await db.integration.findUnique({
    where: { id: integrationId },
    select: { enabled: true, platform: true, shopifyCredential: { select: { encryptedAccessToken: true, shopErasedAt: true } } },
  });
  if (!current?.enabled || current.platform !== 'shopify' || current.shopifyCredential?.shopErasedAt
    || (current.shopifyCredential?.encryptedAccessToken ?? null) !== installation.token) {
    throw new Error('Shopify installation changed during the refund link backfill');
  }
}

/**
 * Writes the links found for one batch (metric id -> order:<id>) in one transaction, only while the
 * installation the lookup used is still current, and never to an order since redacted.
 */
async function writeLinks(integrationId: string, installation: Installation, links: Map<string, string>): Promise<number> {
  if (!links.size) return 0;
  return prisma.$transaction(async db => {
    await assertSameInstallation(db, integrationId, installation);
    const byOrder = new Map<string, string[]>();
    for (const [metricId, parentKey] of links) byOrder.set(parentKey, [...byOrder.get(parentKey) ?? [], metricId]);
    // Redacted by name (orders_to_redact) or as the redacted customer's stored order.
    const orderGids = [...byOrder.keys()].map(key => 'gid://shopify/Order/' + key.slice('order:'.length));
    const redacted = new Set([
      ...(await db.shopifyRedactedOrder.findMany({ where: { integrationId, orderId: { in: orderGids } }, select: { orderId: true } })).map(row => row.orderId),
      ...(await db.shopifyOrder.findMany({ where: { integrationId, shopifyId: { in: orderGids }, customerRedacted: true }, select: { shopifyId: true } })).map(row => row.shopifyId),
    ].map(gid => 'order:' + gid.split('/').pop()));
    let linked = 0;
    for (const [parentKey, metricIds] of byOrder) {
      if (redacted.has(parentKey)) continue;
      linked += (await db.metric.updateMany({
        where: { id: { in: metricIds }, integrationId, metricKey: 'refund_amount', isMock: false, parentKey: null },
        data: { parentKey },
      })).count;
    }
    return linked;
  }, { timeout: 30_000 });
}

function linksFor(batch: Candidate[], orderOf: Map<string, string>): Map<string, string> {
  return new Map(batch.flatMap(row => {
    const parent = orderOf.get(row.refundGid);
    return parent ? [[row.id, parent] as const] : [];
  }));
}

/** Refund gid -> order:<id> for the refunds Shopify can name an order for, and how many lookups failed. */
async function lookupOrders(integrationId: string, installation: Installation, refundGids: string[]): Promise<{ orderOf: Map<string, string>; failed: number }> {
  const orderOf = new Map<string, string>();
  const query = async (ids: string[]) => {
    // Never send this installation's ids with another installation's token.
    await assertSameInstallation(prisma, integrationId, installation);
    // Scoped to the enabled store, so one disabled since the check above is never asked.
    const { nodes } = await shopifyGraphql<RefundOrdersResponse>(integrationId, REFUND_ORDERS_QUERY, { ids },
      { clientId: installation.clientId, sourceAccountId: installation.sourceAccountId, enabled: true, platform: 'shopify' }, { retryThrottled: true });
    for (const node of nodes ?? []) {
      const order = node?.order?.id ? ORDER_GID.exec(node.order.id)?.[1] : undefined;
      if (node?.id && ids.includes(node.id) && order) orderOf.set(node.id, 'order:' + order);
    }
  };
  // A GraphQL error for one refund (its order outside the 60 days Shopify exposes without
  // read_all_orders, say) fails the whole query. Ask for each refund alone so the rest are still
  // linked, and leave the failing one unlinked. Transport, authentication and installation failures
  // stop the backfill.
  // Throttling that outlasted its retries is store-wide, not about one refund.
  const isRefundError = (error: unknown) => error instanceof Error && error.message.startsWith('Shopify query failed:')
    && !/throttled/i.test(error.message);
  try {
    await query(refundGids);
    return { orderOf, failed: 0 };
  } catch (error) {
    if (!isRefundError(error)) throw error;
    if (refundGids.length === 1) return { orderOf, failed: 1 };
  }
  let failed = 0;
  let lastError: unknown;
  for (const id of refundGids) {
    try { await query([id]); } catch (single) { if (!isRefundError(single)) throw single; failed++; lastError = single; }
  }
  // Every refund failing on its own points at the store or the query, not at single refunds.
  if (failed === refundGids.length) throw lastError;
  return { orderOf, failed };
}

/** Links one store's unlinked refund amounts to their orders. Safe to run again: linked rows are skipped. */
export async function backfillShopifyRefundLinks(integrationId: string, options: { lookupShopify?: boolean } = {}): Promise<RefundLinkResult> {
  const credential = await prisma.shopifyCredential.findUnique({
    where: { integrationId }, select: { encryptedAccessToken: true, shopErasedAt: true },
  });
  const integration = await prisma.integration.findUnique({ where: { id: integrationId }, select: { clientId: true, sourceAccountId: true } });
  if (!credential || credential.shopErasedAt || !integration) return { linkedFromHistory: 0, linkedFromShopify: 0, failedLookups: 0, unresolved: 0 };
  const installation: Installation = { token: credential.encryptedAccessToken ?? null, ...integration };

  // 1. Refund details the order history sync already stored name their order.
  let linkedFromHistory = 0;
  for (let after: string | null = null; ;) {
    const page = await unlinkedPage(integrationId, after, READ_PAGE);
    if (page.lastId === null) break;
    after = page.lastId;
    const stored = await prisma.shopifyRefund.findMany({
      where: { shopifyId: { in: page.rows.map(row => row.refundGid) }, order: { integrationId } },
      select: { shopifyId: true, order: { select: { shopifyId: true } } },
    });
    const orderOf = new Map(stored.flatMap(refund => {
      const order = ORDER_GID.exec(refund.order.shopifyId)?.[1];
      return order ? [[refund.shopifyId, 'order:' + order] as const] : [];
    }));
    linkedFromHistory += await writeLinks(integrationId, installation, linksFor(page.rows, orderOf));
  }

  // 2. The rest: ask Shopify which order each refund belongs to.
  let linkedFromShopify = 0, failedLookups = 0;
  if (options.lookupShopify !== false && installation.token) {
    for (let after: string | null = null; ;) {
      const page = await unlinkedPage(integrationId, after, LOOKUP_PAGE);
      if (page.lastId === null) break;
      after = page.lastId;
      if (!page.rows.length) continue;
      const { orderOf, failed } = await lookupOrders(integrationId, installation, page.rows.map(row => row.refundGid));
      failedLookups += failed;
      linkedFromShopify += await writeLinks(integrationId, installation, linksFor(page.rows, orderOf));
    }
  }

  const unresolved = await prisma.metric.count({ where: { integrationId, metricKey: 'refund_amount', isMock: false, parentKey: null } });
  return { linkedFromHistory, linkedFromShopify, failedLookups, unresolved };
}

/** Every connected Shopify store whose data has not been erased. */
export async function shopifyStoresToBackfill(): Promise<Array<{ id: string; sourceAccountId: string }>> {
  return prisma.integration.findMany({
    where: { platform: 'shopify', enabled: true, shopifyCredential: { is: { shopErasedAt: null } } },
    select: { id: true, sourceAccountId: true },
    orderBy: { id: 'asc' },
  });
}
