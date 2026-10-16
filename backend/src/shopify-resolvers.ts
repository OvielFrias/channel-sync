import { GraphQLError } from 'graphql';
import { prisma } from './prisma.js';
import type { Context } from './context.js';
import { actor, badInput, boundedText, clientScope, dayRange, forbidden, managedClient, managedClientScope } from './access.js';
import { installUrl, normalizeShopDomain, registerShopifyApp, shopifySetupStatus, shopifySetupValues } from './services/shopify-oauth.js';
import { fetchOrdersPage } from './services/shopify-orders.js';
import { fetchInventoryPage } from './services/shopify-inventory.js';
import { shopifyOrderBatch } from './services/shopify-metric-mapping.js';
import { importMetrics } from './services/metric-import.js';
import { closedDayRange, fetchClosedDays, fetchRefundsPage, localMidnightInstant, shopifyDailyBatch, shopifyRefundBatches } from './services/shopify-daily.js';

// The read_orders scope only reaches the last 60 days of orders.
const MAX_SYNC_DAYS = 60;
// 100 orders x 3 metrics stays under importMetrics' 500-observation batch cap.
const SYNC_PAGE_SIZE = 100;

function boundedInt(value: number, field: string, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) return badInput(`${field} must be 1..${max}`);
  return value;
}

const DAILY_KEYS = ['gross_sales', 'discounts', 'returns', 'net_sales', 'orders', 'units_sold', 'sessions'];
const MONEY_SCALE = 6;

export function decimalText(scaled: bigint, scale: number): string {
  const digits = (scaled < 0n ? -scaled : scaled).toString().padStart(scale + 1, '0');
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  return (scaled < 0n ? '-' : '') + digits.slice(0, digits.length - scale) + (fraction ? '.' + fraction : '');
}

/** Stored real (non-mock) closed store days for one Shopify integration; AOV and CVR calculated on read. Caller checks access and the range. */
export async function storedShopifyDays(integrationId: string, from: string, to: string) {
  const rows = await prisma.metric.findMany({
    where: { integrationId, granularity: 'day', isMock: false, metricKey: { in: DAILY_KEYS },
      sourceKey: { gte: 'day:' + from, lte: 'day:' + to } },
    orderBy: { sourceKey: 'asc' }, take: DAILY_KEYS.length * 367,
  });
  const days = new Map<string, Map<string, (typeof rows)[number]>>();
  for (const row of rows) {
    const day = row.sourceKey.slice('day:'.length);
    days.set(day, (days.get(day) ?? new Map()).set(row.metricKey, row));
  }
  return [...days].map(([day, metrics]) => {
    const text = (key: string) => { const row = metrics.get(key); return row ? decimalText(row.valueScaled, row.scale) : null; };
    const count = (key: string) => { const row = metrics.get(key); return row ? Number(row.valueScaled) : null; };
    const net = metrics.get('net_sales'), orders = count('orders'), sessions = count('sessions');
    return {
      day, currency: net?.currency ?? metrics.get('gross_sales')?.currency ?? null,
      grossSales: text('gross_sales'), discounts: text('discounts'), returns: text('returns'), netSales: text('net_sales'),
      orders, unitsSold: count('units_sold'), sessions,
      aov: net && orders ? Number(net.valueScaled) / 10 ** MONEY_SCALE / orders : null,
      cvr: orders != null && sessions ? orders / sessions : null,
    };
  });
}

/** Setup state of every Shopify store of a client, plus the values the guide shows. No secrets or tokens. */
async function storeSetups(clientId: string) {
  const integrations = await prisma.integration.findMany({
    where: { clientId, platform: 'shopify' }, orderBy: { createdAt: 'asc' },
    select: { id: true, sourceAccountId: true, sourceTimezone: true,
      shopifyCredential: { select: { encryptedAccessToken: true, grantedScopes: true } } },
  });
  const values = shopifySetupValues();
  return integrations.map(integration => ({
    ...values,
    integrationId: integration.id,
    shopDomain: integration.sourceAccountId,
    sourceTimezone: integration.sourceTimezone,
    status: shopifySetupStatus(integration.shopifyCredential),
    grantedScopes: integration.shopifyCredential?.encryptedAccessToken ? integration.shopifyCredential.grantedScopes : null,
    installUrl: values.appUrl ? installUrl(integration.sourceAccountId) : null,
  }));
}

export const shopifyQueries = {
  // Static values for the first steps of the setup guide, before any store is registered.
  shopifySetupValues: async (_: unknown, __: unknown, ctx: Context) => {
    await actor(ctx);
    return shopifySetupValues();
  },
  shopifyStoreSetup: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    const client = await managedClient(ctx, args.clientId);
    return storeSetups(client.id);
  },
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
  // Live stock per variant straight from Shopify, never stored. Same access rule as shopifyOrders.
  shopifyInventory: async (_: unknown, args: { integrationId: string; first?: number; after?: string }, ctx: Context) => {
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'shopify', enabled: true, client: clientScope(user) },
      select: { id: true },
    });
    if (!integration) return forbidden();
    return fetchInventoryPage(integration.id, { first: boundedInt(args.first ?? 50, 'first', 50), after: args.after });
  },
  // Stored closed-day totals for a date range (store dates, inclusive). AOV and CVR are
  // calculated here from the stored rows and never stored themselves.
  shopifyDailyStats: async (_: unknown, args: { integrationId: string; from: string; to: string }, ctx: Context) => {
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'shopify', client: clientScope(user) }, select: { id: true },
    });
    if (!integration) return forbidden();
    dayRange(args.from, args.to);
    return storedShopifyDays(integration.id, args.from, args.to);
  },
};

export const shopifyMutations = {
  // Each store's app belongs to the organization that created it, so managing the client is enough.
  // The secret is write-only: encrypted by registerShopifyApp and never returned or logged.
  registerShopifyStore: async (_: unknown, args: {
    clientId: string; shopDomain: string; appClientId: string; appClientSecret: string;
  }, ctx: Context) => {
    const client = await managedClient(ctx, args.clientId);
    const shop = normalizeShopDomain(String(args.shopDomain ?? '')) ?? badInput('Enter the store address, like my-store.myshopify.com');
    const appClientId = boundedText(args.appClientId, 'Client ID', 100);
    const appClientSecret = boundedText(args.appClientSecret, 'Client secret', 200);
    const existing = await prisma.integration.findUnique({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
      select: { clientId: true, client: { select: { organizationId: true } } },
    });
    if (existing && existing.clientId !== client.id) {
      // Never say which organization holds the store.
      if (existing.client.organizationId !== client.organizationId) {
        throw new GraphQLError('This store is already registered and cannot be added here.', { extensions: { code: 'FORBIDDEN' } });
      }
      return badInput('This store is already registered to another client in your organization.');
    }
    const { reportingTimezone } = await prisma.client.findUniqueOrThrow({ where: { id: client.id }, select: { reportingTimezone: true } });
    // The client's timezone is a placeholder until the install reads the store's own timezone.
    const integrationId = await registerShopifyApp({ clientId: client.id, shop, sourceTimezone: reportingTimezone, appClientId, appClientSecret });
    return (await storeSetups(client.id)).find(setup => setup.integrationId === integrationId);
  },

  // Pulls recent orders into the Metric table so they can be read back through `metrics`.
  syncShopifyOrders: async (_: unknown, args: { integrationId: string; days?: number }, ctx: Context) => {
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'shopify', enabled: true, client: managedClientScope(user) },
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

  // Stores the last N closed store days (today is never imported) plus the refunds made in that window.
  syncShopifyDailyMetrics: async (_: unknown, args: { integrationId: string; days?: number }, ctx: Context) => {
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'shopify', enabled: true, client: managedClientScope(user) },
      select: { id: true, sourceAccountId: true, sourceTimezone: true },
    });
    if (!integration) return forbidden();
    const days = boundedInt(args.days ?? 30, 'days', 60);
    const context = { integrationId: integration.id, sourceAccountId: integration.sourceAccountId, isMock: false };

    const { currency, byDay } = await fetchClosedDays(integration.id, integration.sourceTimezone, days);
    const metricsImported = byDay.size
      ? (await importMetrics(shopifyDailyBatch(context, integration.sourceTimezone, currency, byDay))).imported : 0;

    // Refunds are events dated when they happened, so they are safe to import for today as well.
    const since = localMidnightInstant(closedDayRange(Date.now(), integration.sourceTimezone, days).since, integration.sourceTimezone);
    let refundsImported = 0;
    let cursor: string | null = null;
    do {
      const page = await fetchRefundsPage(integration.id, since, cursor);
      for (const batch of shopifyRefundBatches(context, page.refunds)) refundsImported += (await importMetrics(batch)).imported;
      cursor = page.nextCursor;
    } while (cursor);
    return { daysSynced: byDay.size, metricsImported, refundsImported };
  },
};
