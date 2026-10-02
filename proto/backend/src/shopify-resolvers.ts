import { prisma } from './prisma.js';
import type { Context } from './context.js';
import { actor, admin, badInput, clientScope, forbidden } from './access.js';
import { fetchOrdersPage } from './services/shopify-orders.js';
import { shopifyOrderBatch } from './services/shopify-metric-mapping.js';
import { importMetrics } from './services/metric-import.js';

// The read_orders scope only reaches the last 60 days of orders.
const MAX_SYNC_DAYS = 60;
// 100 orders x 3 metrics stays under importMetrics' 500-observation batch cap.
const SYNC_PAGE_SIZE = 100;

function boundedInt(value: number, field: string, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) return badInput(`${field} must be 1..${max}`);
  return value;
}

export const shopifyQueries = {
  // Live read straight from Shopify, scoped like stored metrics: members of the client or admins.
  shopifyOrders: async (_: unknown, args: { integrationId: string; first?: number }, ctx: Context) => {
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'shopify', enabled: true, client: clientScope(user) },
      select: { id: true },
    });
    if (!integration) return forbidden();
    const { orders } = await fetchOrdersPage(integration.id, { first: boundedInt(args.first ?? 20, 'first', 100) });
    return orders;
  },
};

export const shopifyMutations = {
  // Pulls recent orders into the Metric table so they can be read back through `metrics`.
  syncShopifyOrders: async (_: unknown, args: { integrationId: string; days?: number }, ctx: Context) => {
    await admin(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'shopify', enabled: true },
      select: { id: true, sourceAccountId: true },
    });
    if (!integration) return forbidden();
    const days = boundedInt(args.days ?? 30, 'days', MAX_SYNC_DAYS);
    const createdSince = new Date(Date.now() - days * 86_400_000).toISOString();

    let ordersSynced = 0, metricsImported = 0;
    let cursor: string | null = null;
    do {
      const page = await fetchOrdersPage(integration.id, { first: SYNC_PAGE_SIZE, after: cursor, createdSince });
      if (page.orders.length) {
        const batch = shopifyOrderBatch({ integrationId: integration.id, sourceAccountId: integration.sourceAccountId, isMock: false }, page.orders);
        metricsImported += (await importMetrics(batch)).imported;
        ordersSynced += page.orders.length;
      }
      cursor = page.nextCursor;
    } while (cursor);
    return { ordersSynced, metricsImported };
  },
};
