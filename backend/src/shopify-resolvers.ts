import { prisma } from './prisma.js';
import type { Prisma } from '../generated/client.js';
import type { Context } from './context.js';
import { mcpGrantLive } from './context.js';
import { clientDataRevision } from './services/client-data-revision.js';
import { actor, admin, badInput, clientScope, dayRange, forbidden, managedClient, managedClientScope, managedOrganization, timezone } from './access.js';
import { safeIntegration } from './client-resolvers.js';
import { stripInvisible } from './services/email-text.js';
import {
  isValidShopDomain, normalizeShopDomain, platformAppConfigured, dataRequestKey, checkPendingErasure, ErasureUnconfirmedError, replacesStoreApp, markShopifyDataRequestSent, parseDataRequestKey, type ErasureCheck, registerShopifyApp, shopifyDataRequestDownload, shopifySetupInfo,
  ShopifyDataRequestNotExportedError,
} from './services/shopify-oauth.js';
import { fetchOrdersPage, inventoryConnectionVersion } from './services/shopify-orders.js';
import { fetchInventoryPage, fetchProducts } from './services/shopify-inventory.js';
import { inventoryCursor, readInventoryView, usesInventoryScan, type InventoryViewOptions } from './services/shopify-inventory-view.js';
import { invalidateInventoryScans } from './services/shopify-inventory-scans.js';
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

/** A data request of a client the caller manages, by its alert's subjectKey. */
async function managedDataRequest(ctx: Context, clientId: string, requestKey: string, db: Prisma.TransactionClient = prisma) {
  const client = await managedClient(ctx, clientId, db);
  const key = parseDataRequestKey(requestKey);
  // The store must belong to this client, so a key from another client's alert finds nothing.
  const request = key && await db.shopifyDataRequest.findFirst({
    where: { integrationId: key.integrationId, requestId: key.requestId, integration: { clientId: client.id, platform: 'shopify' } },
    select: { integrationId: true, requestId: true, integration: { select: { sourceAccountId: true } } },
  });
  return request || forbidden();
}

const DATA_REQUEST_DAYS = 30;

const CONNECTION_CHANGED = 'Shopify connection changed during the read. Reload to try again.';

/** A connected Shopify store the caller can read, with the installation identity its live reads are checked against. */
function liveStore(id: string, user: Awaited<ReturnType<typeof actor>>, db: Prisma.TransactionClient = prisma) {
  return db.integration.findFirst({
    where: { id, platform: 'shopify', enabled: true, client: clientScope(user) },
    select: {
      id: true, clientId: true, sourceAccountId: true, updatedAt: true,
      shopifyCredential: { select: { id: true, updatedAt: true, encryptedAccessToken: true } },
    },
  });
}

type LiveStore = NonNullable<Awaited<ReturnType<typeof liveStore>>>;

/** The client's Shopify stores the caller can read now. */
async function clientStores(clientId: string, user: Awaited<ReturnType<typeof actor>>, db: Prisma.TransactionClient = prisma) {
  // A store whose installation is not finished has no token and nothing to read; it is left out (and
  // finishing its installation during a read changes the set, which refuses that read).
  const ids = (await db.integration.findMany({
    where: { clientId, platform: 'shopify', enabled: true, shopifyCredential: { is: { encryptedAccessToken: { not: null } } } },
    select: { id: true }, orderBy: { id: 'asc' },
  }))
    .map(row => row.id);
  return (await Promise.all(ids.map(id => liveStore(id, user, db)))).filter((store): store is LiveStore => store !== null);
}

/**
 * After a live Shopify read: refuses the answer when a store was disconnected, erased or given a new app,
 * the caller lost access, or a Claude grant was revoked meanwhile, so that installation's data is not
 * returned. Everything is checked in one transaction, so the checks see a single state of the database.
 * With `clientId`, the client's readable stores must also be exactly the ones read (none added or removed).
 */
async function stillLive(stores: LiveStore[], ctx: Context, clientId?: string) {
  await prisma.$transaction(async db => {
    if (!await mcpGrantLive(ctx, db)) forbidden();
    const user = await actor(ctx, db);
    const now = clientId ? await clientStores(clientId, user, db)
      : (await Promise.all(stores.map(store => liveStore(store.id, user, db)))).filter((store): store is LiveStore => store !== null);
    const identity = (list: LiveStore[]) => JSON.stringify(list.map(store => [store.id, inventoryConnectionVersion(store)]).sort());
    if (identity(now) !== identity(stores)) throw new Error(CONNECTION_CHANGED);
  });
}

export const shopifyQueries = {
  openShopifyDataRequests: async (_: unknown, args: { organizationId?: string; offset?: number; limit?: number }, ctx: Context) => {
    const offset = args.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0) badInput('offset must be 0 or more');
    const limit = boundedInt(args.limit ?? 50, 'limit', 200);
    // The caller's management of the organization is checked in the same transaction as the reads.
    const [total, rows] = await prisma.$transaction(async db => {
    const organization = await managedOrganization(ctx, args.organizationId, db);
    const where = { sentAt: null, integration: { platform: 'shopify', client: { organizationId: organization.id } } };
    return Promise.all([db.shopifyDataRequest.count({ where }), db.shopifyDataRequest.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { integrationId: 'asc' }, { requestId: 'asc' }],
      skip: offset,
      take: limit,
      select: {
        integrationId: true, requestId: true, createdAt: true, exportedAt: true, customerUnidentified: true,
        integration: { select: { client: { select: { id: true, name: true } } } },
      },
    })]);
    });
    return { total, items: rows.map(row => ({
      requestKey: dataRequestKey(row.integrationId, row.requestId),
      clientId: row.integration.client.id,
      clientName: row.integration.client.name,
      receivedAt: row.createdAt.toISOString(),
      dueAt: new Date(row.createdAt.getTime() + DATA_REQUEST_DAYS * 86_400_000).toISOString(),
      exportedAt: row.exportedAt?.toISOString() ?? null,
      customerUnidentified: row.customerUnidentified,
    })) };
  },
  shopifyDataRequestDownload: async (_: unknown, args: { clientId: string; requestKey: string }, ctx: Context) => {
    const request = await managedDataRequest(ctx, args.clientId, args.requestKey);
    // Checked again inside the read, so access removed meanwhile releases nothing.
    const recheck = (db: Prisma.TransactionClient) => managedDataRequest(ctx, args.clientId, args.requestKey, db);
    return await shopifyDataRequestDownload(request.integrationId, request.requestId, recheck) ?? forbidden();
  },
  // Admin-only setup values for the Shopify Dev Dashboard. Never contains a secret.
  shopifySetup: async (_: unknown, __: unknown, ctx: Context) => {
    await admin(ctx);
    return shopifySetupInfo();
  },
  // Live read straight from Shopify, scoped like stored metrics: members of the client or admins.
  shopifyOrders: async (_: unknown, args: { integrationId: string; first?: number }, ctx: Context) => {
    const user = await actor(ctx);
    const before = await liveStore(args.integrationId, user);
    if (!before) return forbidden();
    const { orders } = await fetchOrdersPage(before.id, { first: boundedInt(args.first ?? 20, 'first', 100) });
    await stillLive([before], ctx);
    return orders;
  },
  // Live stock per variant straight from Shopify, never stored. Same access rule as shopifyOrders.
  shopifyInventory: async (_: unknown, args: InventoryViewOptions & { integrationId: string; first?: number; after?: string }, ctx: Context) => {
    const user = await actor(ctx);
    const readIntegration = () => prisma.integration.findFirst({
      where: { id: args.integrationId, platform: 'shopify', enabled: true, client: clientScope(user) },
      select: {
        id: true, clientId: true, sourceAccountId: true, updatedAt: true,
        client: { select: { id: true, reportingTimezone: true, organizationId: true } },
        shopifyCredential: { select: { id: true, updatedAt: true, encryptedAccessToken: true } },
      },
    });
    const integration = await readIntegration();
    if (!integration) return forbidden();
    const connection = inventoryConnectionVersion(integration);
    // Runway comes from the client's Business Health snapshot: a removal of any of its stores meanwhile
    // (which deletes that snapshot) refuses the answer too.
    const revision = await clientDataRevision(prisma, integration.clientId);
    const first = boundedInt(args.first ?? 50, 'first', 50);
    const wholeStore = usesInventoryScan(args);
    if (wholeStore && !integration.shopifyCredential?.encryptedAccessToken) {
      throw new Error('Shopify store is not connected yet: finish the app install first');
    }
    const page = wholeStore
      ? await readInventoryView(integration.id, connection, integration.client, args, first, inventoryCursor(args.after))
      : await fetchInventoryPage(integration.id, { first, after: args.after });
    // The store may have been disconnected, erased or given a new app (or the caller lost access, or a
    // Claude grant was revoked) while Shopify was read: that inventory is not returned then. All of it is
    // checked in one transaction, so the checks see a single state of the database.
    await prisma.$transaction(async db => {
      if (!await mcpGrantLive(ctx, db)) forbidden();
      const now = await liveStore(integration.id, await actor(ctx, db), db);
      if (!now || inventoryConnectionVersion(now) !== connection || await clientDataRevision(db, integration.clientId) !== revision) {
        throw new Error('Shopify connection changed during the inventory scan. Reload inventory to try again.');
      }
    });
    if (!ctx.mcp) return page;
    return { ...page, items: page.items.map(item => ({
      ...item, productTitle: stripInvisible(item.productTitle), variantTitle: stripInvisible(item.variantTitle),
    })) };
  },
  // Products from every connected store of the client, for tagging emails. Same access rule as shopifyInventory.
  clientShopifyProducts: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({ where: { id: args.clientId, ...clientScope(user) }, select: { id: true } });
    if (!client) return forbidden();
    // The same readable stores, with the same installations, before and after: a store added, removed,
    // erased or reconnected meanwhile refuses the answer; other integrations changing does not.
    const stores = await clientStores(client.id, user);
    const products = (await Promise.all(stores.map(store => fetchProducts(store.id)))).flat();
    await stillLive(stores, ctx, client.id);
    return ctx.mcp ? products.map(product => ({ ...product, title: stripInvisible(product.title) })) : products;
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
    const rows = await prisma.metric.findMany({
      where: { integrationId: integration.id, granularity: 'day', isMock: false, metricKey: { in: DAILY_KEYS },
        sourceKey: { gte: 'day:' + args.from, lte: 'day:' + args.to } },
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
  },
};

/**
 * The stored token a sync starts with. Every metric write of that sync must find the same token
 * (importMetrics), so a sync running while the shop is erased, uninstalled or reconnected writes nothing back.
 */
async function installationToken(integrationId: string): Promise<string> {
  const token = (await prisma.shopifyCredential.findUnique({ where: { integrationId }, select: { encryptedAccessToken: true } }))?.encryptedAccessToken;
  if (!token) throw new Error('Shopify store is not connected');
  return token;
}

// Pulls recent orders into the Metric table so they can be read back through `metrics`.
// Callers check access and bound `days`; the sync scheduler calls this without a user.
export async function syncShopifyOrdersFor(integration: { id: string; sourceAccountId: string }, days: number) {
  const shopifyToken = await installationToken(integration.id);
  const createdSince = new Date(Date.now() - days * 86_400_000).toISOString();
  let ordersSynced = 0, metricsImported = 0;
  let cursor: string | null = null;
  do {
    const page = await fetchOrdersPage(integration.id, { first: SYNC_PAGE_SIZE, after: cursor, createdSince });
    if (page.orders.length) {
      const batch = shopifyOrderBatch({ integrationId: integration.id, sourceAccountId: integration.sourceAccountId, isMock: false }, page.orders);
      metricsImported += (await importMetrics({ ...batch, shopifyToken })).imported;
      ordersSynced += page.orders.length;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return { ordersSynced, metricsImported };
}

// Stores the last N closed store days (today is never imported) plus the refunds made in that window.
export async function syncShopifyDailyMetricsFor(integration: { id: string; sourceAccountId: string; sourceTimezone: string }, days: number) {
  const context = { integrationId: integration.id, sourceAccountId: integration.sourceAccountId, isMock: false };
  const shopifyToken = await installationToken(integration.id);

  const { currency, byDay } = await fetchClosedDays(integration.id, integration.sourceTimezone, days);
  const metricsImported = byDay.size
    ? (await importMetrics({ ...shopifyDailyBatch(context, integration.sourceTimezone, currency, byDay), shopifyToken })).imported : 0;

  // Refunds are events dated when they happened, so they are safe to import for today as well.
  const since = localMidnightInstant(closedDayRange(Date.now(), integration.sourceTimezone, days).since, integration.sourceTimezone);
  let refundsImported = 0;
  let cursor: string | null = null;
  do {
    const page = await fetchRefundsPage(integration.id, since, cursor);
    for (const batch of shopifyRefundBatches(context, page.refunds)) refundsImported += (await importMetrics({ ...batch, shopifyToken })).imported;
    cursor = page.nextCursor;
  } while (cursor);
  return { daysSynced: byDay.size, metricsImported, refundsImported };
}

async function managedShopifyIntegration(ctx: Context, integrationId: string) {
  const user = await actor(ctx);
  const integration = await prisma.integration.findFirst({
    where: { id: integrationId, platform: 'shopify', enabled: true, client: managedClientScope(user) },
    select: { id: true, sourceAccountId: true, sourceTimezone: true },
  });
  return integration ?? forbidden();
}

export const shopifyMutations = {
  markShopifyDataRequestSent: async (_: unknown, args: { clientId: string; requestKey: string; exportRevision: string }, ctx: Context) => {
    const request = await managedDataRequest(ctx, args.clientId, args.requestKey);
    try {
      const recheck = (db: Prisma.TransactionClient) => managedDataRequest(ctx, args.clientId, args.requestKey, db);
      return await markShopifyDataRequestSent(request.integrationId, request.requestId, args.exportRevision, recheck);
    } catch (error) {
      if (error instanceof ShopifyDataRequestNotExportedError) return badInput(error.message);
      throw error;
    }
  },
  // Browser-only onboarding: an admin stores either per-store custom app
  // credentials or a reference to the agency-wide platform app. Secrets are
  // write-only, encrypted at rest, and never included in the returned projection.
  connectShopifyStore: async (_: unknown, args: {
    clientId: string; shop: string; sourceTimezone: string;
    appClientId?: string | null; appClientSecret?: string | null;
  }, ctx: Context) => {
    // Check the operator role before validating inputs so non-admins learn nothing.
    await admin(ctx);
    const shop = normalizeShopDomain(args.shop);
    if (!isValidShopDomain(shop)) return badInput('Shop must look like my-store.myshopify.com');
    const appClientId = args.appClientId?.trim() ?? '';
    const appClientSecret = args.appClientSecret?.trim() ?? '';
    if (!!appClientId !== !!appClientSecret) {
      return badInput('Provide both appClientId and appClientSecret, or neither to use the platform app');
    }
    if (!appClientId && !platformAppConfigured()) {
      return badInput('No platform Shopify app is configured. Enter the store\'s custom app client ID and secret.');
    }
    // Only for a caller who manages the client and a store that is new or already this client's: Shopify
    // is then asked about any erasure waiting on the current token, before the transaction starts. The
    // transaction checks both again.
    await managedClient(ctx, args.clientId);
    const owner = await prisma.integration.findUnique({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } }, select: { clientId: true },
    });
    if (owner && owner.clientId !== args.clientId) return forbidden();
    // Only a save that replaces the app replaces the token, so only then is Shopify asked.
    let erasureCheck: ErasureCheck = null;
    try {
      if (await replacesStoreApp(shop, appClientId || null, appClientSecret || null)) erasureCheck = await checkPendingErasure(shop);
    } catch (error) {
      if (error instanceof ErasureUnconfirmedError) return badInput(error.message);
      throw error;
    }
    const integration = await prisma.$transaction(async db => {
      await managedClient(ctx, args.clientId, db);
      const existing = await db.integration.findUnique({
        where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
        select: { clientId: true },
      });
      // Never let one organization take over another's store binding.
      if (existing && existing.clientId !== args.clientId) return forbidden();
      const integrationId = await registerShopifyApp({
        clientId: args.clientId, shop, sourceTimezone: timezone(args.sourceTimezone),
        appClientId: appClientId || null, appClientSecret: appClientSecret || null, erasureCheck,
      }, db);
      return db.integration.findUniqueOrThrow({ where: { id: integrationId }, select: safeIntegration });
    });
    invalidateInventoryScans(integration.id);
    return integration;
  },

  syncShopifyOrders: async (_: unknown, args: { integrationId: string; days?: number }, ctx: Context) => {
    const integration = await managedShopifyIntegration(ctx, args.integrationId);
    return syncShopifyOrdersFor(integration, boundedInt(args.days ?? 30, 'days', MAX_SYNC_DAYS));
  },

  syncShopifyDailyMetrics: async (_: unknown, args: { integrationId: string; days?: number }, ctx: Context) => {
    const integration = await managedShopifyIntegration(ctx, args.integrationId);
    return syncShopifyDailyMetricsFor(integration, boundedInt(args.days ?? 30, 'days', 60));
  },
};
