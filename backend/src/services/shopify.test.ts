import assert from 'node:assert/strict';
import { after, beforeEach, test, type TestContext } from 'node:test';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Own database file: node --test runs each test file in its own process.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'shopify.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.SHOPIFY_OAUTH_PUBLIC_URL = 'https://oauth.example.test';
// These tests cover the plain-text responses; redirect tests set a frontend URL explicitly.
process.env.FRONTEND_ORIGIN = '';
process.env.FRONTEND_PUBLIC_URL = '';
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../prisma.js');
const { typeDefs } = await import('../schema.js');
const { resolvers } = await import('../resolvers.js');
const { signAccessToken } = await import('../auth.js');
const { userIdFromAuthHeader } = await import('../context.js');
const { encryptSecret, decryptSecret } = await import('./secret-box.js');
const { SHOPIFY_SCOPES, applyShopifyWebhook, buildAuthorizeUrl, completeInstall, isValidShopifyHmac, registerShopifyApp } = await import('./shopify-oauth.js');
const { invalidateInventoryScans, readInventoryScan } = await import('./shopify-inventory-scans.js');
const { inventoryConnectionVersion } = await import('./shopify-orders.js');
const { addDays, closedDayRange, localMidnightInstant, storeDate } = await import('./shopify-daily.js');
const { scaledDecimal } = await import('./metric-import.js');
const { createShopifyOAuthServer } = await import('../shopify-oauth-server.js');

const SHOP = 'test-store.myshopify.com';
const APP_SECRET = 'shpss_test_secret';
const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); });

await prisma.user.createMany({ data: [
  { id: 'admin', email: 'admin@example.test', passwordHash: 'x', role: 'ADMIN' },
  { id: 'member', email: 'member@example.test', passwordHash: 'x' },
  { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'admin', organizationId: 'org-move-fwd', role: 'OWNER' },
  { userId: 'member', organizationId: 'org-move-fwd', role: 'ANALYST' },
] });
await prisma.client.create({ data: { id: 'client-a', name: 'A', reportingTimezone: 'UTC', organizationId: 'org-move-fwd' } });
await prisma.clientMembership.create({ data: { userId: 'member', clientId: 'client-a' } });
const integrationId = await registerShopifyApp({
  clientId: 'client-a', shop: SHOP, sourceTimezone: 'UTC', appClientId: 'app-client-id', appClientSecret: APP_SECRET,
});

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}

function signedCallback(params: Record<string, string>, secret = APP_SECRET): URLSearchParams {
  const query = new URLSearchParams(params);
  const message = [...query].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `${key}=${value}`).join('&');
  query.set('hmac', createHmac('sha256', secret).update(message).digest('hex'));
  return query;
}

// Stub Shopify: the token endpoint and one page of two orders.
const shopifyOrders = [
  { id: 'gid://shopify/Order/1001', name: '#1001', createdAt: '2026-09-30T15:00:00Z', displayFinancialStatus: 'PAID',
    totalPriceSet: { shopMoney: { amount: '120.50', currencyCode: 'USD' } }, totalDiscountsSet: { shopMoney: { amount: '10.00' } } },
  { id: 'gid://shopify/Order/1002', name: '#1002', createdAt: '2026-09-30T16:00:00Z', displayFinancialStatus: 'PAID',
    totalPriceSet: { shopMoney: { amount: '45.00', currencyCode: 'USD' } }, totalDiscountsSet: { shopMoney: { amount: '0.0' } } },
];
// ShopifyQL days: yesterday and the day before are closed; today is still open and must not be stored.
const today = storeDate(Date.now(), 'UTC');
const dayOffset = (days: number) => new Date(Date.parse(today + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
let salesRows: Array<Record<string, unknown>> = [];
let trafficRows: Array<Record<string, unknown>> = [];
let refundOrders: unknown[] = [];
const variant = (id: string, quantity: number | null, tracked = true) =>
  ({ id: 'gid://shopify/ProductVariant/' + id, title: 'V' + id, sku: id === '2' ? '' : 'SKU-' + id, inventoryQuantity: quantity, inventoryItem: { tracked } });
let inventoryProducts: unknown[] = [];
let inventoryHasNextPage = false;
let shopifyRequests: string[] = [];
let scopeGranted = SHOPIFY_SCOPES;
// What Shopify answers a shop query with: 200 while the token is installed, 401 once revoked.
let shopQueryStatus = 200;
// Runs while Shopify is being asked, to stand in for a webhook that lands mid-check.
let duringShopQuery: (() => Promise<void>) | undefined;
let historyOrderAt: string;
let historyOrderRefund: string | null;
beforeEach(() => {
  shopifyRequests = [];
  scopeGranted = SHOPIFY_SCOPES;
  historyOrderAt = dayOffset(-2) + 'T15:00:00Z';
  historyOrderRefund = null;
  salesRows = [
    { day: dayOffset(-2), gross_sales: '200.00', discounts: '-20.00', net_returns: '-10.00', net_sales: '170.00', orders: '4', net_items_sold: '9' },
    { day: dayOffset(-1), gross_sales: '30.00', discounts: '0.00', net_returns: '-80.00', net_sales: '-50.00', orders: '1', net_items_sold: '0' },
    { day: today, gross_sales: '999.00', discounts: '0.00', net_returns: '0.00', net_sales: '999.00', orders: '9', net_items_sold: '9' },
  ];
  trafficRows = [{ day: dayOffset(-2), sessions: '100' }, { day: dayOffset(-1), sessions: null }, { day: today, sessions: '50' }];
  inventoryHasNextPage = false;
  inventoryProducts = [
    { id: 'gid://shopify/Product/1', title: 'Tee', variants: { nodes: [variant('1', 3), variant('2', -2)], pageInfo: { hasNextPage: false } } },
    { id: 'gid://shopify/Product/2', title: 'Gift card', variants: { nodes: [variant('3', 99, false)], pageInfo: { hasNextPage: false } } },
  ];
  refundOrders = [{ refunds: [
    { id: 'gid://shopify/Refund/77', createdAt: new Date(Date.now() - 3_600_000).toISOString(), totalRefundedSet: { shopMoney: { amount: '80.00', currencyCode: 'USD' } } },
    { id: 'gid://shopify/Refund/1', createdAt: '2020-01-01T00:00:00Z', totalRefundedSet: { shopMoney: { amount: '5.00', currencyCode: 'USD' } } },
  ] }];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    shopifyRequests.push(url);
    if (url.endsWith('/admin/oauth/access_token')) return Response.json({ access_token: 'shpat_live_token', scope: scopeGranted });
    if (url.includes('/graphql.json')) {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query === '{ shop { id } }') {
        await duringShopQuery?.();
        return shopQueryStatus === 200
          ? Response.json({ data: { shop: { id: 'gid://shopify/Shop/9007199254740993001' } } })
          : new Response('', { status: shopQueryStatus });
      }
      if (query.includes('DailyStats')) {
        return Response.json({ data: { shop: { currencyCode: 'USD' },
          sales: { tableData: { rows: salesRows }, parseErrors: [] }, traffic: { tableData: { rows: trafficRows }, parseErrors: [] } } });
      }
      const pageInfo = { hasNextPage: false, endCursor: null };
      if (query.includes('OrderSyncInstallation')) {
        return Response.json({ data: { shop: { createdAt: '2020-01-01T00:00:00Z', currencyCode: 'USD' },
          currentAppInstallation: { accessScopes: scopeGranted.split(',').map(handle => ({ handle })) } } });
      }
      const product = { id: 'gid://shopify/Product/1', title: 'Tee' };
      const line = {
        id: 'gid://shopify/LineItem/1001', currentQuantity: historyOrderRefund ? 20 : 30,
        product, isGiftCard: false, variant: { id: variant('1', 3).id, inventoryItem: { unitCost: { amount: '1' } } },
        priceAfterAllDiscountsBeforeTaxesSet: { shopMoney: { amount: historyOrderRefund ? '70' : '100' } },
      };
      if (query.includes('OrderSyncOrders')) {
        return Response.json({ data: { orders: { pageInfo, nodes: [{
          id: 'gid://shopify/Order/1001', createdAt: historyOrderAt, processedAt: historyOrderAt,
          updatedAt: historyOrderRefund ?? historyOrderAt, cancelledAt: null, test: false, currencyCode: 'USD',
          customer: null, lineItems: { pageInfo, nodes: [line] }, refunds: historyOrderRefund ? [{
            id: 'gid://shopify/Refund/1001', processedAt: historyOrderRefund, totalRefundedSet: { shopMoney: { amount: '30' } },
          }] : [],
        }] } } });
      }
      if (query.includes('OrderSyncRefund')) {
        return Response.json({ data: { node: {
          refundLineItems: { pageInfo, nodes: [{
            id: 'gid://shopify/RefundLineItem/1001', quantity: 10, lineItem: line,
            subtotalSet: { shopMoney: { amount: '30' } }, totalTaxSet: { shopMoney: { amount: '0' } },
          }] },
          refundShippingLines: { pageInfo, nodes: [] }, orderAdjustments: { pageInfo, nodes: [] },
        } } });
      }
      if (query.includes('BusinessHealthInventory')) {
        return Response.json({ data: { productVariants: { pageInfo, nodes: [{
          ...variant('1', 3), product, inventoryItem: { tracked: true, unitCost: { amount: '1' } },
        }] } } });
      }
      if (query.includes('Inventory')) {
        return Response.json({ data: { products: { nodes: inventoryProducts, pageInfo: { hasNextPage: inventoryHasNextPage, endCursor: 'cursor-1' } } } });
      }
      if (query.includes('Refunds')) {
        return Response.json({ data: { orders: { nodes: refundOrders, pageInfo: { hasNextPage: false, endCursor: null } } } });
      }
      return Response.json({ data: { orders: { nodes: shopifyOrders, pageInfo: { hasNextPage: false, endCursor: null } } } });
    }
    throw new Error('Unexpected fetch ' + url);
  }) as typeof fetch;
});

test('secrets round-trip and reject tampering', () => {
  const stored = encryptSecret('shpat_secret');
  assert.notEqual(stored, 'shpat_secret');
  assert.equal(decryptSecret(stored), 'shpat_secret');
  const tampered = Buffer.from(stored, 'base64'); tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptSecret(tampered.toString('base64')));
});

test('callback HMAC must be signed with the store app secret', () => {
  const query = signedCallback({ code: 'abc', shop: SHOP, state: 'n', timestamp: '1' });
  assert.equal(isValidShopifyHmac(query, APP_SECRET), true);
  assert.equal(isValidShopifyHmac(query, 'wrong-secret'), false);
  query.set('shop', 'evil.myshopify.com');
  assert.equal(isValidShopifyHmac(query, APP_SECRET), false);
  assert.equal(isValidShopifyHmac(new URLSearchParams({ shop: SHOP }), APP_SECRET), false);
});

test('install redirects to Shopify and the callback rejects a missing state cookie', async () => {
  const oauthServer = createShopifyOAuthServer().listen(0);
  await new Promise(resolve => oauthServer.once('listening', resolve));
  try {
    const base = `http://localhost:${(oauthServer.address() as AddressInfo).port}`;
    const install = await realFetch(`${base}/shopify/install?shop=${SHOP}`, { redirect: 'manual' });
    assert.equal(install.status, 302);
    const authorize = new URL(install.headers.get('location') ?? '');
    assert.equal(authorize.origin, `https://${SHOP}`);
    assert.equal(authorize.searchParams.get('client_id'), 'app-client-id');
    assert.equal(authorize.searchParams.get('redirect_uri'), 'https://oauth.example.test/shopify/callback');
    assert.match(install.headers.get('set-cookie') ?? '', new RegExp(`shopify_oauth_state=${authorize.searchParams.get('state')};`));

    const callback = signedCallback({ code: 'abc', shop: SHOP, state: authorize.searchParams.get('state') ?? '', timestamp: '1' });
    assert.equal((await realFetch(`${base}/shopify/callback?${callback}`)).status, 403);
    assert.equal((await realFetch(`${base}/shopify/install?shop=not-a-shop.com`)).status, 400);
    const unregistered = await realFetch(`${base}/shopify/install?shop=unknown-store.myshopify.com`);
    assert.equal(unregistered.status, 404);
    assert.match(await unregistered.text(), /isn't registered yet/);
  } finally {
    oauthServer.close();
  }
});

test('install is rejected when the store did not grant every scope', async () => {
  scopeGranted = 'read_orders';
  await assert.rejects(completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' })), /read_products, read_inventory, read_reports/);
  scopeGranted = SHOPIFY_SCOPES;
});

test('completed install stores the access token encrypted', async () => {
  await assert.rejects(completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' }, 'wrong-secret')), /signature/);
  assert.equal(await completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' })), SHOP);
  const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  assert.notEqual(credential.encryptedAccessToken, 'shpat_live_token');
  assert.equal(decryptSecret(credential.encryptedAccessToken ?? ''), 'shpat_live_token');
  assert.equal(credential.grantedScopes, SHOPIFY_SCOPES);
});

const adminHost = (handle: string) => Buffer.from(`admin.shopify.com/store/${handle}`).toString('base64');

test('an in-flight installation cannot save a token after the store is disabled or its app secret is replaced', async t => {
  for (const change of ['disable', 'replace']) {
    await t.test(change, async t => {
      const shop = `install-${change}.myshopify.com`;
      const registration = { clientId: 'client-a', shop, sourceTimezone: 'UTC', appClientId: 'store-app', appClientSecret: APP_SECRET };
      const id = await registerShopifyApp(registration);
      t.mock.method(globalThis, 'fetch', async () => {
        if (change === 'disable') await prisma.integration.update({ where: { id }, data: { enabled: false } });
        else await registerShopifyApp({ ...registration, appClientSecret: 'replacement-test-secret' });
        return Response.json({ access_token: 'stale-test-token', scope: SHOPIFY_SCOPES });
      });
      await assert.rejects(completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' })), /registration changed/);
      const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: id } });
      assert.equal(credential.encryptedAccessToken, null);
      assert.equal(credential.grantedScopes, null);
    });
  }
});

test('a store connected under its admin handle is moved to the domain Shopify signs for', async () => {
  // admin.shopify.com/store/sauce-shop is really sauce-shop-2.myshopify.com.
  const id = await registerShopifyApp({
    clientId: 'client-a', shop: 'sauce-shop.myshopify.com', sourceTimezone: 'UTC',
    appClientId: 'sauce-app', appClientSecret: 'sauce-secret',
  });
  const real = 'sauce-shop-2.myshopify.com';
  const host = adminHost('sauce-shop');
  // An unsigned request (our own install link) is only matched by domain.
  await assert.rejects(buildAuthorizeUrl(new URLSearchParams({ shop: real, host }), 's'), /registered/);
  // So is a signed request whose host names no waiting store.
  await assert.rejects(buildAuthorizeUrl(signedCallback({ shop: real, host: adminHost('someone-else'), timestamp: '1' }, 'sauce-secret'), 's'), /registered/);
  await assert.rejects(buildAuthorizeUrl(signedCallback({ shop: real, timestamp: '1' }, 'sauce-secret'), 's'), /registered/);
  const authorize = new URL(await buildAuthorizeUrl(signedCallback({ shop: real, host, timestamp: '1' }, 'sauce-secret'), 's'));
  assert.equal(authorize.origin, `https://${real}`);
  assert.equal(authorize.searchParams.get('client_id'), 'sauce-app');
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id } })).sourceAccountId, real);
  assert.equal(await completeInstall(signedCallback({ code: 'abc', shop: real, timestamp: '1' }, 'sauce-secret')), real);
  // Kept until the next test so it can check a connected store is never re-matched.
});

test('only a waiting store named by the host and signed with its own secret is moved', async () => {
  const id = await registerShopifyApp({
    clientId: 'client-a', shop: 'waiting.myshopify.com', sourceTimezone: 'UTC',
    appClientId: 'waiting-app', appClientSecret: 'waiting-secret',
  });
  const host = adminHost('waiting');
  // Signed with another app's secret, or for a domain another store already holds.
  await assert.rejects(buildAuthorizeUrl(signedCallback({ shop: 'other.myshopify.com', host, timestamp: '1' }, 'nobody-secret'), 's'), /registered/);
  await assert.rejects(completeInstall(signedCallback({ code: 'abc', shop: 'sauce-shop-2.myshopify.com', host, timestamp: '1' }, 'waiting-secret')), /signature/);
  // Connected stores are never moved, even with their own secret.
  await assert.rejects(buildAuthorizeUrl(signedCallback({ shop: 'moved.myshopify.com', host: adminHost('test-store'), timestamp: '1' }), 's'), /registered/);
  await assert.rejects(buildAuthorizeUrl(signedCallback({ shop: 'moved.myshopify.com', host: adminHost('sauce-shop-2'), timestamp: '1' }, 'sauce-secret'), 's'), /registered/);
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id } })).sourceAccountId, 'waiting.myshopify.com');
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } })).sourceAccountId, SHOP);
  await prisma.integration.deleteMany({ where: { sourceAccountId: { in: ['waiting.myshopify.com', 'sauce-shop-2.myshopify.com'] } } });
});

const ORDERS_QUERY = `query ($id: ID!) { shopifyOrders(integrationId: $id) { id name totalPrice totalDiscounts currency } }`;

test('shopifyOrders returns live orders to client members only', async () => {
  const result = await request(ORDERS_QUERY, 'member', { id: integrationId });
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.shopifyOrders[0],
    { id: 'gid://shopify/Order/1001', name: '#1001', totalPrice: '120.50', totalDiscounts: '10.00', currency: 'USD' });
  assert.ok(shopifyRequests[0].startsWith(`https://${SHOP}/admin/api/`));
  assert.equal((await request(ORDERS_QUERY, 'outsider', { id: integrationId })).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await request(ORDERS_QUERY, null, { id: integrationId })).errors[0].extensions.code, 'UNAUTHENTICATED');
});

const INVENTORY_QUERY = `query ($id: ID!, $first: Int) { shopifyInventory(integrationId: $id, first: $first) {
  nextCursor items { productTitle variantId sku tracked quantity } } }`;

test('shopifyInventory returns live stock, keeps oversold counts, and hides quantity for untracked variants', async () => {
  const result = await request(INVENTORY_QUERY, 'member', { id: integrationId });
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.shopifyInventory, { nextCursor: null, items: [
    { productTitle: 'Tee', variantId: 'gid://shopify/ProductVariant/1', sku: 'SKU-1', tracked: true, quantity: 3 },
    { productTitle: 'Tee', variantId: 'gid://shopify/ProductVariant/2', sku: null, tracked: true, quantity: -2 },
    { productTitle: 'Gift card', variantId: 'gid://shopify/ProductVariant/3', sku: 'SKU-3', tracked: false, quantity: null },
  ] });
  inventoryHasNextPage = true;
  assert.equal((await request(INVENTORY_QUERY, 'member', { id: integrationId })).data.shopifyInventory.nextCursor, 'cursor-1');
  // Nothing is stored: inventory never touches the Metric table.
  assert.equal(await prisma.metric.count({ where: { metricKey: { contains: 'inventory' } } }), 0);
});

test('shopifyInventory is scoped to client members and bounds the page size', async () => {
  assert.equal((await request(INVENTORY_QUERY, 'outsider', { id: integrationId })).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await request(INVENTORY_QUERY, null, { id: integrationId })).errors[0].extensions.code, 'UNAUTHENTICATED');
  assert.equal((await request(INVENTORY_QUERY, 'member', { id: integrationId, first: 500 })).errors[0].extensions.code, 'BAD_USER_INPUT');
});

test('shopifyInventory fails loudly when a product has more variants than one page', async () => {
  (inventoryProducts[0] as { variants: { pageInfo: { hasNextPage: boolean } } }).variants.pageInfo.hasNextPage = true;
  const result = await request(INVENTORY_QUERY, 'member', { id: integrationId });
  assert.match(result.errors[0].message, /more than 100 variants/);
});

const INVENTORY_VIEW_QUERY = `query (
  $id: ID!, $first: Int, $after: String, $search: String, $stock: InventoryStockFilter,
  $tracking: InventoryTrackingFilter, $sort: InventorySort, $variantId: ID
) {
  shopifyInventory(integrationId: $id, first: $first, after: $after, search: $search,
    stock: $stock, tracking: $tracking, sort: $sort, variantId: $variantId) {
    nextCursor totalCount filteredCount needsReorderCount nextStockOut truncated runwayAvailable computedAt
    items { variantId quantity stockPlan { daysLeft stockOutDate reorderBy reorderNow suggestedOrder } }
  }
}`;

function variantPage(nodes: unknown[], next: string | null = null) {
  return Response.json({ data: { productVariants: { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } } } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const inventoryRequest = (id: string, options: Record<string, unknown> = {}) =>
  request(INVENTORY_VIEW_QUERY, 'member', { id, first: 25, stock: 'ALL', ...options });

async function registerInventoryStore(shop: string) {
  return registerShopifyApp({
    clientId: 'client-a', shop, sourceTimezone: 'UTC', appClientId: 'store-app', appClientSecret: APP_SECRET,
  });
}

test('the inventory view caches live variants and applies every filter, sort and cursor before returning store totals', async (t) => {
  const id = (n: number) => variant(String(n), null).id;
  const nodes = Array.from({ length: 30 }, (_, i) => ({
    ...variant(String(100 + i), i === 27 ? 5 : i === 28 ? -2 : i === 29 ? 12 : 80, i !== 26),
    product: { id: 'product-' + i, title: `Tee ${i.toString().padStart(2, '0')}` },
  }));
  const computedAt = new Date(Date.now() - 1_000);
  const { BUSINESS_HEALTH_FORMULA_VERSION } = await import('./client-business-health.js');
  await prisma.businessHealthSnapshot.create({ data: {
    clientId: 'client-a', reportingTimezone: 'UTC', computedAt, formulaVersion: BUSINESS_HEALTH_FORMULA_VERSION,
    runwayAvailable: true, comparisonAvailable: false,
    lowRunwayCount: 0, belowBreakEven: false, isEstimate: false,
    read: { runwayAvailable: true, stockRunway: [
      { variantId: id(128), velocity30: 1, units30: 30, leadTimeDays: 0, quantity: 500 },
      { variantId: id(129), velocity30: 2, units30: 60, leadTimeDays: 14, quantity: 500 },
    ] },
  } });
  t.after(() => prisma.businessHealthSnapshot.delete({ where: { clientId: 'client-a' } }));

  let scans = 0;
  globalThis.fetch = async (_input, init) => {
    const { query, variables } = JSON.parse(String(init?.body));
    assert.match(query, /query InventoryVariants/);
    assert.doesNotMatch(query, /unitCost/);
    scans++;
    return variables.after ? variantPage(nodes.slice(20)) : variantPage(nodes.slice(0, 20), '1');
  };
  const get = async (options: Record<string, unknown> = {}) => {
    const result = await request(INVENTORY_VIEW_QUERY, 'member', { id: integrationId, first: 25, stock: 'ALL', ...options });
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    return result.data.shopifyInventory;
  };

  for (const options of [{ first: 0 }, { first: 51 }, { after: 'offset:25001:' + 'a'.repeat(43) }]) {
    assert.equal((await inventoryRequest(integrationId, options)).errors[0].extensions.code, 'BAD_USER_INPUT');
  }
  assert.equal(scans, 0);
  const [first, productPage] = await Promise.all([get(), get({ sort: { key: 'product', dir: 'asc' } })]);
  assert.deepEqual([first.totalCount, first.filteredCount, first.needsReorderCount, first.nextStockOut], [30, 30, 2, today]);
  assert.match(first.nextCursor, /^offset:25:/);
  assert.equal(first.truncated, false);
  assert.equal(first.computedAt, computedAt.toISOString());
  assert.equal(first.runwayAvailable, true);
  assert.equal(productPage.items[0].variantId, id(100));
  assert.equal(productPage.items.some((item: { variantId: string }) => item.variantId === id(129)), false);
  assert.deepEqual(first.items.slice(0, 2).map((item: { variantId: string }) => item.variantId), [id(129), id(128)]);
  assert.deepEqual(first.items[0].stockPlan, {
    daysLeft: 6, stockOutDate: dayOffset(6), reorderBy: dayOffset(-8), reorderNow: true, suggestedOrder: 76,
  });

  const second = await get({ after: first.nextCursor });
  assert.equal(second.items.length, 5);
  assert.equal(second.nextCursor, null);
  assert.equal(second.needsReorderCount, 2);
  assert.equal(new Set([...first.items, ...second.items].map(item => item.variantId)).size, 30);
  const reorder = await get({ stock: 'REORDER', search: '  sku-129  ', tracking: 'TRACKED' });
  assert.deepEqual([reorder.totalCount, reorder.filteredCount, reorder.needsReorderCount], [30, 1, 2]);
  assert.equal(reorder.items[0].variantId, id(129));
  assert.equal((await get({ tracking: 'UNTRACKED', search: 'v126' })).items[0].quantity, null);
  assert.equal((await get({ stock: 'LOW' })).items[0].variantId, id(127));
  assert.equal((await get({ stock: 'OUT' })).items[0].variantId, id(128));
  assert.equal((await get({ stock: 'IN' })).filteredCount, 27);
  const quantitySort = { key: 'quantity', dir: 'desc' };
  const byQuantity = await get({ sort: quantitySort });
  assert.equal((await get({ sort: quantitySort, after: byQuantity.nextCursor })).items.at(-1).variantId, id(126));
  assert.equal((await get({ variantId: id(129), search: 'no match' })).items[0].variantId, id(129));
  assert.equal((await request(INVENTORY_VIEW_QUERY, 'outsider', { id: integrationId, stock: 'ALL' })).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await request(INVENTORY_VIEW_QUERY, 'member', { id: integrationId, stock: 'ALL', after: 'cursor-1' })).errors[0].extensions.code, 'BAD_USER_INPUT');
  assert.equal(scans, 2);

  const byProduct = { sort: { key: 'product', dir: 'asc' } };
  await prisma.businessHealthSnapshot.update({
    where: { clientId: 'client-a' }, data: { computedAt: new Date(computedAt.getTime() + 1_000) },
  });
  const snapshotChange = await inventoryRequest(integrationId, { ...byProduct, after: productPage.nextCursor });
  assert.equal(snapshotChange.errors[0].extensions.code, 'INVENTORY_CURSOR_EXPIRED');
  assert.equal(scans, 2);

  const beforeRefresh = await get(byProduct);
  // A rescan of an unchanged store (e.g. after the scan cache expires) keeps cursors valid.
  invalidateInventoryScans(integrationId);
  assert.equal((await inventoryRequest(integrationId, { ...byProduct, after: beforeRefresh.nextCursor })).errors, undefined);
  assert.equal(scans, 4);
  nodes[0].inventoryQuantity = 81; // Same variant order across scan generations.
  invalidateInventoryScans(integrationId);
  const refreshed = await get(byProduct);
  assert.equal(refreshed.items[0].quantity, 81);
  assert.equal((await inventoryRequest(integrationId, { ...byProduct, after: beforeRefresh.nextCursor })).errors[0].extensions.code, 'INVENTORY_CURSOR_EXPIRED');
  assert.equal(scans, 6);

  const newShop = 'inventory-after-snapshot.myshopify.com';
  const newStore = await registerInventoryStore(newShop);
  t.after(() => prisma.integration.delete({ where: { id: newStore } }));
  const fetchInventory = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/access_token')) return Response.json({ access_token: 'new-store-token', scope: SHOPIFY_SCOPES });
    assert.equal(new URL(String(input)).hostname, newShop);
    return variantPage([{ ...nodes[0], id: id(130) }]);
  };
  await completeInstall(signedCallback({ shop: newShop, code: 'abc', timestamp: '1' }));
  const uncovered = await inventoryRequest(newStore, { stock: 'REORDER' });
  assert.equal(uncovered.errors, undefined);
  assert.deepEqual(uncovered.data.shopifyInventory, {
    totalCount: 1, filteredCount: 0, runwayAvailable: false, needsReorderCount: null, nextStockOut: null,
    truncated: false, computedAt: new Date(computedAt.getTime() + 1_000).toISOString(), items: [], nextCursor: null,
  });
  globalThis.fetch = fetchInventory;

  await prisma.businessHealthSnapshot.update({
    where: { clientId: 'client-a' }, data: { computedAt: new Date(computedAt.getTime() - 48 * 60 * 60_000) },
  });
  const stale = await get({ stock: 'REORDER' });
  assert.deepEqual([stale.totalCount, stale.filteredCount, stale.needsReorderCount, stale.runwayAvailable], [30, 0, null, false]);
  const expired = await request(INVENTORY_VIEW_QUERY, 'member', { id: integrationId, stock: 'ALL', after: first.nextCursor });
  assert.equal(expired.errors[0].extensions.code, 'INVENTORY_CURSOR_EXPIRED');
  assert.equal(scans, 6);
});

test('an inventory scan reports truncation only if Shopify has more than 25,000 variants', async () => {
  for (const total of [25_000, 25_001]) {
    invalidateInventoryScans(integrationId);
    let pages = 0;
    globalThis.fetch = async (_input, init) => {
      const { variables: { after } } = JSON.parse(String(init?.body));
      assert.equal(Number(after), pages * 100);
      const offset = pages++ * 100;
      const end = Math.min(offset + 100, total);
      const rows = Array.from({ length: end - offset }, (_, index) => ({
        ...variant(String(end - index).padStart(5, '0'), 1),
        product: { id: 'product', title: 'Tee' },
      }));
      return variantPage(rows, end < total ? String(end) : null);
    };
    const result = await inventoryRequest(integrationId, { sort: { key: 'quantity', dir: 'desc' } });
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const page = result.data.shopifyInventory;
    assert.equal(page.truncated, total > 25_000);
    assert.equal(page.totalCount, 25_000);
    assert.equal(page.items[0].variantId, variant('00001', 1).id);
    assert.equal(pages, 250);
  }
});

test('inventory scans share in-flight work despite cache eviction and limit concurrent stores', { timeout: 15_000 }, async t => {
  const ids = Array.from({ length: 66 }, (_, index) => `inventory-bulk-${index}`);
  await prisma.integration.createMany({ data: ids.map(id => ({
    id, clientId: 'client-a', platform: 'shopify', sourceAccountId: id + '.myshopify.com', sourceTimezone: 'UTC',
  })) });
  t.after(() => prisma.integration.deleteMany({ where: { id: { in: ids } } }));
  const encryptedAccessToken = encryptSecret('inventory-bulk-token');
  await prisma.shopifyCredential.createMany({ data: ids.map(id => ({ integrationId: id, encryptedAccessToken })) });
  const stores = await prisma.integration.findMany({ where: { id: { in: ids } }, include: { shopifyCredential: true } });
  const versions = new Map(stores.map(store => [store.id, inventoryConnectionVersion(store)]));
  // One organization per store, so this test sees only the process-wide limits.
  const read = (id: string) => readInventoryScan(id, versions.get(id)!, 'org-' + id);
  const blocked = deferred<void>();
  const release = deferred<void>();
  const first = ids[0];
  const second = ids.at(-1)!;
  const calls: string[] = [];
  globalThis.fetch = async input => {
    const id = new URL(String(input)).hostname.split('.')[0];
    calls.push(id);
    if (id === first) {
      blocked.resolve();
      await release.promise;
    }
    return variantPage([]);
  };
  const pending = read(first);
  try {
    await blocked.promise;
    for (const id of ids.slice(1, -1)) await read(id);
    // The final distinct completed scan overflows the 64-entry cache while the first is active.
    await read(second);
    const shared = read(first);
    await read(ids[1]); // The first completed result was evicted and may use the spare slot.
    assert.equal(calls.filter(id => id === ids[1]).length, 2);
    release.resolve();
    assert.equal((await pending).generation, (await shared).generation);
    assert.equal(calls.filter(id => id === first).length, 1);
  } finally {
    release.resolve();
    await pending;
  }

  const active = deferred<void>();
  const resume = deferred<void>();
  calls.length = 0;
  ids.forEach(invalidateInventoryScans);
  globalThis.fetch = async input => {
    calls.push(new URL(String(input)).hostname);
    if (calls.length === 2) active.resolve();
    await resume.promise;
    return variantPage([]);
  };
  const batch = ids.slice(0, 10).map(read);
  try {
    await active.promise;
    await assert.rejects(read(ids[10]), /inventory scans are busy/);
    assert.equal(calls.length, 2);
  } finally {
    resume.resolve();
    await Promise.all(batch);
  }
  assert.equal(calls.length, 10);
});

test('the inventory deadline aborts the active Shopify request and permits a fresh scan', { timeout: 5_000 }, async t => {
  invalidateInventoryScans(integrationId);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = deferred<AbortSignal>();
  globalThis.fetch = async (_input, init) => new Promise((_resolve, reject) => {
    const signal = init!.signal!;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started.resolve(signal);
  });
  const pending = inventoryRequest(integrationId);
  const signal = await started.promise;
  t.mock.timers.tick(60_000);
  assert.equal(signal.aborted, true);
  assert.match((await pending).errors[0].message, /inventory scan timed out after 60 seconds/);
  t.mock.timers.reset();
  globalThis.fetch = async () => variantPage([]);
  assert.equal((await inventoryRequest(integrationId)).errors, undefined);
});

test('an inventory scan retries throttling and cancels the retry when Shopify uninstalls the app', async t => {
  const shop = 'inventory-throttle.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  const callback = signedCallback({ shop, code: 'abc', timestamp: '1' });
  await completeInstall(callback);
  const throttled = (requestedQueryCost: number) => Response.json({
    errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
    extensions: { cost: { requestedQueryCost, throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 1, restoreRate: 1 } } },
  });
  let calls = 0;
  globalThis.fetch = async () => ++calls === 1 ? throttled(1) : variantPage([]);
  assert.equal((await inventoryRequest(id)).errors, undefined);
  assert.equal(calls, 2);

  invalidateInventoryScans(id);
  const responseRead = deferred<AbortSignal>();
  globalThis.fetch = async (_input, init) => {
    // Shopify rejects the uninstalled app's token when asked which shop it belongs to.
    if ((JSON.parse(String(init?.body)) as { query: string }).query === '{ shop { id } }') return new Response('', { status: 401 });
    calls++;
    const response = throttled(1000);
    const json = await response.json();
    response.json = async () => {
      responseRead.resolve(init!.signal!);
      return json;
    };
    return response;
  };
  const pending = inventoryRequest(id);
  const signal = await responseRead.promise;
  // The uninstall is applied once Shopify confirms the token is revoked; that stops the scan.
  const { reconcileUninstalls } = await import('./shopify-oauth.js');
  await applyShopifyWebhook(shop, 'app/uninstalled', Buffer.from('{"id":9007199254740993001,"myshopify_domain":null}'));
  await reconcileUninstalls();
  assert.equal(signal.aborted, true);
  assert.match((await pending).errors[0].message, /connection changed during the inventory scan/);
  assert.match((await inventoryRequest(id)).errors[0].message, /store is not connected/);
  assert.equal(calls, 3);
});

test('one organization cannot take every inventory scan slot', async t => {
  const ids = Array.from({ length: 5 }, (_, index) => `inventory-org-${index}`);
  await prisma.integration.createMany({ data: ids.map(id => ({
    id, clientId: 'client-a', platform: 'shopify', sourceAccountId: id + '.myshopify.com', sourceTimezone: 'UTC',
  })) });
  t.after(() => prisma.integration.deleteMany({ where: { id: { in: ids } } }));
  await prisma.shopifyCredential.createMany({ data: ids.map(id => ({ integrationId: id, encryptedAccessToken: encryptSecret('org-token') })) });
  const stores = await prisma.integration.findMany({ where: { id: { in: ids } }, include: { shopifyCredential: true } });
  const versions = new Map(stores.map(store => [store.id, inventoryConnectionVersion(store)]));
  const { MAX_SCANS_PER_ORGANIZATION } = await import('./shopify-inventory-scans.js');
  const release = deferred<void>();
  globalThis.fetch = async () => { await release.promise; return variantPage([]); };
  const busy = ids.slice(0, MAX_SCANS_PER_ORGANIZATION).map(id => readInventoryScan(id, versions.get(id)!, 'org-busy'));
  try {
    await assert.rejects(readInventoryScan(ids[MAX_SCANS_PER_ORGANIZATION], versions.get(ids[MAX_SCANS_PER_ORGANIZATION])!, 'org-busy'), /already has inventory scans running/);
    // Another organization is still admitted (it waits for a free slot rather than being refused).
    const other = readInventoryScan(ids[4], versions.get(ids[4])!, 'org-other');
    release.resolve();
    await other;
  } finally {
    release.resolve();
    await Promise.allSettled(busy);
    ids.forEach(invalidateInventoryScans);
  }
  // Once those scans end, every slot is free again, including one whose scan was aborted.
  ids.forEach(invalidateInventoryScans);
  const hold = deferred<void>();
  globalThis.fetch = async () => { await hold.promise; return variantPage([]); };
  const refill = ids.slice(0, MAX_SCANS_PER_ORGANIZATION).map(id => readInventoryScan(id, versions.get(id)!, 'org-busy'));
  await assert.rejects(readInventoryScan(ids[4], versions.get(ids[4])!, 'org-busy'), /already has inventory scans running/);
  invalidateInventoryScans(ids[0]);
  await assert.rejects(refill[0], /connection changed/);
  hold.resolve();
  await Promise.all(refill.slice(1));
  ids.forEach(invalidateInventoryScans);
  globalThis.fetch = async () => variantPage([]);
  await Promise.all(ids.slice(0, MAX_SCANS_PER_ORGANIZATION).map(id => readInventoryScan(id, versions.get(id)!, 'org-busy')));
  ids.forEach(invalidateInventoryScans);
});

test('inventory read before a connection change is not returned after it', async t => {
  const shop = 'inventory-recheck.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
  const base = globalThis.fetch;
  const read = deferred<void>();
  const resume = deferred<void>();
  // The page is fetched from Shopify, then held until the store's token has changed.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await base(input, init);
    read.resolve();
    await resume.promise;
    return response;
  }) as typeof fetch;
  const pending = inventoryRequest(id, { stock: null });
  await read.promise;
  await prisma.shopifyCredential.update({ where: { integrationId: id }, data: { encryptedAccessToken: encryptSecret('replacement-token') } });
  resume.resolve();
  assert.match((await pending).errors?.[0]?.message ?? '', /connection changed/);
  globalThis.fetch = base;
});

test('live orders read before a connection change are not returned after it', async t => {
  const shop = 'orders-recheck.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
  const base = globalThis.fetch;
  const read = deferred<void>();
  const resume = deferred<void>();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await base(input, init);
    read.resolve();
    await resume.promise;
    return response;
  }) as typeof fetch;
  const pending = request('query ($id: ID!) { shopifyOrders(integrationId: $id, first: 5) { id } }', 'member', { id });
  await read.promise;
  // The store is erased (token cleared) while Shopify's answer is on its way.
  await prisma.shopifyCredential.update({ where: { integrationId: id }, data: { encryptedAccessToken: null } });
  resume.resolve();
  const result = await pending;
  assert.match(result.errors?.[0]?.message ?? '', /connection changed/);
  assert.equal(result.data?.shopifyOrders ?? null, null);
  globalThis.fetch = base;
});

test('products are refused when the client gains a store during the read, not when another source changes', async t => {
  const base = globalThis.fetch;
  const productsQuery = 'query ($c: ID!) { clientShopifyProducts(clientId: $c) { id } }';
  const pausedRead = async (during: () => Promise<void>) => {
    const read = deferred<void>();
    const resume = deferred<void>();
    globalThis.fetch = (async () => {
      read.resolve();
      await resume.promise;
      return Response.json({ data: { products: { nodes: [{ id: 'gid://shopify/Product/1', title: 'Tee', handle: 'tee' }], pageInfo: { hasNextPage: false, endCursor: null } } } });
    }) as typeof fetch;
    const pending = request(productsQuery, 'member', { c: 'client-a' });
    await read.promise;
    await during();
    resume.resolve();
    const result = await pending;
    globalThis.fetch = base;
    return result;
  };
  t.after(() => { globalThis.fetch = base; });
  // A store whose installation is not finished is left out, not a failure for the whole catalogue.
  await prisma.integration.create({ data: {
    id: 'products-pending', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'products-pending.myshopify.com', sourceTimezone: 'UTC', currency: 'USD',
    shopifyCredential: { create: {} },
  } });
  t.after(() => prisma.integration.deleteMany({ where: { id: 'products-pending' } }));
  // A Klaviyo integration removed meanwhile: the Shopify stores are unchanged, so the answer stands.
  const mail = await prisma.integration.create({ data: { clientId: 'client-a', platform: 'klaviyo', sourceAccountId: 'KLV_DURING', sourceTimezone: 'UTC', currency: 'USD' } });
  const { deleteIntegrations } = await import('./integration-removal.js');
  const unrelated = await pausedRead(async () => { await prisma.$transaction(db => deleteIntegrations(db, { id: mail.id })); });
  assert.equal(unrelated.errors, undefined, JSON.stringify(unrelated.errors));
  // A second store connected meanwhile: its products were not read, so the answer is refused.
  const added = await pausedRead(async () => {
    await prisma.integration.create({ data: {
      id: 'products-added', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'products-added.myshopify.com', sourceTimezone: 'UTC', currency: 'USD',
      shopifyCredential: { create: { encryptedAccessToken: encryptSecret('added-token') } },
    } });
  });
  assert.match(added.errors?.[0]?.message ?? '', /connection changed/);
  await prisma.integration.delete({ where: { id: 'products-added' } });
  // Finishing the pending store's installation during the read changes the stores too.
  const finished = await pausedRead(async () => {
    await prisma.shopifyCredential.update({ where: { integrationId: 'products-pending' }, data: { encryptedAccessToken: encryptSecret('pending-done') } });
  });
  assert.match(finished.errors?.[0]?.message ?? '', /connection changed/);
});

test('an unrelated write to the store during an inventory read does not refuse it', async t => {
  const shop = 'inventory-unrelated.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
  const base = globalThis.fetch;
  const read = deferred<void>();
  const resume = deferred<void>();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await base(input, init);
    read.resolve();
    await resume.promise;
    return response;
  }) as typeof fetch;
  const pending = inventoryRequest(id, { stock: null });
  await read.promise;
  // An order sync sets the currency and backfills the shop id; the installation is the same.
  await prisma.integration.update({ where: { id }, data: { currency: 'EUR' } });
  await prisma.shopifyCredential.update({ where: { integrationId: id }, data: { shopifyShopId: '42' } });
  resume.resolve();
  assert.equal((await pending).errors, undefined);
  globalThis.fetch = base;
});

test('an unrelated write between the pages of a whole-store scan does not stop it', async t => {
  const shop = 'inventory-two-pages.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
  invalidateInventoryScans(id);
  let pages = 0;
  globalThis.fetch = async () => {
    pages++;
    if (pages === 1) {
      // An order sync sets the currency and backfills the shop id between the two pages.
      await prisma.integration.update({ where: { id }, data: { currency: 'EUR' } });
      await prisma.shopifyCredential.update({ where: { integrationId: id }, data: { shopifyShopId: '43' } });
      return variantPage([{ ...variant('7001', 4), product: { id: 'p', title: 'Tee' } }], 'next');
    }
    return variantPage([{ ...variant('7002', 6), product: { id: 'p', title: 'Tee' } }]);
  };
  const result = await inventoryRequest(id);
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  assert.equal(result.data.shopifyInventory.totalCount, 2);
  assert.equal(pages, 2);
  invalidateInventoryScans(id);
});

test('inventory is not returned to a Claude caller whose grant was revoked during the read', async t => {
  const shop = 'inventory-mcp-grant.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
  globalThis.fetch = async () => variantPage([]);
  // The grant was live when the request started (the context checks it) but no longer exists now.
  const response = await server.executeOperation({ query: INVENTORY_VIEW_QUERY, variables: { id, first: 25, stock: 'ALL' } }, {
    contextValue: { userId: 'member', mcp: { grantId: 'revoked-grant', clientId: 'claude-client' } },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  assert.ok(response.body.singleResult.errors?.length);
  assert.equal(response.body.singleResult.data?.shopifyInventory ?? null, null);
  invalidateInventoryScans(id);
});

test('a repeated shop erasure delivery leaves the inventory of the installation alone', async t => {
  const shop = 'inventory-duplicate-redact.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
  const body = Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: shop }));
  // First delivery: deferred, since the store holds a token.
  await applyShopifyWebhook(shop, 'shop/redact', body, 'duplicate-redact-1');
  await prisma.shopifyCredential.update({ where: { integrationId: id }, data: { erasurePendingAt: null } });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return variantPage([]); };
  assert.equal((await inventoryRequest(id)).errors, undefined);
  assert.equal(calls, 1);
  // The retry is ignored, so the cached scan stays and no new Shopify read is needed.
  await applyShopifyWebhook(shop, 'shop/redact', body, 'duplicate-redact-1');
  assert.equal((await inventoryRequest(id)).errors, undefined);
  assert.equal(calls, 1);
  invalidateInventoryScans(id);
});

test('disabling aborts an active scan and re-enabling drops completed results', async t => {
  const shop = 'inventory-toggle.myshopify.com';
  const id = await registerInventoryStore(shop);
  t.after(() => prisma.integration.delete({ where: { id } }));
  await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
  const setEnabled = async (enabled: boolean) => {
    const result = await request('mutation ($id: ID!, $enabled: Boolean!) { setIntegrationEnabled(id: $id, enabled: $enabled) { enabled } }',
      'admin', { id, enabled });
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    assert.equal(result.data.setIntegrationEnabled.enabled, enabled);
  };
  let calls = 0;
  globalThis.fetch = async () => { calls++; return variantPage([]); };
  assert.equal((await inventoryRequest(id)).errors, undefined);
  await setEnabled(false);
  await setEnabled(true);
  assert.equal((await inventoryRequest(id)).errors, undefined);
  assert.equal(calls, 2);

  invalidateInventoryScans(id);
  const started = deferred<AbortSignal>();
  globalThis.fetch = async (_input, init) => new Promise((_resolve, reject) => {
    const signal = init!.signal!;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started.resolve(signal);
  });
  const pending = inventoryRequest(id);
  const signal = await started.promise;
  await setEnabled(false);
  assert.equal(signal.aborted, true);
  assert.match((await pending).errors[0].message, /connection changed during the inventory scan/);
  assert.equal((await inventoryRequest(id)).errors[0].extensions.code, 'FORBIDDEN');
});

test('each inventory page checks the connection even when the change bypasses local invalidation', async t => {
  for (const change of ['disabled', 'disconnected', 'reconnected']) {
    await t.test(change, async t => {
      const shop = `inventory-page-${change}.myshopify.com`;
      const id = await registerInventoryStore(shop);
      t.after(() => prisma.integration.delete({ where: { id } }));
      globalThis.fetch = async () => Response.json({ access_token: 'live-token', scope: SHOPIFY_SCOPES });
      await completeInstall(signedCallback({ shop, code: 'abc', timestamp: '1' }));
      let calls = 0;
      globalThis.fetch = async () => {
        assert.equal(++calls, 1);
        if (change === 'disabled') await prisma.integration.update({ where: { id }, data: { enabled: false } });
        else await prisma.shopifyCredential.update({ where: { integrationId: id }, data: {
          encryptedAccessToken: change === 'disconnected' ? null : encryptSecret('replacement-token'),
        } });
        return variantPage([], 'next-page');
      };
      assert.match((await inventoryRequest(id)).errors[0].message, /connection changed during the inventory scan/);
      assert.equal(calls, 1);
    });
  }
});

test('inventory stock plans match Business Health runway math for current quantities', async () => {
  const { inventoryStockPlan } = await import('./shopify-inventory-view.js');
  const { stockRunway } = await import('./business-health.js');
  for (const units30 of [0, 1, 31, 60]) {
    for (const quantity of [null, -3, 0, 5, 31, 2_147_483_647]) {
      const expected = stockRunway(today, quantity, units30, 0, 30, null);
      for (const snapshotUnits of [units30, undefined]) {
        const { daysLeft, stockOutDate, belowLeadTime } = inventoryStockPlan(
          { velocity30: expected.velocity30, units30: snapshotUnits, leadTimeDays: 30 }, quantity, today,
        );
        assert.deepEqual([daysLeft, stockOutDate, belowLeadTime], [expected.daysLeft, expected.stockOutDate, expected.belowLeadTime]);
      }
    }
  }
  assert.equal(inventoryStockPlan({ velocity30: 31 / 30, leadTimeDays: 0 }, 0, today).suggestedOrder, 31);
});

test('syncShopifyOrders imports order metrics that the metrics query reads back', async () => {
  const sync = `mutation ($id: ID!) { syncShopifyOrders(integrationId: $id, days: 7) { ordersSynced metricsImported } }`;
  assert.equal((await request(sync, 'member', { id: integrationId })).errors[0].extensions.code, 'FORBIDDEN');
  const result = await request(sync, 'admin', { id: integrationId });
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.syncShopifyOrders, { ordersSynced: 2, metricsImported: 6 });
  // A second sync updates the same rows instead of duplicating them.
  await request(sync, 'admin', { id: integrationId });

  const metrics = await request(`query ($id: ID!) { metrics(integrationId: $id, metricKey: "order_revenue", granularity: "event",
    attributionKey: "none", currency: "USD", from: "2026-09-30T00:00:00Z", to: "2026-10-01T00:00:00Z") { sourceKey valueScaled scale } }`,
  'member', { id: integrationId });
  assert.equal(metrics.errors, undefined);
  assert.deepEqual(metrics.data.metrics.map((row: { sourceKey: string; valueScaled: string }) => [row.sourceKey, row.valueScaled]).sort(),
    [['order:1001', '120500000'], ['order:1002', '45000000']]);
});

const DAILY_SYNC = `mutation ($id: ID!) { syncShopifyDailyMetrics(integrationId: $id, days: 7) { daysSynced metricsImported refundsImported } }`;
const dailyRows = (metricKey: string) => prisma.metric.findMany({ where: { integrationId, metricKey, granularity: 'day' }, orderBy: { sourceKey: 'asc' } });

test('daily sync stores closed days only, signed net sales, and omits values Shopify did not report', async () => {
  assert.equal((await request(DAILY_SYNC, 'member', { id: integrationId })).errors[0].extensions.code, 'FORBIDDEN');
  const result = await request(DAILY_SYNC, 'admin', { id: integrationId });
  assert.equal(result.errors, undefined);
  // Two closed days: 6 sales metrics each, plus sessions for one of them. Today's row is dropped.
  assert.deepEqual(result.data.syncShopifyDailyMetrics, { daysSynced: 2, metricsImported: 13, refundsImported: 1 });

  const net = await dailyRows('net_sales');
  assert.deepEqual(net.map(row => [row.sourceKey, row.valueScaled.toString()]),
    [['day:' + dayOffset(-2), '170000000'], ['day:' + dayOffset(-1), '-50000000']]);
  assert.equal((await dailyRows('discounts'))[0].valueScaled, 20_000_000n); // reported as -20.00, stored as the amount taken off
  assert.equal((await dailyRows('returns'))[1].valueScaled, 80_000_000n);
  assert.deepEqual((await dailyRows('sessions')).map(row => row.sourceKey), ['day:' + dayOffset(-2)]);
  assert.equal((await dailyRows('net_sales'))[0].periodStart.toISOString(), dayOffset(-2) + 'T00:00:00.000Z');
});

test('re-running the daily sync changes nothing', async () => {
  const count = () => prisma.metric.count({ where: { integrationId } });
  const before = await count();
  const result = await request(DAILY_SYNC, 'admin', { id: integrationId });
  assert.equal(result.errors, undefined);
  assert.equal(await count(), before);
  // A restated day replaces the stored value instead of adding to it.
  salesRows[0].net_sales = '175.00';
  await request(DAILY_SYNC, 'admin', { id: integrationId });
  assert.equal(await count(), before);
  assert.equal((await dailyRows('net_sales'))[0].valueScaled, 175_000_000n);
});

test('refunds are separate dated events and only recent ones are imported', async () => {
  const refunds = await prisma.metric.findMany({ where: { integrationId, metricKey: 'refund_amount' } });
  assert.deepEqual(refunds.map(row => [row.sourceKey, row.granularity, row.valueScaled]), [['refund:77', 'event', 80_000_000n]]);
});

test('shopifyDailyStats calculates AOV and CVR from stored rows and respects client scope', async () => {
  const query = `query ($id: ID!, $from: String!, $to: String!) { shopifyDailyStats(integrationId: $id, from: $from, to: $to) {
    day currency grossSales discounts returns netSales orders unitsSold sessions aov cvr } }`;
  const variables = { id: integrationId, from: dayOffset(-2), to: dayOffset(-1) };
  const result = await request(query, 'member', variables);
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.shopifyDailyStats, [
    { day: dayOffset(-2), currency: 'USD', grossSales: '200', discounts: '20', returns: '10', netSales: '175', orders: 4, unitsSold: 9, sessions: 100, aov: 43.75, cvr: 0.04 },
    { day: dayOffset(-1), currency: 'USD', grossSales: '30', discounts: '0', returns: '80', netSales: '-50', orders: 1, unitsSold: 0, sessions: null, aov: -50, cvr: null },
  ]);
  assert.equal((await request(query, 'outsider', variables)).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await request(query, 'member', { ...variables, from: 'yesterday' })).errors[0].extensions.code, 'BAD_USER_INPUT');
});

test('store-day helpers follow the store timezone, including DST', () => {
  // US DST began 2026-03-08: Denver midnight is UTC-7 on the 7th and UTC-6 on the 8th... then back to UTC-6 after.
  assert.equal(localMidnightInstant('2026-03-07', 'America/Denver'), '2026-03-07T07:00:00.000Z');
  assert.equal(localMidnightInstant('2026-03-09', 'America/Denver'), '2026-03-09T06:00:00.000Z');
  // 02:00 UTC on Oct 6 is still Oct 5 evening in Denver, so Oct 5 has not closed.
  assert.deepEqual(closedDayRange(Date.parse('2026-10-06T02:00:00Z'), 'America/Denver', 3), { since: '2026-10-02', until: '2026-10-04' });
  assert.deepEqual(closedDayRange(Date.parse('2026-10-06T02:00:00Z'), 'UTC', 3), { since: '2026-10-03', until: '2026-10-05' });
});

for (const fixture of [
  { timezone: 'America/Santiago', cutoffDay: '2026-09-06', cutoff: '2026-09-06T04:00:00.000Z',
    now: '2026-09-06T05:00:00Z', order: '2026-09-06T03:30:00Z', day: '2026-09-05', excluded: '2026-09-06T04:30:00Z' },
  { timezone: 'Asia/Amman', cutoffDay: '2021-10-29', cutoff: '2021-10-28T21:00:00.000Z',
    now: '2021-11-28T10:00:00Z', order: '2021-10-28T21:30:00Z', day: '2021-10-29', excluded: '2021-10-28T20:30:00Z' },
]) {
  test(`Business Health keeps sales on the correct day across the midnight transition in ${fixture.timezone}`, async () => {
    const { fetchClientBusinessHealth } = await import('./client-business-health.js');
    await prisma.shopifyCredential.update({
      where: { integrationId }, data: { encryptedAccessToken: encryptSecret('test-token') },
    });
    await prisma.shopifyCredential.update({ where: { integrationId }, data: { grantedScopes: SHOPIFY_SCOPES } });
    await prisma.shopifyOrderSync.upsert({
      where: { integrationId },
      create: { integrationId, backfillComplete: true, historyComplete: false, readAllOrdersGranted: false, lastSyncCursor: new Date(fixture.now) },
      update: { backfillComplete: true, historyComplete: false, readAllOrdersGranted: false, lastSyncCursor: new Date(fixture.now) },
    });
    for (const at of [fixture.order, fixture.excluded]) {
      await prisma.shopifyOrder.create({ data: {
        integrationId, shopifyId: at, currency: 'USD', test: false,
        createdAt: new Date(at), processedAt: new Date(at), shopifyUpdatedAt: new Date(at),
        lines: { create: {
          shopifyId: 'line-' + at, variantId: variant('1', 3).id, productId: 'gid://shopify/Product/1',
          quantity: 30, discountedSubtotal: '100', isGiftCard: false, unitCost: '1', costSource: 'shopify_backfill',
        } },
      } });
    }
    const health = await fetchClientBusinessHealth({ id: 'client-a', reportingTimezone: fixture.timezone },
      { from: fixture.day, to: fixture.day }, new Date(fixture.now));
    assert.equal(health.stockRunway[0].velocity30, 1);
    assert.equal(health.breakEvenRoas, '1.428571428571428571428571428571428571429');
    assert.equal(localMidnightInstant(fixture.cutoffDay, fixture.timezone), fixture.cutoff);
    await prisma.shopifyOrder.deleteMany({ where: { integrationId, shopifyId: { in: [fixture.order, fixture.excluded] } } });
    await prisma.shopifyOrderSync.delete({ where: { integrationId } });
  });
}

test('only net_sales may be negative', () => {
  assert.equal(scaledDecimal('-1.5', 6, true), -1_500_000n);
  assert.throws(() => scaledDecimal('-1.5', 6), /nonnegative/);
});

test('scheduled sync imports every connected store without a signed-in user', async () => {
  const { syncAllIntegrations } = await import('../sync-scheduler.js');
  // A store that never finished its install is skipped instead of failing the run.
  await prisma.integration.create({ data: { id: 'shop-pending', clientId: 'client-a', platform: 'shopify',
    sourceAccountId: 'pending-store.myshopify.com', sourceTimezone: 'UTC' } });
  await prisma.metric.deleteMany({ where: { integrationId } });
  await syncAllIntegrations();
  assert.ok(shopifyRequests.every(url => url.startsWith('https://' + SHOP + '/')));
  assert.equal(await prisma.metric.count({ where: { integrationId, metricKey: 'order_revenue' } }), 2);
  assert.deepEqual((await dailyRows('net_sales')).map(row => row.sourceKey), ['day:' + dayOffset(-2), 'day:' + dayOffset(-1)]);
  assert.equal(await prisma.metric.count({ where: { integrationId, metricKey: 'refund_amount' } }), 1);
  assert.equal(await prisma.notification.count({
    where: { clientId: 'client-a', metricType: 'business_health', metricKey: 'stock_runway', resolvedAt: null },
  }), 1);
  await prisma.integration.delete({ where: { id: 'shop-pending' } });
});

test('the scheduler shares its inventory scan and Overview reads only persisted Business Health', async (t) => {
  const { syncAllIntegrations } = await import('../sync-scheduler.js');
  const { fetchBusinessHealthSignals } = await import('./client-overview.js');
  const client = { id: 'client-a', reportingTimezone: 'UTC' };
  const rule = await prisma.stockAlertRule.upsert({
    where: { clientId_type_productKey: { clientId: client.id, type: 'STOCK_UNITS', productKey: '' } },
    create: { clientId: client.id, thresholdUnits: 5 },
    update: { enabled: true, thresholdUnits: 5 },
  });
  t.after(() => prisma.stockAlertRule.delete({ where: { id: rule.id } }));
  const shopFetch = globalThis.fetch;
  const queries: string[] = [];
  let offline = false;
  globalThis.fetch = async (input, init) => {
    queries.push(JSON.parse(String(init?.body)).query);
    return offline ? new Response(null, { status: 503 }) : shopFetch(input, init);
  };

  historyOrderRefund = dayOffset(-1) + 'T15:00:00Z';
  t.after(() => prisma.shopifyOrder.deleteMany({ where: { integrationId } }));
  await syncAllIntegrations();
  assert.equal(queries.filter(query => /query (BusinessHealth)?Inventory\(/.test(query)).length, 1);
  assert.equal(queries.filter(query => query.includes('query OrderSyncOrders')).length, 1);
  assert.equal(queries.filter(query => query.includes('query BusinessHealthOrders')).length, 0);
  const snapshot = await prisma.businessHealthSnapshot.findUniqueOrThrow({ where: { clientId: client.id } });
  assert.deepEqual(snapshot.breakEvenInputs, { netSales: '70', contribution: '50', metaSpend: null, metaRevenue: null });
  const daily = (snapshot.read as { profitPerOrder: { daily: { day: string; amounts: { netSales: string } }[] } }).profitPerOrder.daily;
  assert.deepEqual(daily.slice(-2).map(row => [row.day, row.amounts.netSales]), [
    [dayOffset(-2), '100.00'], [dayOffset(-1), '-30.00'],
  ]);
  const read = snapshot.read as {
    stockRunway: { units30: number; units7: number }[];
    defaultCac: { guestOrdersExcluded: number; reason: string };
  };
  assert.equal(read.defaultCac.reason, 'history_unavailable');
  assert.equal(read.defaultCac.guestOrdersExcluded, 1);
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } })).currency, 'USD');
  assert.equal(read.stockRunway[0].units30, 30);
  assert.equal(read.stockRunway[0].units7, 30);
  assert.equal((await prisma.notification.findFirstOrThrow({
    where: { clientId: client.id, metricKey: 'stock_units', resolvedAt: null },
  })).thresholdValue, 5n);

  queries.length = 0;
  offline = true;
  const query = 'query($days: Int!) { clientsBusinessHealthSignals(days: $days) { clientId computedAt runwayStatus lowRunwayCount } }';
  const latest = { clientId: client.id, computedAt: snapshot.computedAt.toISOString(), runwayStatus: 'OK', lowRunwayCount: 1 };
  for (const days of [7, 30, 90]) {
    const result = await request(query, 'member', { days });
    assert.deepEqual(result.data?.clientsBusinessHealthSignals, [latest]);
  }
  assert.equal(queries.length, 0);
  const [stale] = await fetchBusinessHealthSignals([client], new Date(snapshot.computedAt.getTime() + 37 * 3600_000));
  assert.equal(stale.runwayStatus, 'STALE');
  assert.equal(stale.computedAt, latest.computedAt);

  await syncAllIntegrations();
  const unavailable = await request(query, 'member', { days: 30 });
  assert.equal(unavailable.data.clientsBusinessHealthSignals[0].runwayStatus, 'UNAVAILABLE');
  assert.equal(unavailable.data.clientsBusinessHealthSignals[0].lowRunwayCount, 0);
});

test('order history sync waits for Shopify GraphQL cost capacity before retrying a throttled page', async () => {
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  const shopFetch = globalThis.fetch;
  let firstAt = 0;
  let attempts = 0;
  globalThis.fetch = async (input, init) => {
    if (!String(init?.body).includes('OrderSyncOrders')) return shopFetch(input, init);
    attempts++;
    if (attempts > 1) {
      assert.ok(performance.now() - firstAt >= 240);
      return shopFetch(input, init);
    }
    firstAt = performance.now();
    return Response.json({
      errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
      extensions: { cost: { requestedQueryCost: 300, throttleStatus: {
        maximumAvailable: 1000, currentlyAvailable: 100, restoreRate: 1000,
      } } },
    });
  };
  const result = await syncShopifyOrderHistory(integrationId);
  assert.equal(result.ordersSynced, 1);
  assert.equal(attempts, 2);
});

async function addScheduledMeta(t: TestContext, sourceTimezone = 'UTC') {
  const clientId = 'client-a';
  const organizationId = 'org-move-fwd';
  const metaId = 'business-health-meta-scheduler';
  await prisma.metaConnection.create({ data: { organizationId, encryptedAccessToken: encryptSecret('meta-token'), name: 'Meta' } });
  await prisma.integration.create({ data: {
    id: metaId, clientId, platform: 'meta_ads', sourceAccountId: 'act_987', sourceTimezone, currency: 'USD',
  } });
  t.after(async () => {
    await prisma.metric.deleteMany({ where: { integrationId: metaId } });
    await prisma.integration.delete({ where: { id: metaId } });
    await prisma.metaConnection.delete({ where: { organizationId } });
    await prisma.client.update({ where: { id: clientId }, data: { reportingTimezone: 'UTC' } });
  });
  return metaId;
}

function metaDay(date: string, revenue = '18') {
  return { date_start: date, account_currency: 'USD', spend: '10', action_values: [{ action_type: 'omni_purchase', value: revenue }] };
}

test('scheduled Meta sync covers closed reporting days and retries incomplete data before changing alerts', async t => {
  const { syncAllIntegrations } = await import('../sync-scheduler.js');
  const { closedBusinessHealthRange, readClientBusinessHealth } = await import('./client-business-health.js');
  const now = new Date(today + 'T02:00:00Z');
  t.mock.method(Date, 'now', () => now.getTime());
  const client = { id: 'client-a', reportingTimezone: 'UTC' };
  const metaId = await addScheduledMeta(t);
  const expense = await prisma.clientExpense.create({ data: {
    clientId: client.id, name: 'Handling', type: 'PER_ORDER_FLAT', amount: '30', startDate: dayOffset(-30),
  } });
  t.after(async () => {
    await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
    await prisma.clientExpense.deleteMany({ where: { id: expense.id } });
    await prisma.notification.deleteMany({ where: { clientId: client.id, metricKey: 'break_even_roas' } });
  });
  let metaUnavailable = false;
  let omitLatest = false;
  let requested: { since: string; until: string } | undefined;
  const shopFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'graph.facebook.com') return shopFetch(input, init);
    if (metaUnavailable) return Response.json({ error: { message: 'Unavailable' } }, { status: 503 });
    const { since, until } = JSON.parse(url.searchParams.get('time_range')!);
    requested = { since, until };
    const length = (Date.parse(until) - Date.parse(since)) / 86_400_000 + (omitLatest ? 0 : 1);
    return Response.json({ data: Array.from({ length }, (_, i) => metaDay(addDays(since, i))) });
  };
  const openAlerts = () => prisma.notification.findMany({
    where: { clientId: client.id, metricKey: 'break_even_roas', resolvedAt: null },
  });
  for (const [reportingTimezone, start, end] of [
    ['America/Denver', -31, -1],
    ['Australia/Sydney', -30, -1],
    ['UTC', -30, -1],
  ] as const) {
    const reportingClient = { ...client, reportingTimezone };
    await prisma.client.update({ where: { id: client.id }, data: { reportingTimezone } });
    await syncAllIntegrations();
    assert.deepEqual(requested, { since: dayOffset(start), until: dayOffset(end) }, reportingTimezone);
    const health = await readClientBusinessHealth(reportingClient, closedBusinessHealthRange(reportingClient, now, 30), now);
    assert.equal(health.comparisonAvailable, true, reportingTimezone);
    assert.equal(health.actualMetaRoas, '1.8');
    assert.equal((await openAlerts()).length, 1);
  }
  const [opened] = await openAlerts();
  assert.ok(opened);
  await prisma.clientExpense.delete({ where: { id: expense.id } });

  metaUnavailable = true;
  await syncAllIntegrations();
  assert.equal((await openAlerts())[0]?.id, opened.id);
  const failed = await readClientBusinessHealth(client, closedBusinessHealthRange(client, now, 30), now);
  assert.equal(failed.breakEvenRoas, '1.428571428571428571428571428571428571429');
  assert.equal(failed.comparisonAvailable, false);
  assert.equal(failed.actualMetaRoas, null);

  metaUnavailable = false;
  omitLatest = true;
  await syncAllIntegrations();
  assert.equal((await openAlerts())[0]?.id, opened.id);
  assert.equal((await readClientBusinessHealth(client, closedBusinessHealthRange(client, now, 30), now)).comparisonAvailable, false);

  const ahead = { ...client, reportingTimezone: 'Australia/Sydney' };
  await prisma.client.update({ where: { id: client.id }, data: { reportingTimezone: ahead.reportingTimezone } });
  await prisma.integration.update({ where: { id: metaId }, data: { sourceTimezone: 'America/Denver' } });
  await syncAllIntegrations();
  assert.equal((await openAlerts())[0]?.id, opened.id);
  const lagged = await readClientBusinessHealth(ahead, closedBusinessHealthRange(ahead, now, 30), now);
  assert.equal(lagged.comparisonAvailable, false);
  assert.equal(lagged.actualMetaRoas, null);
  assert.deepEqual(requested, { since: dayOffset(-31), until: dayOffset(-2) });

  // The next run retries the missing day after it closes in the account timezone.
  omitLatest = false;
  now.setUTCHours(8);
  await syncAllIntegrations();
  assert.deepEqual(requested, { since: dayOffset(-30), until: dayOffset(-1) });
  assert.deepEqual(await openAlerts(), []);
  assert.equal((await readClientBusinessHealth(ahead, closedBusinessHealthRange(ahead, now, 30), now)).actualMetaRoas, '1.8');
});

for (const [reportingTimezone, accountTimezone] of [
  ['Australia/Sydney', 'America/Denver'],
  ['America/Denver', 'Australia/Sydney'],
]) {
  test(`break-even opens and recovers on consecutive 02:00 UTC runs for ${reportingTimezone} / ${accountTimezone}`, async t => {
    const { syncAllIntegrations } = await import('../sync-scheduler.js');
    const firstRun = '2026-11-18';
    const now = new Date(firstRun + 'T02:00:00Z');
    t.mock.method(Date, 'now', () => now.getTime());
    const client = { id: 'client-a', reportingTimezone };
    await addScheduledMeta(t, accountTimezone);
    await prisma.shopifyCredential.update({
      where: { integrationId }, data: { encryptedAccessToken: encryptSecret('test-token') },
    });
    await prisma.client.update({ where: { id: client.id }, data: { reportingTimezone } });
    const expense = await prisma.clientExpense.create({ data: {
      clientId: client.id, name: 'Handling', type: 'PER_ORDER_FLAT', amount: '30', startDate: addDays(firstRun, -31),
    } });
    const alerts = { clientId: client.id, metricKey: 'break_even_roas' };
    t.after(async () => {
      await prisma.clientExpense.delete({ where: { id: expense.id } });
      await prisma.notification.deleteMany({ where: alerts });
    });
    historyOrderAt = '2026-11-15T15:00:00Z';
    const requests: { since: string; until: string }[] = [];
    const shopFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname !== 'graph.facebook.com') return shopFetch(input, init);
      const range = JSON.parse(url.searchParams.get('time_range')!);
      requests.push(range);
      const data = [];
      for (let day = range.since; day <= range.until; day = addDays(day, 1)) {
        // The recovery day becomes usable at the third run, when Denver closes it.
        data.push(metaDay(day, day === firstRun ? '350' : '18'));
      }
      return Response.json({ data });
    };

    for (let run = 0; run < 4; run++) {
      now.setUTCDate(18 + run);
      requests.length = 0;
      await syncAllIntegrations();
      const { read } = await prisma.businessHealthSnapshot.findUniqueOrThrow({ where: { clientId: client.id } });
      const health = read as { from: string; to: string; comparisonAvailable: boolean };
      const through = addDays(firstRun, run - 2);
      assert.equal(health.comparisonAvailable, true);
      assert.deepEqual({ from: health.from, to: health.to }, { from: addDays(through, -29), to: through });
      const [alert, ...duplicates] = await prisma.notification.findMany({ where: alerts });
      assert.equal(duplicates.length, 0);
      assert.ok(alert);
      assert.equal(alert.sourceAt.toISOString(), firstRun + 'T02:00:00.000Z');
      assert.equal(alert.resolvedAt?.toISOString() ?? null, run < 2 ? null : '2026-11-20T02:00:00.000Z');
      assert.deepEqual(requests, [{
        since: addDays(through, -29),
        until: accountTimezone === 'America/Denver' ? through : addDays(through, 1),
      }]);
    }
  });
}

test('scheduled Meta sync preserves the origin/main account-day Overview totals across client timezones', async t => {
  const { syncAllIntegrations } = await import('../sync-scheduler.js');
  const { syncMetaInsightsFor } = await import('../meta-resolvers.js');
  const now = new Date(today + 'T02:00:00Z');
  t.mock.method(Date, 'now', () => now.getTime());
  const metaId = await addScheduledMeta(t);
  const integration = await prisma.integration.findUniqueOrThrow({ where: { id: metaId } });
  // origin/main requests the last 30 closed account days, regardless of the client's timezone.
  const accountRange = closedDayRange(now.getTime(), integration.sourceTimezone, 30);
  const requests: typeof accountRange[] = [];
  const shopFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'graph.facebook.com') return shopFetch(input, init);
    const range = JSON.parse(url.searchParams.get('time_range')!);
    requests.push(range);
    const data = [];
    for (let day = range.since; day <= range.until; day = addDays(day, 1)) data.push(metaDay(day));
    return Response.json({ data });
  };
  const overview = (from: string, to: string) => request(`query($from: String!, $to: String!) {
    clientOverview(clientId: "client-a", from: $from, to: $to) { totals { spend metaRevenue } }
  }`, 'member', { from, to });
  for (const reportingTimezone of ['America/Denver', 'Australia/Sydney', 'UTC']) {
    await prisma.client.update({ where: { id: 'client-a' }, data: { reportingTimezone } });
    requests.length = 0;
    await syncMetaInsightsFor(integration, 30, false, now);
    assert.deepEqual(requests, [accountRange]);
    const baseline = await overview(accountRange.since, accountRange.until);
    const latestDay = await overview(accountRange.until, accountRange.until);
    assert.deepEqual(latestDay, { data: { clientOverview: { totals: { spend: 10, metaRevenue: 18 } } } });
    await prisma.metric.deleteMany({ where: { integrationId: metaId } });

    await syncAllIntegrations();
    assert.deepEqual(await overview(accountRange.until, accountRange.until), latestDay, reportingTimezone);
    assert.deepEqual(await overview(accountRange.since, accountRange.until), baseline, reportingTimezone);
    await prisma.metric.deleteMany({ where: { integrationId: metaId } });
  }
});

test('scheduled Meta sync imports an account day that closes while the run is in progress', async t => {
  const { syncAllIntegrations } = await import('../sync-scheduler.js');
  const tz = 'America/St_Johns';
  // The run starts just before the account's midnight and reaches Meta just after it.
  const later = Date.parse(localMidnightInstant(today, tz)) + 30 * 60_000;
  const started = later - 60 * 60_000;
  let calls = 0;
  t.mock.method(Date, 'now', () => (calls++ === 0 ? started : later));
  await addScheduledMeta(t, tz);
  const expected = closedDayRange(later, tz, 30);
  assert.notEqual(expected.until, closedDayRange(started, tz, 30).until);
  const untils: string[] = [];
  const shopFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'graph.facebook.com') return shopFetch(input, init);
    const range = JSON.parse(url.searchParams.get('time_range')!);
    untils.push(range.until);
    const data = [];
    for (let day = range.since; day <= range.until; day = addDays(day, 1)) data.push(metaDay(day));
    return Response.json({ data });
  };
  try {
    await syncAllIntegrations();
  } finally {
    globalThis.fetch = shopFetch;
  }
  // origin/main reads the clock when each account's sync starts, so it imports the newly closed day.
  assert.deepEqual(untils, [expected.until]);
});

test('a completed install starts the store\'s first sync and a history failure preserves daily totals', async () => {
  const { syncQueueIdle } = await import('../sync-scheduler.js');
  await prisma.metric.deleteMany({ where: { integrationId } });
  const previous = process.env.SYNC_SCHEDULE;
  const shopFetch = globalThis.fetch;
  let dailyCountAtHistoryStart: number | undefined;
  globalThis.fetch = async (input, init) => {
    if (String(init?.body).includes('OrderSyncInstallation')) {
      dailyCountAtHistoryStart = (await dailyRows('net_sales')).length;
      return new Response(null, { status: 503 });
    }
    return shopFetch(input, init);
  };
  process.env.SYNC_SCHEDULE = '';
  try {
    assert.equal(await completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' })), SHOP);
    await syncQueueIdle();
  } finally {
    process.env.SYNC_SCHEDULE = previous;
    globalThis.fetch = shopFetch;
  }
  assert.equal(dailyCountAtHistoryStart, 2, 'daily totals are already stored');
  assert.equal(await prisma.metric.count({ where: { integrationId, metricKey: 'order_revenue' } }), 2);
  assert.deepEqual((await dailyRows('net_sales')).map(row => row.sourceKey), ['day:' + dayOffset(-2), 'day:' + dayOffset(-1)]);
});

const money = (amount: string) => ({ shopMoney: { amount } });
const connection = <T>(nodes: T[], endCursor: string | null = null) => ({
  nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor },
});
function historyLine(id: number, amount: string, cost: string | null, currentQuantity = 1) {
  return {
    id: `gid://shopify/LineItem/${id}`, currentQuantity, isGiftCard: id === 5, product: { id: 'gid://shopify/Product/1' },
    priceAfterAllDiscountsBeforeTaxesSet: money(amount),
    variant: { id: `gid://shopify/ProductVariant/${id}`, inventoryItem: { unitCost: cost === null ? null : { amount: cost } } },
  };
}
function historyOrder(id: number, processedAt: string, lineItems: ReturnType<typeof connection<ReturnType<typeof historyLine>>>) {
  return {
    id: `gid://shopify/Order/${id}`, createdAt: processedAt, processedAt, updatedAt: processedAt,
    cancelledAt: null, test: false, currencyCode: 'USD', customer: { id: 'gid://shopify/Customer/456' },
    lineItems, refunds: [] as Array<{ id: string; processedAt: string; totalRefundedSet: ReturnType<typeof money>; duties: [] }>,
  };
}

/**
 * Delivers shop/redact as Shopify does after an uninstall: the stored token is revoked (401), so the
 * erasure applies once the pending check is settled.
 */
async function confirmedErasure(shop: string, body: Buffer, webhookId: string = randomUUID()) {
  const { applyShopifyWebhook, reconcileUninstalls } = await import('./shopify-oauth.js');
  const before = shopQueryStatus;
  shopQueryStatus = 401;
  try {
    await applyShopifyWebhook(shop, 'shop/redact', body, webhookId);
    await reconcileUninstalls();
  } finally {
    shopQueryStatus = before;
  }
}

function mockHistory(t: TestContext, respond: (operation: string, variables: Record<string, unknown>) => object | Response, shopId?: string) {
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes('/graphql.json')) return original(input, init);
    assert.match(String(input), /\/admin\/api\/2026-10\/graphql\.json$/);
    const { query, variables } = JSON.parse(String(init?.body));
    const operation = /query (\w+)/.exec(query)?.[1];
    // Shop id checks (install, uninstall and erasure) go to the file's Shopify mock.
    if (query === '{ shop { id } }') return original(input, init);
    if (operation === 'OrderSyncInstallation') {
      return Response.json({ data: { shop: { createdAt: '2022-01-01T00:00:00Z', ...(shopId ? { id: shopId } : {}) },
        currentAppInstallation: { accessScopes: scopeGranted.split(',').map(handle => ({ handle })) } } });
    }
    assert.ok(operation);
    const result = respond(operation, variables);
    return result instanceof Response ? result : Response.json({ data: result });
  });
}

async function cleanHistory() {
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
  await prisma.shopifyOrderSync.deleteMany({ where: { integrationId } });
  await completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' }));
}

function storedHistory() {
  return prisma.shopifyOrder.findMany({
    where: { integrationId }, orderBy: { shopifyId: 'asc' },
    include: {
      lines: { orderBy: { shopifyId: 'asc' } },
      refunds: { orderBy: { shopifyId: 'asc' }, include: { lines: { orderBy: { sourceKey: 'asc' } } } },
    },
  });
}

test('order history paginates orders and lines, preserves null and frozen cost, and replays idempotently', async t => {
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  const now = new Date('2026-11-20T02:00:00Z');
  const paged = historyOrder(1, '2026-11-19T03:00:00Z', connection([historyLine(1, '10.25', '2.35')], 'lines-2'));
  const second = historyOrder(2, '2026-11-19T04:00:00Z', connection([historyLine(3, '5', null)]));
  let changed = false;
  const cursors: unknown[] = [];
  mockHistory(t, (operation, variables) => {
    if (operation === 'OrderSyncLines') {
      assert.deepEqual(variables, { id: paged.id, after: 'lines-2' });
      return { order: { lineItems: connection([historyLine(5, '2', null)]) } };
    }
    assert.equal(operation, 'OrderSyncOrders');
    cursors.push(variables.after);
    if (!changed) {
      assert.equal(variables.sort, 'CREATED_AT');
      assert.equal(variables.search, "created_at:>='2026-09-21T02:00:00.000Z' created_at:<'2026-11-20T02:00:00.000Z'");
    } else {
      assert.equal(variables.sort, 'UPDATED_AT');
      assert.equal(variables.search, "updated_at:>='2026-11-18T02:00:00.000Z' updated_at:<'2026-11-21T02:00:00.000Z'");
    }
    if (variables.after === 'orders-2') return { orders: connection([second]) };
    const firstLine = changed ? historyLine(1, '10.25', '7.50') : paged.lineItems.nodes[0];
    return { orders: connection([{ ...paged, lineItems: connection([firstLine], 'lines-2') }], 'orders-2') };
  });

  await syncShopifyOrderHistory(integrationId, now);
  const initial = await storedHistory();
  assert.deepEqual(initial.flatMap(order => order.lines.map(line => [line.unitCost, line.costSource, line.isGiftCard])), [
    ['2.35', 'shopify_at_sync', false], [null, 'none', true], [null, 'none', false],
  ]);
  assert.equal(initial[0].customerId, 'gid://shopify/Customer/456');
  assert.equal(initial[0].lines[0].discountedSubtotal, '10.25');

  changed = true;
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-21T02:00:00Z'));
  assert.deepEqual(await storedHistory(), initial);
  assert.deepEqual(cursors, [null, 'orders-2', null, 'orders-2']);
});

test('updated orders store late line and standalone refunds on their processed dates', async t => {
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  const line = historyLine(1, '24.60', '4', 2);
  const order = historyOrder(1, '2026-11-01T02:00:00Z', connection([line]));
  const lineRefund = 'gid://shopify/Refund/40', standalone = 'gid://shopify/Refund/41';
  const refundAt = '2026-11-20T04:00:00Z', standaloneAt = '2026-11-21T04:00:00Z';
  const retainedLine = historyLine(1, '12.30', '9');
  let refunded = false;
  mockHistory(t, (operation, variables) => {
    if (operation === 'OrderSyncOrders') {
      if (!refunded) return { orders: connection([order]) };
      assert.equal(variables.sort, 'UPDATED_AT');
      return { orders: connection([{
        ...order, updatedAt: standaloneAt, lineItems: connection([retainedLine]),
        refunds: [
          { id: lineRefund, processedAt: refundAt, totalRefundedSet: money('18.20'), duties: [{ amountSet: money('0.70') }] },
          { id: standalone, processedAt: standaloneAt, totalRefundedSet: money('3.14'), duties: [] },
        ],
      }]) };
    }
    assert.equal(operation, 'OrderSyncRefund');
    if (variables.shippingAfter === 'shipping-2') {
      assert.equal(variables.id, lineRefund);
      assert.equal(variables.lines, false);
      return { node: { refundShippingLines: connection([{ subtotalAmountSet: money('1.25'), taxAmountSet: money('0.25') }]) } };
    }
    const hasLine = variables.id === lineRefund;
    return { node: {
      refundLineItems: connection(hasLine ? [{
        id: 'gid://shopify/RefundLineItem/50', quantity: 1, subtotalSet: money('12.30'),
        totalTaxSet: money('1.10'), lineItem: retainedLine,
      }] : []),
      refundShippingLines: hasLine
        ? connection([{ subtotalAmountSet: money('2'), taxAmountSet: money('0.40') }], 'shipping-2') : connection([]),
      orderAdjustments: connection(hasLine ? [{ taxAmountSet: money('-0.20') }] : []),
    } };
  });
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));
  assert.equal((await storedHistory())[0].refunds.length, 0);
  refunded = true;
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-22T02:00:00Z'));

  const [stored] = await storedHistory();
  assert.deepEqual([stored.lines[0].quantity, stored.lines[0].discountedSubtotal, stored.lines[0].unitCost], [2, '24.6', '4']);
  assert.deepEqual(stored.refunds.map(refund => [
    refund.processedAt.toISOString(), refund.standaloneAmount, refund.shippingAmount, refund.taxAmount,
  ]), [
    ['2026-11-20T04:00:00.000Z', '0', '3.25', '1.95'],
    ['2026-11-21T04:00:00.000Z', '3.14', '0', '0'],
  ]);
  assert.deepEqual(stored.refunds[0].lines.map(line => [line.orderLineId, line.quantity, line.subtotal]), [[stored.lines[0].id, 1, '12.30']]);
  assert.equal(stored.refunds[1].lines.length, 0);
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-23T02:00:00Z'));
  assert.deepEqual(await storedHistory(), [stored]);
});

test('order history works without optional access and backfills older orders after re-approval', async t => {
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  const previous = process.env.SHOPIFY_REQUEST_ALL_ORDERS;
  t.after(() => {
    if (previous === undefined) delete process.env.SHOPIFY_REQUEST_ALL_ORDERS;
    else process.env.SHOPIFY_REQUEST_ALL_ORDERS = previous;
  });
  process.env.SHOPIFY_REQUEST_ALL_ORDERS = 'false';
  const query = new URLSearchParams({ shop: SHOP });
  const initial = await buildAuthorizeUrl(query, 's');
  assert.equal(new URL(initial).searchParams.get('scope'), SHOPIFY_SCOPES);
  process.env.SHOPIFY_REQUEST_ALL_ORDERS = 'true';
  const expanded = new URL(await buildAuthorizeUrl(query, 's'));
  assert.equal(expanded.searchParams.get('scope'), SHOPIFY_SCOPES + ',read_all_orders');
  expanded.searchParams.set('scope', SHOPIFY_SCOPES);
  assert.equal(expanded.toString(), initial);
  // Shopify returns only the required scopes even though the optional one was requested.
  await cleanHistory();
  const recent = historyOrder(2, '2026-11-19T03:00:00Z', connection([historyLine(2, '10', null)]));
  const historical = historyOrder(1, '2024-01-01T02:00:00Z', connection([historyLine(1, '20', '5')]));
  let fail = false;
  mockHistory(t, (operation, variables) => {
    assert.equal(operation, 'OrderSyncOrders');
    const full = scopeGranted.includes('read_all_orders');
    assert.equal(String(variables.search).includes("created_at:>='1970-01-01"), full);
    if (fail) return new Response(null, { status: 503 });
    return { orders: connection(full ? [historical, recent] : [recent]) };
  });
  const statusQuery = '{ integrations(clientId: "client-a") { platform shopifyOrderSync { readAllOrdersGranted needsReapproval backfillComplete historyComplete oldestOrderAt } } }';
  const status = async () => (await request(statusQuery, 'member')).data.integrations
    .find((integration: { platform: string }) => integration.platform === 'shopify').shopifyOrderSync;

  const now = new Date('2026-11-20T02:00:00Z');
  await syncShopifyOrderHistory(integrationId, now);
  assert.deepEqual(await status(), {
    readAllOrdersGranted: false, needsReapproval: true, backfillComplete: true, historyComplete: false,
    oldestOrderAt: '2026-11-19T03:00:00.000Z',
  });
  assert.ok((await request(statusQuery, 'outsider')).errors?.length);
  // With the flag off, re-approving cannot add the scope, so no prompt is shown.
  process.env.SHOPIFY_REQUEST_ALL_ORDERS = 'false';
  assert.equal((await status()).needsReapproval, false);
  process.env.SHOPIFY_REQUEST_ALL_ORDERS = 'true';

  scopeGranted += ',read_all_orders';
  await completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' }));
  const next = new Date('2026-11-21T02:00:00Z');
  fail = true;
  await assert.rejects(syncShopifyOrderHistory(integrationId, next), /503/);
  assert.deepEqual(await status(), {
    readAllOrdersGranted: true, needsReapproval: false, backfillComplete: false, historyComplete: false,
    oldestOrderAt: '2026-11-19T03:00:00.000Z',
  });
  const checkpoint = await prisma.shopifyOrderSync.findUniqueOrThrow({ where: { integrationId } });
  assert.equal(checkpoint.lastSyncCursor.toISOString(), now.toISOString());

  fail = false;
  recent.lineItems.nodes[0] = historyLine(2, '10', '3.50');
  await syncShopifyOrderHistory(integrationId, next);
  assert.deepEqual(await status(), {
    readAllOrdersGranted: true, needsReapproval: false, backfillComplete: true, historyComplete: true,
    oldestOrderAt: '2024-01-01T02:00:00.000Z',
  });
  assert.deepEqual((await storedHistory()).map(order => [order.lines[0].unitCost, order.lines[0].costSource]), [
    ['5', 'shopify_backfill'], ['3.50', 'shopify_at_sync'],
  ]);
});

test('Shopify redaction removes stored customer IDs and cascades stored shop history', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  const date = '2026-11-19T03:00:00Z';
  const order = historyOrder(1, date, connection([historyLine(1, '20', '5')]));
  const orders = [order];
  mockHistory(t, () => ({ orders: connection(orders) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));
  const body = (payload: unknown) => Buffer.from(JSON.stringify(payload));
  const customerRedact = { shop_domain: SHOP, customer: { id: 456 }, orders_to_redact: [] };
  // The store and topic must be in the signed body: a missing or other store, a body of the wrong
  // shape for the topic, or no JSON object at all changes nothing.
  for (const payload of [
    { customer: { id: 456 }, orders_to_redact: [] }, { ...customerRedact, shop_domain: 'other.myshopify.com' },
    { shop_domain: SHOP, customer: { id: 456 } }, { ...customerRedact, data_request: { id: 1 } }, null, [],
  ]) await applyShopifyWebhook(SHOP, 'customers/redact', body(payload));
  await applyShopifyWebhook(SHOP, 'customers/redact', Buffer.from('not JSON'));
  assert.equal((await storedHistory())[0].customerId, 'gid://shopify/Customer/456');
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }), 0);

  // Without a valid delivery id nothing is applied.
  for (const id of [undefined, '', ' ', 'x'.repeat(129), 'bad id']) {
    assert.equal(await applyShopifyWebhook(SHOP, 'customers/redact', body(customerRedact), id), 0);
  }
  assert.equal((await storedHistory())[0].customerId, 'gid://shopify/Customer/456');
  assert.equal(await applyShopifyWebhook(SHOP, 'customers/redact', body(customerRedact), randomUUID()), 1);
  assert.equal((await storedHistory())[0].customerId, null);
  await applyShopifyWebhook(SHOP, 'customers/redact', body({ ...customerRedact, customer: { id: '456' } }), randomUUID());
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }), 1);
  orders.push(historyOrder(2, date, connection([])));
  const otherCustomer = historyOrder(3, date, connection([]));
  otherCustomer.customer.id = 'gid://shopify/Customer/789';
  orders.push(otherCustomer);
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-21T02:00:00Z'));
  const [redacted, newOrder, otherOrder] = await storedHistory();
  assert.deepEqual([redacted, newOrder, otherOrder].map(row => [row.customerId, row.customerRedacted]), [
    [null, true], [null, true], [otherCustomer.customer.id, false],
  ]);
  assert.equal(redacted.lines.length, 1);

  // A signed customer request re-sent under the shop/redact topic, or a shop body without its
  // store, deletes nothing.
  for (const payload of [customerRedact, { shop_domain: SHOP, customer: null }, {}, { shop_domain: 'other.myshopify.com' }, null]) {
    await applyShopifyWebhook(SHOP, 'shop/redact', body(payload), randomUUID());
  }
  await applyShopifyWebhook(SHOP, 'shop/redact', undefined, randomUUID());
  // A valid erasure without Shopify's webhook id could not be recognised on a retry, so it is not applied.
  await applyShopifyWebhook(SHOP, 'shop/redact', body({ shop_id: 1, shop_domain: SHOP }));
  await applyShopifyWebhook(SHOP, 'shop/redact', body({ shop_id: 1, shop_domain: SHOP }), '  ');
  assert.equal((await storedHistory()).length, 3);
  assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken);
  // The store still has a token Shopify accepts: an erasure for it is stale and changes nothing.
  await applyShopifyWebhook(SHOP, 'shop/redact', body({ shop_id: 1, shop_domain: SHOP }), randomUUID());
  const { reconcileUninstalls } = await import('./shopify-oauth.js');
  await reconcileUninstalls();
  assert.equal((await storedHistory()).length, 3);
  assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken);
  assert.equal((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).erasurePendingAt, null);
  // Once Shopify rejects the token, the erasure applies.
  await confirmedErasure(SHOP, body({ shop_id: 1, shop_domain: SHOP }));
  assert.equal((await storedHistory()).length, 0);
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }), 0);
  assert.equal(await prisma.shopifyOrderLine.count({ where: { orderId: redacted.id } }), 0);
  assert.equal(await prisma.shopifyOrderSync.findUnique({ where: { integrationId } }), null);
});

test('Shopify redaction by order IDs alone covers synced orders and orders synced later', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const date = '2026-11-19T03:00:00Z';
  const orders = [historyOrder(11, date, connection([])), historyOrder(12, date, connection([])), historyOrder(5011, date, connection([]))];
  mockHistory(t, () => ({ orders: connection(orders) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));

  // Orders 11 and 5011 are stored, 5011 well past the first batch of IDs; order 13 is not synced yet.
  // No customer ID is sent.
  const unrelated = Array.from({ length: 1_500 }, (_, i) => 100_000 + i);
  const body = Buffer.from(JSON.stringify({
    shop_domain: SHOP, customer: null, orders_to_redact: [11, '13', 'x', -1, ...unrelated, 5011],
  }));
  assert.equal(await applyShopifyWebhook(SHOP, 'customers/redact', body, randomUUID()), 2);
  assert.equal(await prisma.shopifyRedactedOrder.count({ where: { integrationId } }), 1_503);

  orders.push(historyOrder(13, date, connection([])));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-21T02:00:00Z'));
  assert.deepEqual((await storedHistory()).map(row => [row.shopifyId, row.customerId, row.customerRedacted]), [
    ['gid://shopify/Order/11', null, true],
    ['gid://shopify/Order/12', 'gid://shopify/Customer/456', false],
    ['gid://shopify/Order/13', null, true],
    ['gid://shopify/Order/5011', null, true],
  ]);
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }), 0);
});

test('a Shopify data request is recorded once, alerts the team without identifiers, and exports for managers', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const date = '2026-11-19T03:00:00Z';
  const other = historyOrder(23, date, connection([historyLine(9, '12', '4')]));
  other.customer.id = 'gid://shopify/Customer/789';
  mockHistory(t, () => ({ orders: connection([historyOrder(21, date, connection([historyLine(7, '30', '9')])), historyOrder(22, date, connection([])), other]) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));

  const send = (topic: string, payload: object) => applyShopifyWebhook(SHOP, topic, Buffer.from(JSON.stringify(payload)), randomUUID());
  const dataRequest = { shop_domain: SHOP, customer: { id: 456 }, orders_requested: [21, 23], data_request: { id: 9001 } };
  // No request id, no signed store, or a redaction body: nothing is recorded.
  assert.equal(await send('customers/data_request', { ...dataRequest, data_request: {} }), 0);
  assert.equal(await send('customers/data_request', { ...dataRequest, shop_domain: undefined }), 0);
  assert.equal(await send('customers/data_request', { shop_domain: SHOP, customer: { id: 456 }, orders_to_redact: [21] }), 0);
  assert.equal(await prisma.shopifyDataRequest.count(), 0);

  // Order 23 is named but stored under customer 789, so it is not part of customer 456's data.
  assert.equal(await send('customers/data_request', dataRequest), 2);
  // Shopify retries the delivery; the request is recorded and raised once.
  assert.equal(await send('customers/data_request', dataRequest), 0);
  assert.equal(await prisma.shopifyDataRequest.count({ where: { integrationId } }), 1);
  const alerts = await prisma.notification.findMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].organizationId, 'org-move-fwd');
  assert.match(alerts[0].message, /stores 2 of this customer's orders/);
  assert.match(alerts[0].message, /1 requested order is stored under a different customer and left out/);
  assert.doesNotMatch(alerts[0].message + alerts[0].title, /456|9001|21|23|myshopify/);

  const exportQuery = 'query($c: ID!, $r: ID!) { shopifyDataRequestDownload(clientId: $c, requestKey: $r) { file } }';
  const key = integrationId + ':9001';
  assert.equal(alerts[0].subjectKey, key);
  // Analysts see the alert but cannot download customer data; other clients' requests are not found.
  assert.ok((await request(exportQuery, 'member', { c: 'client-a', r: key })).errors?.length);
  assert.ok((await request(exportQuery, 'outsider', { c: 'client-a', r: key })).errors?.length);
  for (const wrong of ['9001', integrationId + ':1234', 'other-integration:9001', key + ':x']) {
    assert.ok((await request(exportQuery, 'admin', { c: 'client-a', r: wrong })).errors?.length, wrong);
  }
  const reviewQuery = 'query($c: ID!, $r: ID!) { shopifyDataRequestDownload(clientId: $c, requestKey: $r) { exportRevision ordersToReview } }';
  assert.ok((await request(reviewQuery, 'member', { c: 'client-a', r: key })).errors?.length);
  assert.ok((await request(reviewQuery, 'outsider', { c: 'client-a', r: key })).errors?.length);
  assert.deepEqual((await request(reviewQuery, 'admin', { c: 'client-a', r: key })).data?.shopifyDataRequestDownload?.ordersToReview, []);
  const exported = JSON.parse((await request(exportQuery, 'admin', { c: 'client-a', r: key })).data!.shopifyDataRequestDownload.file as string);
  assert.equal(exported.requestId, '9001');
  assert.equal(exported.customerId, 'gid://shopify/Customer/456');
  assert.deepEqual(exported.orders.map((row: { shopifyId: string }) => row.shopifyId).sort(),
    ['gid://shopify/Order/21', 'gid://shopify/Order/22']);
  assert.match(exported.ordersLeftOut, /^1 requested order/);
  assert.doesNotMatch(JSON.stringify(exported), /Order\/23|Customer\/789/);
  const withLines = exported.orders.find((row: { shopifyId: string }) => row.shopifyId === 'gid://shopify/Order/21');
  assert.equal(withLines.lines.length, 1);
  assert.equal(withLines.lines[0].id, undefined, 'no internal row ids');
  const recorded = await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId } });
  assert.ok(recorded.exportedAt, 'the download is recorded');
  // Downloading does not close the request: a manager marks it sent after delivering it.
  assert.equal(recorded.sentAt, null);
  assert.equal((await prisma.notification.findFirstOrThrow({ where: { id: alerts[0].id } })).resolvedAt, null);
  // Managers see every open request, independent of notifications; analysts cannot list them.
  const openQuery = '{ openShopifyDataRequests { total items { requestKey clientId clientName receivedAt dueAt exportedAt customerUnidentified } } }';
  assert.ok((await request(openQuery, 'member')).errors?.length);
  const page = (await request(openQuery, 'admin')).data!.openShopifyDataRequests as { total: number; items: { requestKey: string; receivedAt: string; dueAt: string; exportedAt: string | null }[] };
  assert.equal(page.total, 1);
  const open = page.items;
  assert.deepEqual(open.map(row => row.requestKey), [key]);
  assert.equal(Date.parse(open[0].dueAt) - Date.parse(open[0].receivedAt), 30 * 86_400_000);
  assert.ok(open[0].exportedAt);
  assert.doesNotMatch(JSON.stringify(open), /456|Order\//);
  const markSent = 'mutation($c: ID!, $r: ID!, $v: String!) { markShopifyDataRequestSent(clientId: $c, requestKey: $r, exportRevision: $v) }';
  assert.match(exported.exportRevision, /^[0-9a-f]{32}\.[0-9a-f]{16}$/);
  assert.equal(recorded.exportRevision, exported.exportRevision);
  assert.ok((await request(markSent, 'member', { c: 'client-a', r: key, v: exported.exportRevision })).errors?.length, 'analysts cannot close it');
  assert.match((await request(markSent, 'admin', { c: 'client-a', r: key, v: 'f'.repeat(32) })).errors?.[0]?.message ?? '', /latest export/);
  assert.equal((await request(markSent, 'admin', { c: 'client-a', r: key, v: exported.exportRevision })).data?.markShopifyDataRequestSent, true);
  assert.ok((await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId } })).sentAt);
  assert.ok((await prisma.notification.findFirstOrThrow({ where: { id: alerts[0].id } })).resolvedAt);
  assert.deepEqual((await request(openQuery, 'admin')).data!.openShopifyDataRequests, { total: 0, items: [] });
  // Paging arguments are bounded.
  assert.ok((await request('{ openShopifyDataRequests(limit: 201) { total } }', 'admin')).errors?.length);
  assert.ok((await request('{ openShopifyDataRequests(offset: -1) { total } }', 'admin')).errors?.length);

  // Redaction scrubs the request, and the export follows: first one order, then the customer and
  // with them every order of theirs.
  const exportOrders = async () => {
    const result = JSON.parse((await request(exportQuery, 'admin', { c: 'client-a', r: key })).data!.shopifyDataRequestDownload.file as string);
    return [result.customerId, result.orders.map((row: { shopifyId: string }) => row.shopifyId).sort()];
  };
  await send('customers/redact', { shop_domain: SHOP, customer: null, orders_to_redact: [23] });
  const scrubbed = await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId } });
  assert.deepEqual([scrubbed.customerId, JSON.parse(scrubbed.requestedOrderIds)], ['gid://shopify/Customer/456', ['gid://shopify/Order/21']]);
  assert.deepEqual(await exportOrders(), ['gid://shopify/Customer/456', ['gid://shopify/Order/21', 'gid://shopify/Order/22']]);
  await send('customers/redact', { shop_domain: SHOP, customer: { id: 456 }, orders_to_redact: [] });
  const emptied = await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId } });
  assert.deepEqual([emptied.customerId, JSON.parse(emptied.requestedOrderIds)], [null, []]);
  assert.deepEqual(await exportOrders(), [null, []]);
  const redactedExport = JSON.parse((await request(exportQuery, 'admin', { c: 'client-a', r: key })).data!.shopifyDataRequestDownload.file as string);
  assert.match(redactedExport.verify, /data was redacted/);

  // A request arriving after a redaction stores none of the erased customer or orders, and its
  // export leaves out redacted orders even when they are named.
  await send('customers/redact', { shop_domain: SHOP, customer: null, orders_to_redact: [22] });
  assert.equal(await send('customers/data_request', { shop_domain: SHOP, customer: { id: 456 }, orders_requested: [21, 22, 99], data_request: { id: 9002 } }), 0);
  const late = await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '9002' } });
  const early = await request(markSent, 'admin', { c: 'client-a', r: integrationId + ':9002', v: exported.exportRevision });
  assert.match(early.errors?.[0]?.message ?? '', /Download the latest export/);
  // The customer is erased, so none of the orders the request names are kept, not even unsynced 99.
  assert.deepEqual([late.customerId, JSON.parse(late.requestedOrderIds)], [null, []]);
  // For a customer not erased, only the redacted orders are dropped. Their one stored order, 23, is redacted.
  assert.equal(await send('customers/data_request', { shop_domain: SHOP, customer: { id: 789 }, orders_requested: [22, 99], data_request: { id: 9003 } }), 0);
  const third = await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '9003' } });
  assert.deepEqual([third.customerId, JSON.parse(third.requestedOrderIds)], ['gid://shopify/Customer/789', ['gid://shopify/Order/99']]);
  const lateExport = JSON.parse((await request(exportQuery, 'admin', { c: 'client-a', r: integrationId + ':9002' })).data!.shopifyDataRequestDownload.file as string);
  assert.deepEqual([lateExport.customerId, lateExport.orders], [null, []]);

  // Shop redaction removes the requests and their alerts.
  await confirmedErasure(SHOP, Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: SHOP })));
  assert.equal(await prisma.shopifyDataRequest.count({ where: { integrationId } }), 0);
  assert.equal(await prisma.notification.count({ where: { clientId: 'client-a', metricType: 'privacy' } }), 0);
});

test('Shopify IDs above the safe integer range reach storage exactly', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const big = '9007199254740993123';
  const bigger = '9007199254740993125';
  const date = '2026-11-19T03:00:00Z';
  const order = historyOrder(0, date, connection([]));
  order.id = 'gid://shopify/Order/' + big;
  mockHistory(t, () => ({ orders: connection([order]) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));

  // Raw signed JSON with bare numbers: JSON.parse would round these to 9007199254740994000-ish values.
  const raw = (text: string) => Buffer.from(text);
  assert.equal(await applyShopifyWebhook(SHOP, 'customers/data_request', raw(
    `{"shop_domain":"${SHOP}","customer":{"id":456},"orders_requested":[${big}],"data_request":{"id":${bigger}}}`,
  )), 1);
  const recorded = await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: bigger } });
  assert.deepEqual(JSON.parse(recorded.requestedOrderIds), ['gid://shopify/Order/' + big]);

  assert.equal(await applyShopifyWebhook(SHOP, 'customers/redact', raw(
    `{"shop_domain":"${SHOP}","customer":null,"orders_to_redact":[${big},${bigger}]}`,
  ), randomUUID()), 1);
  assert.deepEqual((await prisma.shopifyRedactedOrder.findMany({ where: { integrationId }, orderBy: { orderId: 'asc' } })).map(row => row.orderId),
    ['gid://shopify/Order/' + big, 'gid://shopify/Order/' + bigger]);
  assert.deepEqual((await storedHistory()).map(row => [row.shopifyId, row.customerRedacted]), [['gid://shopify/Order/' + big, true]]);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
});

test('app/uninstalled must name the store by the Shopify shop id recorded at install', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  await cleanHistory();
  const credential = () => prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  // The install read the shop id, exactly, from Shopify.
  assert.equal((await credential()).shopifyShopId, '9007199254740993001');
  const { reconcileUninstalls } = await import('./shopify-oauth.js');
  // The delivery only records a pending check; reconcileUninstalls settles it with Shopify.
  const uninstall = async (text: string) => {
    await applyShopifyWebhook(SHOP, 'app/uninstalled', Buffer.from(text));
    await reconcileUninstalls();
  };
  // Shopify rejects the old token: the uninstall is current.
  shopQueryStatus = 401;
  t.after(() => { shopQueryStatus = 200; });
  // Another store's id, no id, or a privacy body: the token stays. The domain is null, as Shopify can send it.
  for (const text of [
    `{"id":9007199254740993002,"myshopify_domain":null}`, '{"myshopify_domain":null}', '{}',
    `{"id":9007199254740993001,"myshopify_domain":"other.myshopify.com"}`,
    `{"id":9007199254740993001,"shop_domain":"${SHOP}"}`,
  ]) {
    await uninstall(text);
    assert.ok((await credential()).encryptedAccessToken, text);
  }
  await uninstall(`{"id":9007199254740993001,"myshopify_domain":null}`);
  assert.equal((await credential()).encryptedAccessToken, null);

  // A store installed before the id was recorded needs its exact signed domain; a null domain is
  // never enough, since the shop header is unsigned.
  await cleanHistory();
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { shopifyShopId: null } });
  for (const text of [`{"id":1,"myshopify_domain":"other.myshopify.com"}`, `{"id":1,"myshopify_domain":null}`, `{"id":1}`]) {
    await uninstall(text);
    assert.ok((await credential()).encryptedAccessToken, text);
  }
  await uninstall(`{"id":1,"myshopify_domain":"${SHOP}"}`);
  assert.equal((await credential()).encryptedAccessToken, null);
});

test('a delayed uninstall from before a reinstall keeps the new token', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  await cleanHistory();
  const credential = () => prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  const { reconcileUninstalls } = await import('./shopify-oauth.js');
  const deliver = () => applyShopifyWebhook(SHOP, 'app/uninstalled', Buffer.from('{"id":9007199254740993001,"myshopify_domain":null}'));
  t.after(() => { shopQueryStatus = 200; });
  // The delivery itself never calls Shopify: it records the check and returns. A background check also
  // starts at once, so the assertions below look at the outcome, not at which run settled it.
  // The store reinstalled, so Shopify still accepts the current token: the old uninstall changes nothing.
  shopQueryStatus = 200;
  await deliver();
  await reconcileUninstalls();
  assert.ok((await credential()).encryptedAccessToken);
  assert.equal((await credential()).uninstallPendingAt, null);
  // Unreachable, or 403 (which Shopify also sends for other reasons): the check stays pending, the token stays.
  for (const status of [503, 403]) {
    shopQueryStatus = status;
    await deliver();
    await reconcileUninstalls();
    assert.ok((await credential()).encryptedAccessToken);
    assert.ok((await credential()).uninstallPendingAt);
  }
  // A reinstall settles the pending check for the old token.
  shopQueryStatus = 200;
  await cleanHistory();
  assert.equal((await credential()).uninstallPendingAt, null);
  shopQueryStatus = 401;
  await deliver();
  await reconcileUninstalls();
  assert.equal((await credential()).encryptedAccessToken, null);
});

test('an uninstall recorded while an older check is asking Shopify stays pending', async t => {
  const { reconcileUninstalls } = await import('./shopify-oauth.js');
  await cleanHistory();
  const credential = () => prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { uninstallPendingAt: new Date('2026-11-20T00:00:00Z') } });
  const newer = new Date('2026-11-20T00:00:05Z');
  // Shopify still accepts the token for the older check, while a new uninstall is recorded meanwhile.
  shopQueryStatus = 200;
  duringShopQuery = async () => { await prisma.shopifyCredential.update({ where: { integrationId }, data: { uninstallPendingAt: newer } }); };
  t.after(() => { duringShopQuery = undefined; });
  await reconcileUninstalls();
  duringShopQuery = undefined;
  assert.deepEqual((await credential()).uninstallPendingAt, newer);
  assert.ok((await credential()).encryptedAccessToken);
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { uninstallPendingAt: null } });
});

test('an applied shop/redact delivery is remembered after the store is removed and connected again', async () => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const shop = 'removed-store.myshopify.com';
  const connect = async () => {
    const integration = await prisma.integration.create({ data: {
      clientId: 'client-a', platform: 'shopify', sourceAccountId: shop, sourceTimezone: 'UTC', currency: 'USD',
      shopifyCredential: { create: { encryptedAccessToken: encryptSecret('token') } },
    } });
    const at = new Date('2026-11-01T00:00:00Z');
    await prisma.shopifyOrder.create({ data: {
      integrationId: integration.id, shopifyId: 'gid://shopify/Order/61', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, currency: 'USD',
    } });
    return integration.id;
  };
  const body = Buffer.from(JSON.stringify({ shop_id: 2, shop_domain: shop }));
  const first = await connect();
  await confirmedErasure(shop, body, 'delivery-removed');
  assert.equal(await prisma.shopifyOrder.count({ where: { integrationId: first } }), 0);
  // The store is removed and connected again; Shopify retries the delivery it already applied.
  await prisma.integration.delete({ where: { id: first } });
  const second = await connect();
  await applyShopifyWebhook(shop, 'shop/redact', body, 'delivery-removed');
  assert.equal(await prisma.shopifyOrder.count({ where: { integrationId: second } }), 1);
  assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: second } })).encryptedAccessToken);
  await prisma.integration.delete({ where: { id: second } });
});

test('a deferred erasure is settled by the background check once committed', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  mockHistory(t, () => ({ orders: connection([historyOrder(81, '2026-11-19T03:00:00Z', connection([]))]) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));
  shopQueryStatus = 401;
  t.after(() => { shopQueryStatus = 200; });
  // No direct reconcile here: only the scheduler started by the delivery settles it.
  await applyShopifyWebhook(SHOP, 'shop/redact', Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: SHOP })), randomUUID());
  for (let i = 0; i < 50 && (await storedHistory()).length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await storedHistory()).length, 0);
  const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  assert.deepEqual([credential.encryptedAccessToken, credential.erasurePendingAt], [null, null]);
});

test('replacing the store app drops pending checks, and a deferred erasure needs Shopify to reject the token', async () => {
  const { reconcileUninstalls } = await import('./shopify-oauth.js');
  await cleanHistory();
  const before = await prisma.shopifyOrder.count({ where: { integrationId } });
  const credential = () => prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  // A pending erasure whose token is then removed locally, not revoked by Shopify: nothing is erased.
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { erasurePendingAt: new Date(), encryptedAccessToken: null } });
  await reconcileUninstalls();
  assert.equal((await credential()).erasurePendingAt, null);
  assert.equal(await prisma.shopifyOrder.count({ where: { integrationId } }), before);
  assert.equal((await credential()).shopErasedAt, null);
  // Replacing the app while an erasure waits on the old token: Shopify is asked about that token first.
  const { checkPendingErasure, ErasureUnconfirmedError } = await import('./shopify-oauth.js');
  const replacement = { clientId: 'client-a', shop: SHOP, sourceTimezone: 'UTC', appClientId: 'replacement-app', appClientSecret: 'shpss_replacement' };
  const original = { clientId: 'client-a', shop: SHOP, sourceTimezone: 'UTC', appClientId: 'app-client-id', appClientSecret: APP_SECRET };
  const at = new Date('2026-11-01T00:00:00Z');
  const pendingWithOrder = async (id: number) => {
    await cleanHistory();
    await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/' + id, createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, currency: 'USD' } });
    await prisma.shopifyCredential.update({ where: { integrationId }, data: { erasurePendingAt: new Date(), uninstallPendingAt: new Date() } });
  };
  const orders = () => prisma.shopifyOrder.count({ where: { integrationId } });
  try {
    await pendingWithOrder(91);
    // Without the check, or with Shopify unreachable, nothing is replaced and nothing erased.
    await assert.rejects(registerShopifyApp(replacement), ErasureUnconfirmedError);
    shopQueryStatus = 503;
    await assert.rejects(checkPendingErasure(SHOP), ErasureUnconfirmedError);
    assert.equal(await orders(), 1);
    assert.ok((await credential()).erasurePendingAt);
    assert.ok((await credential()).encryptedAccessToken);
    // Shopify still accepts the old token: the erasure is stale; the app is replaced and the data kept.
    shopQueryStatus = 200;
    await registerShopifyApp({ ...replacement, erasureCheck: await checkPendingErasure(SHOP) });
    assert.equal(await orders(), 1);
    assert.deepEqual([(await credential()).erasurePendingAt, (await credential()).shopErasedAt], [null, null]);
    // A check made against another token than the one stored is refused.
    await registerShopifyApp(original);
    await pendingWithOrder(92);
    shopQueryStatus = 401;
    const staleCheck = await checkPendingErasure(SHOP);
    await prisma.shopifyCredential.update({ where: { integrationId }, data: { encryptedAccessToken: encryptSecret('other-token') } });
    await assert.rejects(registerShopifyApp({ ...replacement, erasureCheck: staleCheck }), ErasureUnconfirmedError);
    assert.equal(await orders(), 1);
    // Shopify rejects the old token: the old installation's data is erased before the app is replaced.
    await registerShopifyApp({ ...replacement, erasureCheck: await checkPendingErasure(SHOP) });
    const replaced = await credential();
    assert.deepEqual([replaced.encryptedAccessToken, replaced.erasurePendingAt, replaced.uninstallPendingAt], [null, null, null]);
    assert.equal(await orders(), 0);
    assert.ok(replaced.shopErasedAt);
  } finally {
    shopQueryStatus = 200;
  }
  // Without a pending erasure, replacing the app keeps the stored data.
  await registerShopifyApp(original);
  await cleanHistory();
  await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/93', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, currency: 'USD' } });
  await registerShopifyApp(replacement);
  assert.equal(await orders(), 1);
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
  // Restore the app the rest of the file uses.
  await registerShopifyApp({ clientId: 'client-a', shop: SHOP, sourceTimezone: 'UTC', appClientId: 'app-client-id', appClientSecret: APP_SECRET });
  await cleanHistory();
});

test('a reinstall settles an erasure waiting on the old token with Shopify before saving the new one', async t => {
  await cleanHistory();
  const at = new Date('2026-11-01T00:00:00Z');
  const orders = () => prisma.shopifyOrder.count({ where: { integrationId } });
  const credential = () => prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  const reinstall = () => completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' }));
  const pending = async (id: number) => {
    await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/' + id, createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, currency: 'USD' } });
    await prisma.shopifyCredential.update({ where: { integrationId }, data: { erasurePendingAt: new Date() } });
  };
  t.after(() => { shopQueryStatus = 200; });
  // Shopify still accepts the old token (a re-authorisation, not a reinstall after uninstall): the
  // erasure is stale and the data stays.
  await pending(95);
  shopQueryStatus = 200;
  await reinstall();
  assert.equal(await orders(), 1);
  assert.deepEqual([(await credential()).erasurePendingAt, (await credential()).shopErasedAt], [null, null]);
  // Shopify cannot be reached: the install is refused and the erasure stays pending, data untouched.
  await pending(96);
  const tokenBefore = (await credential()).encryptedAccessToken;
  shopQueryStatus = 503;
  await assert.rejects(reinstall(), /could not confirm/);
  assert.equal(await orders(), 2);
  assert.ok((await credential()).erasurePendingAt);
  assert.equal((await credential()).encryptedAccessToken, tokenBefore);
  // Shopify rejects the old token: the old installation is erased, then the new token saved.
  shopQueryStatus = 401;
  await reinstall();
  assert.equal(await orders(), 0);
  const after = await credential();
  assert.ok(after.encryptedAccessToken, 'the new installation is connected');
  assert.deepEqual([after.erasurePendingAt, after.shopErasedAt], [null, null]);
});

test('a Shopify sync that fetched before an erasure writes nothing back', async () => {
  const { importMetrics } = await import('./metric-import.js');
  const { shopifyOrderBatch } = await import('./shopify-metric-mapping.js');
  await cleanHistory();
  const fetchedWith = (await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken!;
  const batch = shopifyOrderBatch({ integrationId, sourceAccountId: SHOP, isMock: false }, [{
    id: 'gid://shopify/Order/97', createdAt: '2026-11-19T03:00:00Z', totalPrice: '10.00', currency: 'USD', lineItems: [],
  } as never]);
  const metrics = () => prisma.metric.count({ where: { integrationId } });
  const before = await metrics();
  // A write must name the token the sync started with.
  await assert.rejects(importMetrics(batch), /installation changed/);
  // The sync paused after fetching; the shop was erased (token cleared) before the write.
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { encryptedAccessToken: null } });
  await assert.rejects(importMetrics({ ...batch, shopifyToken: fetchedWith }), /installation changed/);
  assert.equal(await metrics(), before);
  // A reconnect gives a new token: the old sync still writes nothing.
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { encryptedAccessToken: encryptSecret('new-install') } });
  await assert.rejects(importMetrics({ ...batch, shopifyToken: fetchedWith }), /installation changed/);
  assert.equal(await metrics(), before);
  await cleanHistory();
});

test('a data request for a store not connected yet is not recreated by a retry after it connects', async () => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const shop = 'later-store.myshopify.com';
  const body = Buffer.from(JSON.stringify({ shop_domain: shop, customer: { id: 456 }, orders_requested: [], data_request: { id: 8901 } }));
  assert.equal(await applyShopifyWebhook(shop, 'customers/data_request', body), 0);
  assert.equal(await applyShopifyWebhook(shop, 'customers/data_request', body), 0);
  assert.equal(await prisma.shopifyWebhookDelivery.count({ where: { shop, kind: 'data_request', webhookId: '8901' } }), 1);
  const integration = await prisma.integration.create({ data: {
    clientId: 'client-a', platform: 'shopify', sourceAccountId: shop, sourceTimezone: 'UTC', currency: 'USD', shopifyCredential: { create: {} },
  } });
  assert.equal(await applyShopifyWebhook(shop, 'customers/data_request', body), 0);
  assert.equal(await prisma.shopifyDataRequest.count({ where: { integrationId: integration.id } }), 0);
  assert.equal(await prisma.notification.count({ where: { metricType: 'privacy', subjectKey: integration.id + ':8901' } }), 0);
  await prisma.integration.delete({ where: { id: integration.id } });
});

test('a retried customer redaction stores nothing again after a shop erasure and a reinstall', async () => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const body = Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 4567 }, orders_to_redact: [4568] }));
  await applyShopifyWebhook(SHOP, 'customers/redact', body, 'redact-1');
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }), 1);
  await confirmedErasure(SHOP, Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: SHOP })));
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }), 0);
  // A redaction acknowledged while the shop is erased leaves its receipt too.
  await applyShopifyWebhook(SHOP, 'customers/redact', body, 'redact-2');
  await cleanHistory();
  for (const id of ['redact-1', 'redact-2']) {
    assert.equal(await applyShopifyWebhook(SHOP, 'customers/redact', body, id), 0);
  }
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }), 0);
  assert.equal(await prisma.shopifyRedactedOrder.count({ where: { integrationId } }), 0);
  // The receipts hold no customer or order IDs.
  const receipts = await prisma.shopifyWebhookDelivery.findMany({ where: { shop: SHOP, topic: 'customers/redact' } });
  assert.doesNotMatch(JSON.stringify(receipts), /4567|4568/);
});

test('a redaction for a store not connected yet is not applied by a retry after it connects', async () => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const shop = 'later-redact.myshopify.com';
  const body = Buffer.from(JSON.stringify({ shop_domain: shop, customer: { id: 31 }, orders_to_redact: [32] }));
  await applyShopifyWebhook(shop, 'customers/redact', body, 'later-redact-1');
  const integration = await prisma.integration.create({ data: {
    clientId: 'client-a', platform: 'shopify', sourceAccountId: shop, sourceTimezone: 'UTC', currency: 'USD', shopifyCredential: { create: {} },
  } });
  assert.equal(await applyShopifyWebhook(shop, 'customers/redact', body, 'later-redact-1'), 0);
  assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId: integration.id } }), 0);
  assert.equal(await prisma.shopifyRedactedOrder.count({ where: { integrationId: integration.id } }), 0);
  await prisma.integration.delete({ where: { id: integration.id } });
});

test('a file downloaded before a redaction cannot be marked sent, even after a fresh download', async () => {
  const { applyShopifyWebhook, shopifyDataRequestExport, markShopifyDataRequestSent, ShopifyDataRequestNotExportedError } = await import('./shopify-oauth.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const at = new Date('2026-11-19T03:00:00Z');
  for (const id of [7801, 7802]) {
    await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/' + id, createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: 'gid://shopify/Customer/7800', currency: 'USD' } });
  }
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 7800 }, orders_requested: [], data_request: { id: 7803 } })));
  // Manager A downloads; downloading again unchanged gives the same revision.
  const first = JSON.parse(await shopifyDataRequestExport(integrationId, '7803'));
  assert.equal(first.orders.length, 2);
  // Downloading again unchanged gives the same content digest under a new download id.
  const again = JSON.parse(await shopifyDataRequestExport(integrationId, '7803')).exportRevision;
  assert.equal(again.split('.')[0], first.exportRevision.split('.')[0]);
  assert.notEqual(again, first.exportRevision);
  // One of the customer's orders is redacted (matched by customer, not named in the request).
  await applyShopifyWebhook(SHOP, 'customers/redact', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: null, orders_to_redact: [7801] })), randomUUID());
  await assert.rejects(markShopifyDataRequestSent(integrationId, '7803', first.exportRevision), ShopifyDataRequestNotExportedError);
  // Manager B downloads the updated file; A's old file is still refused.
  const second = JSON.parse(await shopifyDataRequestExport(integrationId, '7803'));
  assert.equal(second.orders.length, 1);
  assert.notEqual(second.exportRevision, first.exportRevision);
  await assert.rejects(markShopifyDataRequestSent(integrationId, '7803', first.exportRevision), ShopifyDataRequestNotExportedError);
  assert.equal((await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '7803' } })).sentAt, null);
  assert.equal(await markShopifyDataRequestSent(integrationId, '7803', second.exportRevision), true);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
});

test('delivery receipts are typed and never shortened, so distinct deliveries never share one', async () => {
  const { applyShopifyWebhook, shopifyDeliveryId } = await import('./shopify-oauth.js');
  assert.equal(shopifyDeliveryId(randomUUID()) !== null, true);
  for (const bad of [undefined, null, '', ' x', 'x'.repeat(129), 'a/b', 'a b', 'é']) assert.equal(shopifyDeliveryId(bad), null, String(bad));
  assert.equal(shopifyDeliveryId('x'.repeat(128)), 'x'.repeat(128));
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  const redact = (customer: number, id: string) => applyShopifyWebhook(SHOP, 'customers/redact',
    Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: customer }, orders_to_redact: [] })), id);
  const redacted = () => prisma.shopifyRedactedCustomer.count({ where: { integrationId } });
  // Two long ids sharing a 200-character prefix: both over the limit, both refused (not collapsed).
  const prefix = 'a'.repeat(200);
  await redact(6001, prefix + '1');
  await redact(6002, prefix + '2');
  assert.equal(await redacted(), 0);
  // A raw delivery id that spells a data request's receipt key is its own receipt.
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({
    shop_domain: SHOP, customer: { id: 6003 }, orders_requested: [], data_request: { id: 6004 },
  })));
  await redact(6005, 'data_request:6004');
  assert.equal(await redacted(), 1);
  // Its retry is recognised, and the receipts read back.
  await redact(6006, 'data_request:6004');
  assert.equal(await redacted(), 1);
  const receipts = await prisma.shopifyWebhookDelivery.findMany({ where: { shop: SHOP, OR: [{ webhookId: '6004' }, { webhookId: 'data_request:6004' }] }, orderBy: { kind: 'asc' } });
  assert.deepEqual(receipts.map(row => [row.kind, row.webhookId]), [['data_request', '6004'], ['delivery', 'data_request:6004']]);
  assert.ok(receipts.every(row => row.createdAt instanceof Date && !Number.isNaN(row.createdAt.getTime())));
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
});

test('a requested order held only as metrics is shown to the manager, not put in the file', async () => {
  const { applyShopifyWebhook, shopifyDataRequestExport, shopifyDataRequestReview, markShopifyDataRequestSent, ShopifyDataRequestNotExportedError } = await import('./shopify-oauth.js');
  const { importMetrics } = await import('./metric-import.js');
  const { shopifyOrderBatch } = await import('./shopify-metric-mapping.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  // The metrics sync stored order 7901's totals; its order history sync did not run.
  const token = (await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken;
  await importMetrics({ ...shopifyOrderBatch({ integrationId, sourceAccountId: SHOP, isMock: false }, [{
    id: 'gid://shopify/Order/7901', createdAt: '2026-11-19T03:00:00Z', totalPrice: '41.17', totalDiscounts: '0', currency: 'USD',
  } as never]), shopifyToken: token });
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({
    shop_domain: SHOP, customer: { id: 7900 }, orders_requested: [7901, 7902], data_request: { id: 7903 },
  })));
  const file = await shopifyDataRequestExport(integrationId, '7903');
  const exported = JSON.parse(file);
  assert.deepEqual(exported.orders, []);
  // Neither the unverified order's id nor its total is in the file.
  assert.doesNotMatch(file, /7901|41\.17|NeedingReview/);
  // 7902 has nothing stored, so it is not listed; 7901 is listed for the manager.
  assert.deepEqual(await shopifyDataRequestReview(integrationId, '7903'), ['gid://shopify/Order/7901']);
  // The order history sync then stores 7901 under this customer: the earlier file no longer matches
  // what would be exported, so it cannot be marked sent.
  const at = new Date('2026-11-19T03:00:00Z');
  await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/7901', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: 'gid://shopify/Customer/7900', currency: 'USD' } });
  await assert.rejects(markShopifyDataRequestSent(integrationId, '7903', exported.exportRevision), ShopifyDataRequestNotExportedError);
  // Refused again on a retry: nothing was marked sent.
  await assert.rejects(markShopifyDataRequestSent(integrationId, '7903', exported.exportRevision), ShopifyDataRequestNotExportedError);
  assert.equal((await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '7903' } })).sentAt, null);
  assert.deepEqual(await shopifyDataRequestReview(integrationId, '7903'), []);
  const fresh = JSON.parse(await shopifyDataRequestExport(integrationId, '7903'));
  assert.deepEqual(fresh.orders.map((order: { shopifyId: string }) => order.shopifyId), ['gid://shopify/Order/7901']);
  assert.equal(await markShopifyDataRequestSent(integrationId, '7903', fresh.exportRevision), true);
  // Once redacted, it is not listed either.
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
  await applyShopifyWebhook(SHOP, 'customers/redact', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: null, orders_to_redact: [7901] })), randomUUID());
  assert.deepEqual(await shopifyDataRequestReview(integrationId, '7903'), []);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.metric.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
});

test('a requested order stored without a customer is for the manager to check, not in the file', async () => {
  const { applyShopifyWebhook, shopifyDataRequestExport, shopifyDataRequestReview } = await import('./shopify-oauth.js');
  const { importMetrics } = await import('./metric-import.js');
  const { shopifyOrderBatch } = await import('./shopify-metric-mapping.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const at = new Date('2026-11-19T03:00:00Z');
  await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/8101', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: null, currency: 'USD' } });
  const token = (await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken;
  await importMetrics({ ...shopifyOrderBatch({ integrationId, sourceAccountId: SHOP, isMock: false }, [{
    id: 'gid://shopify/Order/8101', createdAt: '2026-11-19T03:00:00Z', totalPrice: '63.21', totalDiscounts: '0', currency: 'USD',
  } as never]), shopifyToken: token });
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({
    shop_domain: SHOP, customer: { id: 8100 }, orders_requested: [8101], data_request: { id: 8102 },
  })));
  const file = await shopifyDataRequestExport(integrationId, '8102');
  assert.deepEqual(JSON.parse(file).orders, []);
  assert.doesNotMatch(file, /8101|63\.21/);
  assert.deepEqual(await shopifyDataRequestReview(integrationId, '8102'), ['gid://shopify/Order/8101']);
  // The alert does not count it as the customer's.
  const alert = await prisma.notification.findFirstOrThrow({ where: { clientId: 'client-a', metricType: 'privacy', subjectKey: integrationId + ':8102' } });
  assert.doesNotMatch(alert.message, /stores 1 of this customer/);
  // Redacting that order, which the file already left out, keeps the download valid.
  const { markShopifyDataRequestSent } = await import('./shopify-oauth.js');
  await applyShopifyWebhook(SHOP, 'customers/redact', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: null, orders_to_redact: [8101] })), randomUUID());
  assert.equal(await markShopifyDataRequestSent(integrationId, '8102', JSON.parse(file).exportRevision), true);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.metric.deleteMany({ where: { integrationId } });
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
});

test('a redaction of another customer leaves an unchanged file valid', async () => {
  const { applyShopifyWebhook, shopifyDataRequestExport, markShopifyDataRequestSent } = await import('./shopify-oauth.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const at = new Date('2026-11-19T03:00:00Z');
  for (const [order, customer] of [[8201, 8200], [8211, 8210]]) {
    await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/' + order, createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: 'gid://shopify/Customer/' + customer, currency: 'USD' } });
  }
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 8200 }, orders_requested: [], data_request: { id: 8202 } })));
  const exported = JSON.parse(await shopifyDataRequestExport(integrationId, '8202'));
  // Customer B's order is redacted: A's file is unaffected and can still be marked sent.
  await applyShopifyWebhook(SHOP, 'customers/redact', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 8210 }, orders_to_redact: [8211] })), randomUUID());
  assert.ok((await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '8202' } })).exportRevision);
  assert.equal(await markShopifyDataRequestSent(integrationId, '8202', exported.exportRevision), true);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
});

test('the same stored records give the same file whatever order they were written in', async () => {
  const { applyShopifyWebhook, shopifyDataRequestExport, markShopifyDataRequestSent } = await import('./shopify-oauth.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const at = new Date('2026-11-19T03:00:00Z');
  const write = async (ids: number[], reversed: boolean) => {
    await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
    const turn = <T>(rows: T[]) => reversed ? [...rows].reverse() : rows;
    // Tied timestamps: only the order id tells them apart. Lines and refunds are written in turn too.
    for (const id of ids) {
      const order = await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/' + id, createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: 'gid://shopify/Customer/8300', currency: 'USD' } });
      const lines = new Map<number, string>();
      for (const n of turn([1, 2])) {
        lines.set(n, (await prisma.shopifyOrderLine.create({ data: {
          orderId: order.id, shopifyId: 'gid://shopify/LineItem/' + id + n, quantity: n, discountedSubtotal: n + '.00', isGiftCard: false, unitCost: null, costSource: 'none',
        } })).id);
      }
      for (const n of turn([1, 2])) {
        await prisma.shopifyRefund.create({ data: {
          orderId: order.id, shopifyId: 'gid://shopify/Refund/' + id + n, processedAt: at, standaloneAmount: '0', shippingAmount: '0', taxAmount: '0',
          lines: { create: turn([1, 2]).map(k => ({ sourceKey: 'line:' + k, shopifyId: null, orderLineId: lines.get(k)!, quantity: 1, subtotal: k + '.00' })) },
        } });
      }
    }
  };
  await write([8303, 8301, 8302], false);
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 8300 }, orders_requested: [], data_request: { id: 8304 } })));
  const first = JSON.parse(await shopifyDataRequestExport(integrationId, '8304'));
  assert.deepEqual(first.orders.map((order: { shopifyId: string }) => order.shopifyId), ['gid://shopify/Order/8301', 'gid://shopify/Order/8302', 'gid://shopify/Order/8303']);
  assert.deepEqual(first.orders[0].lines.map((line: { shopifyId: string }) => line.shopifyId), ['gid://shopify/LineItem/83011', 'gid://shopify/LineItem/83012']);
  assert.deepEqual(first.orders[0].refunds.map((refund: { shopifyId: string }) => refund.shopifyId), ['gid://shopify/Refund/83011', 'gid://shopify/Refund/83012']);
  assert.deepEqual(first.orders[0].refunds[0].lines.map((line: { sourceKey: string }) => line.sourceKey), ['line:1', 'line:2']);
  // Written again in the opposite order: the file downloaded earlier still matches and can be marked sent.
  await write([8302, 8303, 8301], true);
  assert.equal(await markShopifyDataRequestSent(integrationId, '8304', first.exportRevision), true);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
});

test('a shop erasure removes the client\'s Business Health snapshot', async () => {
  const { BUSINESS_HEALTH_FORMULA_VERSION } = await import('./client-business-health.js');
  await cleanHistory();
  await prisma.businessHealthSnapshot.deleteMany({ where: { clientId: 'client-a' } });
  await prisma.businessHealthSnapshot.create({ data: {
    clientId: 'client-a', reportingTimezone: 'UTC', computedAt: new Date(), formulaVersion: BUSINESS_HEALTH_FORMULA_VERSION,
    runwayAvailable: true, comparisonAvailable: false, lowRunwayCount: 0, belowBreakEven: false, isEstimate: false,
    read: { runwayAvailable: true, stockRunway: [{ variantId: 'gid://shopify/ProductVariant/1', velocity30: 1, units30: 30, leadTimeDays: 0, quantity: 5 }] },
  } });
  // Alerts derived from the store's stock and sales go with it; the client's data revision advances.
  const { BUSINESS_HEALTH_METRIC_TYPE } = await import('./business-health-alerts.js');
  const { STOCK_METRIC_TYPE } = await import('./stock-alerts.js');
  const client = await prisma.client.findUniqueOrThrow({ where: { id: 'client-a' }, select: { organizationId: true, dataRevision: true } });
  for (const [metricType, metricKey] of [[BUSINESS_HEALTH_METRIC_TYPE, 'stock_runway'], [BUSINESS_HEALTH_METRIC_TYPE, 'break_even_roas'], [STOCK_METRIC_TYPE, 'stock_units']]) {
    await prisma.notification.create({ data: {
      organizationId: client.organizationId, clientId: 'client-a', severity: 'WARNING', metricType, metricKey, title: 'Stock runs out: Tee', message: '2 days left', sourceAt: new Date(), dedupeKey: 'erase-' + metricType + metricKey,
    } as never });
  }
  await confirmedErasure(SHOP, Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: SHOP })));
  assert.equal(await prisma.businessHealthSnapshot.count({ where: { clientId: 'client-a' } }), 0);
  assert.equal(await prisma.notification.count({ where: { clientId: 'client-a', metricType: { in: [BUSINESS_HEALTH_METRIC_TYPE, STOCK_METRIC_TYPE] } } }), 0);
  assert.ok((await prisma.client.findUniqueOrThrow({ where: { id: 'client-a' } })).dataRevision > client.dataRevision);
  await cleanHistory();
});

test('deleting an integration removes the client Business Health snapshot', async () => {
  const { BUSINESS_HEALTH_FORMULA_VERSION } = await import('./client-business-health.js');
  const { deleteIntegrations } = await import('./integration-removal.js');
  const integration = await prisma.integration.create({ data: {
    clientId: 'client-a', platform: 'klaviyo', sourceAccountId: 'KLV_REMOVED', sourceTimezone: 'UTC', currency: 'USD',
  } });
  await prisma.businessHealthSnapshot.deleteMany({ where: { clientId: 'client-a' } });
  await prisma.businessHealthSnapshot.create({ data: {
    clientId: 'client-a', reportingTimezone: 'UTC', computedAt: new Date(), formulaVersion: BUSINESS_HEALTH_FORMULA_VERSION,
    runwayAvailable: false, comparisonAvailable: false, lowRunwayCount: 0, belowBreakEven: false, isEstimate: false, read: {},
  } });
  const before = (await prisma.client.findUniqueOrThrow({ where: { id: 'client-a' } })).dataRevision;
  // Removing a non-Shopify source keeps stock alerts and their history.
  const { STOCK_METRIC_TYPE } = await import('./stock-alerts.js');
  const { organizationId } = await prisma.client.findUniqueOrThrow({ where: { id: 'client-a' }, select: { organizationId: true } });
  const stock = await prisma.notification.create({ data: {
    organizationId, clientId: 'client-a', severity: 'WARNING', metricType: STOCK_METRIC_TYPE, metricKey: 'stock_units', title: 'Low stock: Tee', message: '1 left', sourceAt: new Date(), dedupeKey: 'keep-stock',
  } });
  const removed = await prisma.$transaction(db => deleteIntegrations(db, { id: integration.id }));
  assert.deepEqual([removed.count, removed.clientIds], [1, ['client-a']]);
  assert.equal(await prisma.businessHealthSnapshot.count({ where: { clientId: 'client-a' } }), 0);
  assert.equal((await prisma.client.findUniqueOrThrow({ where: { id: 'client-a' } })).dataRevision, before + 1);
  assert.ok(await prisma.notification.findUnique({ where: { id: stock.id } }));
  await prisma.notification.delete({ where: { id: stock.id } });
});

test('a shop erasure acknowledged for a removed store is not applied by a retry after it reconnects', async () => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const shop = 'removed-store.myshopify.com';
  const body = Buffer.from(JSON.stringify({ shop_id: 5, shop_domain: shop }));
  assert.equal(await applyShopifyWebhook(shop, 'shop/redact', body, 'removed-redact-1'), 0);
  assert.ok(await prisma.shopifyWebhookDelivery.findUnique({ where: { shop_kind_webhookId: { shop, kind: 'delivery', webhookId: 'removed-redact-1' } } }));
  // Reconnected without a token: a retry would otherwise erase at once.
  const integration = await prisma.integration.create({ data: {
    clientId: 'client-a', platform: 'shopify', sourceAccountId: shop, sourceTimezone: 'UTC', currency: 'USD', shopifyCredential: { create: {} },
  } });
  const at = new Date('2026-11-19T03:00:00Z');
  await prisma.shopifyOrder.create({ data: { integrationId: integration.id, shopifyId: 'gid://shopify/Order/9901', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, currency: 'USD' } });
  assert.equal(await applyShopifyWebhook(shop, 'shop/redact', body, 'removed-redact-1'), 0);
  assert.equal(await prisma.shopifyOrder.count({ where: { integrationId: integration.id } }), 1);
  assert.equal((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } })).shopErasedAt, null);
  await prisma.integration.delete({ where: { id: integration.id } });
});

test('a download whose access check fails inside the read releases and records nothing', async () => {
  const { applyShopifyWebhook, shopifyDataRequestDownload, markShopifyDataRequestSent } = await import('./shopify-oauth.js');
  await cleanHistory();
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 8500 }, orders_requested: [], data_request: { id: 8501 } })));
  // Stands in for a manager removed between the first check and the read.
  const lostAccess = async () => { throw new Error('Client or resource unavailable'); };
  await assert.rejects(shopifyDataRequestDownload(integrationId, '8501', lostAccess), /unavailable/);
  assert.equal((await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '8501' } })).exportedAt, null);
  const download = (await shopifyDataRequestDownload(integrationId, '8501'))!;
  await assert.rejects(markShopifyDataRequestSent(integrationId, '8501', download.exportRevision, lostAccess), /unavailable/);
  assert.equal((await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '8501' } })).sentAt, null);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
});

test('an order joining the manager review list after a download keeps that download from closing the request', async () => {
  const { applyShopifyWebhook, shopifyDataRequestDownload, markShopifyDataRequestSent, ShopifyDataRequestNotExportedError } = await import('./shopify-oauth.js');
  const { importMetrics } = await import('./metric-import.js');
  const { shopifyOrderBatch } = await import('./shopify-metric-mapping.js');
  await cleanHistory();
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({
    shop_domain: SHOP, customer: { id: 9700 }, orders_requested: [9701], data_request: { id: 9702 },
  })));
  const first = (await shopifyDataRequestDownload(integrationId, '9702'))!;
  assert.deepEqual(first.ordersToReview, []);
  // Only the order's totals sync: the file is unchanged, but the manager now has an order to check.
  const token = (await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken;
  await importMetrics({ ...shopifyOrderBatch({ integrationId, sourceAccountId: SHOP, isMock: false }, [{
    id: 'gid://shopify/Order/9701', createdAt: '2026-11-19T03:00:00Z', totalPrice: '12.00', totalDiscounts: '0', currency: 'USD',
  } as never]), shopifyToken: token });
  await assert.rejects(markShopifyDataRequestSent(integrationId, '9702', first.exportRevision), ShopifyDataRequestNotExportedError);
  const second = (await shopifyDataRequestDownload(integrationId, '9702'))!;
  assert.equal(second.file.replace(/"exportRevision": "[0-9a-f.]+"/, ''), first.file.replace(/"exportRevision": "[0-9a-f.]+"/, ''));
  // Manager B's download replaced the review list: manager A's earlier download still cannot close it.
  await assert.rejects(markShopifyDataRequestSent(integrationId, '9702', first.exportRevision), ShopifyDataRequestNotExportedError);
  assert.deepEqual(second.ordersToReview, ['gid://shopify/Order/9701']);
  assert.equal(await markShopifyDataRequestSent(integrationId, '9702', second.exportRevision), true);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.metric.deleteMany({ where: { integrationId } });
});

test('a refund amount stored before its refund details is in the export, by its order', async () => {
  const { applyShopifyWebhook, shopifyDataRequestExport } = await import('./shopify-oauth.js');
  const { importMetrics } = await import('./metric-import.js');
  const { shopifyRefundBatches } = await import('./shopify-daily.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const at = new Date('2026-11-19T03:00:00Z');
  await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/9801', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: 'gid://shopify/Customer/9800', currency: 'USD' } });
  // The metrics sync stored refund 9803 of order 9801; no refund row exists yet.
  const token = (await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken;
  for (const batch of shopifyRefundBatches({ integrationId, sourceAccountId: SHOP, isMock: false }, [{
    id: 'gid://shopify/Refund/9803', createdAt: '2026-11-19T05:00:00Z', orderId: 'gid://shopify/Order/9801',
    totalRefundedSet: { shopMoney: { amount: '4.50', currencyCode: 'USD' } },
  }])) await importMetrics({ ...batch, shopifyToken: token });
  // Another order's refund is not listed.
  for (const batch of shopifyRefundBatches({ integrationId, sourceAccountId: SHOP, isMock: false }, [{
    id: 'gid://shopify/Refund/9804', createdAt: '2026-11-19T05:00:00Z', orderId: 'gid://shopify/Order/9899',
    totalRefundedSet: { shopMoney: { amount: '7.00', currencyCode: 'USD' } },
  }])) await importMetrics({ ...batch, shopifyToken: token });
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 9800 }, orders_requested: [], data_request: { id: 9802 } })));
  const exported = JSON.parse(await shopifyDataRequestExport(integrationId, '9802'));
  assert.deepEqual(exported.orders[0].refundAmountsWithoutDetails, [{ refundId: 'gid://shopify/Refund/9803', amount: { value: '4.5', currency: 'USD' } }]);
  assert.doesNotMatch(JSON.stringify(exported), /9804|"7"/);
  // A request naming order 9899, held only as its refund (no order row, no order totals), is flagged
  // for the manager, and the refund stays out of the file.
  const { shopifyDataRequestDownload } = await import('./shopify-oauth.js');
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 9800 }, orders_requested: [9899], data_request: { id: 9805 } })));
  const flagged = (await shopifyDataRequestDownload(integrationId, '9805'))!;
  assert.deepEqual(flagged.ordersToReview, ['gid://shopify/Order/9899']);
  assert.doesNotMatch(flagged.file, /9899|9804/);
  // A refund name for anything but a Shopify refund is refused at import.
  await assert.rejects(importMetrics({ integrationId, platform: 'shopify', sourceAccountId: SHOP, isMock: false, shopifyToken: token, observations: [{
    metricKey: 'refund_amount', granularity: 'event', attributionKey: 'none', periodStart: '2026-11-19T05:00:00Z', sourceKey: 'refund:9805', value: '1', currency: 'USD', parentKey: 'customer:1',
  }] }), /names its order/);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.metric.deleteMany({ where: { integrationId } });
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
});

test('a data export includes the stored order totals', async () => {
  const { applyShopifyWebhook, shopifyDataRequestExport } = await import('./shopify-oauth.js');
  const { importMetrics } = await import('./metric-import.js');
  const { shopifyOrderBatch } = await import('./shopify-metric-mapping.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  const at = new Date('2026-11-19T03:00:00Z');
  await prisma.shopifyOrder.create({ data: {
    integrationId, shopifyId: 'gid://shopify/Order/7701', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false,
    customerId: 'gid://shopify/Customer/7700', currency: 'USD',
  } });
  // The order total includes tax and shipping; only the order metrics carry it.
  const token = (await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken;
  await importMetrics({ ...shopifyOrderBatch({ integrationId, sourceAccountId: SHOP, isMock: false }, [{
    id: 'gid://shopify/Order/7701', createdAt: '2026-11-19T03:00:00Z', totalPrice: '27.35', totalDiscounts: '2.5', currency: 'USD',
  } as never]), shopifyToken: token });
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({
    shop_domain: SHOP, customer: { id: 7700 }, orders_requested: [], data_request: { id: 7702 },
  })));
  const exported = JSON.parse(await shopifyDataRequestExport(integrationId, '7702'));
  const totals = Object.fromEntries(exported.orders[0].totals.map((row: { metricKey: string; value: string }) => [row.metricKey, row.value]));
  assert.equal(totals.order_revenue, '27.35');
  assert.equal(totals.discount_amount, '2.5');
  assert.deepEqual(exported.orders[0].refunds, []);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.metric.deleteMany({ where: { integrationId } });
});

test('a retried data request stays answered after an erasure and a reinstall', async () => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  await cleanHistory();
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  const body = Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 456 }, orders_requested: [], data_request: { id: 8801 } }));
  await applyShopifyWebhook(SHOP, 'customers/data_request', body);
  assert.equal(await prisma.shopifyDataRequest.count({ where: { integrationId, requestId: '8801' } }), 1);
  await confirmedErasure(SHOP, Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: SHOP })));
  await cleanHistory();
  // Shopify retries the request it already delivered: no identifiers or alert come back.
  assert.equal(await applyShopifyWebhook(SHOP, 'customers/data_request', body), 0);
  assert.equal(await prisma.shopifyDataRequest.count({ where: { integrationId } }), 0);
  assert.equal(await prisma.notification.count({ where: { clientId: 'client-a', metricType: 'privacy' } }), 0);
  // The receipt holds only the store and request id.
  const receipt = await prisma.shopifyWebhookDelivery.findUniqueOrThrow({ where: { shop_kind_webhookId: { shop: SHOP, kind: 'data_request', webhookId: '8801' } } });
  assert.doesNotMatch(JSON.stringify(receipt), /456/);
});

test('removing a Shopify store removes its data request alerts', async () => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { deleteIntegrations } = await import('./integration-removal.js');
  const shop = 'alerting-store.myshopify.com';
  const integration = await prisma.integration.create({ data: {
    clientId: 'client-a', platform: 'shopify', sourceAccountId: shop, sourceTimezone: 'UTC', currency: 'USD',
    shopifyCredential: { create: {} },
  } });
  await applyShopifyWebhook(shop, 'customers/data_request', Buffer.from(JSON.stringify({
    shop_domain: shop, customer: { id: 5 }, orders_requested: [], data_request: { id: 71 },
  })));
  const alert = { clientId: 'client-a', metricType: 'privacy', subjectKey: integration.id + ':71' };
  assert.equal(await prisma.notification.count({ where: alert }), 1);
  await prisma.$transaction(db => deleteIntegrations(db, { id: integration.id }));
  assert.equal(await prisma.notification.count({ where: alert }), 0);
  assert.equal(await prisma.shopifyDataRequest.count({ where: { integrationId: integration.id } }), 0);
});

test('one store whose uninstall check fails does not hold up the others', async t => {
  const { reconcileUninstalls } = await import('./shopify-oauth.js');
  await cleanHistory();
  const broken = await prisma.integration.create({ data: {
    clientId: 'client-a', platform: 'shopify', sourceAccountId: 'broken-store.myshopify.com', sourceTimezone: 'UTC', currency: 'USD',
    // Not a token this key can decrypt.
    shopifyCredential: { create: { encryptedAccessToken: 'not-a-sealed-secret', uninstallPendingAt: new Date('2026-11-20T00:00:00Z') } },
  } });
  t.after(() => prisma.integration.delete({ where: { id: broken.id } }));
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { uninstallPendingAt: new Date('2026-11-20T00:00:01Z') } });
  shopQueryStatus = 401;
  t.after(() => { shopQueryStatus = 200; });
  await reconcileUninstalls();
  // The working store is settled; the broken one stays pending for the next attempt.
  assert.equal((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken, null);
  assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: broken.id } })).uninstallPendingAt);
});

test('a repeated shop/redact delivery never erases a reinstalled store', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  const body = Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: SHOP }));
  await confirmedErasure(SHOP, body, 'delivery-1');
  // Reinstall and sync new data.
  await cleanHistory();
  mockHistory(t, () => ({ orders: connection([historyOrder(51, '2026-11-19T03:00:00Z', connection([]))]) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));
  // Shopify retries the earlier delivery: the new installation keeps its data and token.
  await applyShopifyWebhook(SHOP, 'shop/redact', body, 'delivery-1');
  assert.equal((await storedHistory()).length, 1);
  assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).encryptedAccessToken);
  // A new erasure delivery still applies once Shopify confirms the token revoked.
  await confirmedErasure(SHOP, body, 'delivery-2');
  assert.equal((await storedHistory()).length, 0);
});

test('a Shopify data request without a customer id is recorded for verification and releases no orders', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  mockHistory(t, () => ({ orders: connection([historyOrder(31, '2026-11-19T03:00:00Z', connection([]))]) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));

  // Shopify documents requests whose customer record has only an email.
  const body = { shop_domain: SHOP, customer: { email: 'someone@example.test' }, orders_requested: [31], data_request: { id: 7001 } };
  assert.equal(await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify(body))), 0);
  const recorded = await prisma.shopifyDataRequest.findFirstOrThrow({ where: { integrationId, requestId: '7001' } });
  assert.deepEqual([recorded.customerId, recorded.customerUnidentified, JSON.parse(recorded.requestedOrderIds)], [null, true, []]);
  const alert = await prisma.notification.findFirstOrThrow({ where: { clientId: 'client-a', metricType: 'privacy' } });
  assert.match(alert.message, /without a customer ID/);
  assert.match(alert.message, /Verify the request with the store owner/);
  assert.doesNotMatch(alert.message, /someone@|31/);

  const exportQuery = 'query($c: ID!, $r: ID!) { shopifyDataRequestDownload(clientId: $c, requestKey: $r) { file } }';
  const exported = JSON.parse((await request(exportQuery, 'admin', { c: 'client-a', r: integrationId + ':7001' })).data!.shopifyDataRequestDownload.file as string);
  assert.deepEqual(exported.orders, []);
  assert.match(exported.verify, /confirm the request with the store owner/);
  assert.doesNotMatch(JSON.stringify(exported), /Order\/31|someone@/);
});

test('privacy deliveries after a shop erasure write nothing until a verified reinstall', async t => {
  const { applyShopifyWebhook } = await import('./shopify-oauth.js');
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  await prisma.shopifyRedactedCustomer.deleteMany({ where: { integrationId } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  mockHistory(t, () => ({ orders: connection([historyOrder(41, '2026-11-19T03:00:00Z', connection([]))]) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));
  const send = (topic: string, payload: object) => applyShopifyWebhook(SHOP, topic, Buffer.from(JSON.stringify(payload)), randomUUID());
  const dataRequest = { shop_domain: SHOP, customer: { id: 456 }, orders_requested: [41], data_request: { id: 8001 } };
  const counts = async () => [
    await prisma.shopifyDataRequest.count({ where: { integrationId } }),
    await prisma.notification.count({ where: { clientId: 'client-a', metricType: 'privacy' } }),
    await prisma.shopifyRedactedCustomer.count({ where: { integrationId } }),
    await prisma.shopifyRedactedOrder.count({ where: { integrationId } }),
  ];

  assert.equal(await send('customers/data_request', dataRequest), 1);
  await confirmedErasure(SHOP, Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: SHOP })));
  assert.deepEqual(await counts(), [0, 0, 0, 0]);
  assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).shopErasedAt);

  // A retry of the same request, a new one, and a late customer redaction all write nothing.
  assert.equal(await send('customers/data_request', dataRequest), 0);
  assert.equal(await send('customers/data_request', { ...dataRequest, data_request: { id: 8002 } }), 0);
  // The request acknowledged while erased still leaves its id-only receipt.
  assert.ok(await prisma.shopifyWebhookDelivery.findUnique({ where: { shop_kind_webhookId: { shop: SHOP, kind: 'data_request', webhookId: '8002' } } }));
  assert.equal(await send('customers/redact', { shop_domain: SHOP, customer: { id: 456 }, orders_to_redact: [41] }), 0);
  assert.deepEqual(await counts(), [0, 0, 0, 0]);

  // A verified reinstall starts a new lifecycle. A retry of the request acknowledged while erased stays a no-op.
  await cleanHistory();
  assert.equal((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).shopErasedAt, null);
  assert.equal(await send('customers/data_request', { ...dataRequest, data_request: { id: 8002 } }), 0);
  assert.equal(await prisma.shopifyDataRequest.count({ where: { integrationId } }), 0);
  assert.equal(await send('customers/data_request', { ...dataRequest, data_request: { id: 8003 } }), 0);
  assert.deepEqual((await counts()).slice(0, 2), [1, 1]);
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
});

test('an order sync records the Shopify shop id for a store connected before it was recorded at install', async t => {
  const { syncShopifyOrderHistory } = await import('./shopify-order-sync.js');
  await cleanHistory();
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { shopifyShopId: null } });
  mockHistory(t, () => ({ orders: connection([]) }), 'gid://shopify/Shop/4242');
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));
  assert.equal((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).shopifyShopId, '4242');
  // A recorded id is never replaced by a later sync.
  mockHistory(t, () => ({ orders: connection([]) }), 'gid://shopify/Shop/9999');
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-21T02:00:00Z'));
  assert.equal((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } })).shopifyShopId, '4242');
});

test('refund amounts stored before refunds named their order are linked afterwards', async t => {
  const { backfillShopifyRefundLinks } = await import('./shopify-refund-links.js');
  await cleanHistory();
  await prisma.metric.deleteMany({ where: { integrationId } });
  const at = new Date('2026-11-01T03:00:00Z');
  const order = await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/9901', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: 'gid://shopify/Customer/9900', currency: 'USD' } });
  // Refund 9911's details were stored by the order history sync.
  await prisma.shopifyRefund.create({ data: { orderId: order.id, shopifyId: 'gid://shopify/Refund/9911', processedAt: at, standaloneAmount: '0', shippingAmount: '0', taxAmount: '0' } });
  const refund = (sourceKey: string, parentKey: string | null = null) => ({
    integrationId, metricKey: 'refund_amount', granularity: 'event', periodStart: at, sourceKey, attributionKey: 'none',
    valueScaled: 1_000_000n, scale: 6, unit: 'money', currency: 'USD', isMock: false, parentKey,
  });
  // 9911: linked from stored details; 9912: only Shopify knows its order; 9913: Shopify no longer has it;
  // 9914: already linked, and stays as it is; 9915: Shopify refuses its order (older than it exposes);
  // 9916: its order was redacted by name, and 9918's as a redacted customer's order, so neither is linked.
  await prisma.metric.createMany({ data: [refund('refund:9911'), refund('refund:9912'), refund('refund:9913'), refund('refund:9914', 'order:9903'), refund('refund:9915'), refund('refund:9916'), refund('refund:9918')] });
  await prisma.shopifyRedactedOrder.create({ data: { integrationId, orderId: 'gid://shopify/Order/9906' } });
  await prisma.shopifyOrder.create({ data: { integrationId, shopifyId: 'gid://shopify/Order/9908', createdAt: at, processedAt: at, shopifyUpdatedAt: at, test: false, customerId: null, customerRedacted: true, currency: 'USD' } });
  const orders: Record<string, string> = { 'gid://shopify/Refund/9912': 'gid://shopify/Order/9902', 'gid://shopify/Refund/9915': 'gid://shopify/Order/9905', 'gid://shopify/Refund/9916': 'gid://shopify/Order/9906', 'gid://shopify/Refund/9918': 'gid://shopify/Order/9908' };
  const asked: string[][] = [];
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const { variables } = JSON.parse(String(init?.body)) as { variables: { ids: string[] } };
    asked.push([...variables.ids].sort());
    const nodes = variables.ids.map(id => orders[id] && id !== 'gid://shopify/Refund/9915' ? { id, order: { id: orders[id] } } : null);
    // Shopify answers the rest but reports an error for the refund whose order it will not expose.
    return Response.json(variables.ids.includes('gid://shopify/Refund/9915')
      ? { data: { nodes }, errors: [{ message: 'Access denied for order field.', path: ['nodes', variables.ids.indexOf('gid://shopify/Refund/9915'), 'order'] }] }
      : { data: { nodes } });
  });
  // Before the backfill, a request naming order 9902 (held only as a refund amount) is not flagged for review.
  const { applyShopifyWebhook, shopifyDataRequestReview } = await import('./shopify-oauth.js');
  await applyShopifyWebhook(SHOP, 'customers/data_request', Buffer.from(JSON.stringify({ shop_domain: SHOP, customer: { id: 9900 }, orders_requested: [9902], data_request: { id: 9907 } })));
  assert.deepEqual(await shopifyDataRequestReview(integrationId, '9907'), []);

  assert.deepEqual(await backfillShopifyRefundLinks(integrationId), { linkedFromHistory: 1, linkedFromShopify: 1, unresolved: 4 });
  // Only the refunds without stored details were looked up, in one request; Shopify's error about 9915 only leaves 9915 unlinked.
  const lookedUp = ['gid://shopify/Refund/9912', 'gid://shopify/Refund/9913', 'gid://shopify/Refund/9915', 'gid://shopify/Refund/9916', 'gid://shopify/Refund/9918'];
  assert.deepEqual(asked, [lookedUp]);
  const links = Object.fromEntries((await prisma.metric.findMany({ where: { integrationId, metricKey: 'refund_amount' }, select: { sourceKey: true, parentKey: true } }))
    .map(row => [row.sourceKey, row.parentKey]));
  assert.deepEqual(links, { 'refund:9911': 'order:9901', 'refund:9912': 'order:9902', 'refund:9913': null, 'refund:9914': 'order:9903', 'refund:9915': null, 'refund:9916': null, 'refund:9918': null });
  // Now the manager is asked to review order 9902 before answering the request.
  assert.deepEqual(await shopifyDataRequestReview(integrationId, '9907'), ['gid://shopify/Order/9902']);
  // Running again links nothing new.
  assert.deepEqual(await backfillShopifyRefundLinks(integrationId), { linkedFromHistory: 0, linkedFromShopify: 0, unresolved: 4 });
  await prisma.shopifyDataRequest.deleteMany({ where: { integrationId } });
  await prisma.notification.deleteMany({ where: { clientId: 'client-a', metricType: 'privacy' } });
  await prisma.shopifyRedactedOrder.deleteMany({ where: { integrationId } });

  // A store disabled before the lookup is not asked about.
  await prisma.integration.update({ where: { id: integrationId }, data: { enabled: false } });
  asked.length = 0;
  await assert.rejects(backfillShopifyRefundLinks(integrationId));
  assert.deepEqual(asked, []);
  await prisma.integration.update({ where: { id: integrationId }, data: { enabled: true } });

  // An error about the query itself, not one refund, is the store's, and the backfill stops.
  t.mock.method(globalThis, 'fetch', async () => Response.json({ errors: [{ message: 'Access denied for nodes field.', path: ['nodes'] }] }));
  await assert.rejects(backfillShopifyRefundLinks(integrationId), /Access denied/);

  // A reconnect while Shopify is being asked: the answer may belong to another installation and is not written.
  await prisma.metric.update({ where: { metricIdentity: { integrationId, metricKey: 'refund_amount', granularity: 'event', sourceKey: 'refund:9912', attributionKey: 'none', currency: 'USD', isMock: false } }, data: { parentKey: null } });
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    await prisma.shopifyCredential.update({ where: { integrationId }, data: { encryptedAccessToken: encryptSecret('replaced-test-token') } });
    const { variables } = JSON.parse(String(init?.body)) as { variables: { ids: string[] } };
    return Response.json({ data: { nodes: variables.ids.map(id => ({ id, order: { id: 'gid://shopify/Order/9902' } })) } });
  });
  await assert.rejects(backfillShopifyRefundLinks(integrationId), /installation changed/);
  assert.equal((await prisma.metric.findFirstOrThrow({ where: { integrationId, sourceKey: 'refund:9912' } })).parentKey, null);

  // A token replaced before the request reads it: nothing is sent with the new installation's token.
  const { shopifyGraphql } = await import('./shopify-orders.js');
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (...args: unknown[]) => { sent.push(args); return Response.json({ data: { nodes: [] } }); });
  await assert.rejects(shopifyGraphql(integrationId, '{ shop { id } }', {}, undefined, { expectedToken: 'an-earlier-token' }), /installation changed/);
  assert.deepEqual(sent, []);

  // An erased store is left alone.
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { shopErasedAt: new Date() } });
  assert.deepEqual(await backfillShopifyRefundLinks(integrationId), { linkedFromHistory: 0, linkedFromShopify: 0, unresolved: 0 });
  await prisma.shopifyCredential.update({ where: { integrationId }, data: { shopErasedAt: null } });
  await prisma.metric.deleteMany({ where: { integrationId } });
  await prisma.shopifyOrder.deleteMany({ where: { integrationId } });
});
