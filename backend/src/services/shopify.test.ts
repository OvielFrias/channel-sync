import assert from 'node:assert/strict';
import { after, beforeEach, test, type TestContext } from 'node:test';
import { createHmac, randomBytes } from 'node:crypto';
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
  const read = (id: string) => readInventoryScan(id, versions.get(id)!);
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
  await applyShopifyWebhook(shop, 'app/uninstalled');
  assert.equal(signal.aborted, true);
  assert.match((await pending).errors[0].message, /connection changed during the inventory scan/);
  assert.match((await inventoryRequest(id)).errors[0].message, /store is not connected/);
  assert.equal(calls, 3);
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

function mockHistory(t: TestContext, respond: (operation: string, variables: Record<string, unknown>) => object | Response) {
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes('/graphql.json')) return original(input, init);
    assert.match(String(input), /\/admin\/api\/2026-10\/graphql\.json$/);
    const { query, variables } = JSON.parse(String(init?.body));
    const operation = /query (\w+)/.exec(query)?.[1];
    if (operation === 'OrderSyncInstallation') {
      return Response.json({ data: { shop: { createdAt: '2022-01-01T00:00:00Z' },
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
  mockHistory(t, () => ({ orders: connection([order]) }));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-20T02:00:00Z'));
  await applyShopifyWebhook(SHOP, 'customers/redact', Buffer.from('{"customer":{"id":456}}'));
  await syncShopifyOrderHistory(integrationId, new Date('2026-11-21T02:00:00Z'));
  const [redacted] = await storedHistory();
  assert.equal(redacted.customerId, null);
  assert.equal(redacted.lines.length, 1);

  await applyShopifyWebhook(SHOP, 'shop/redact');
  assert.equal((await storedHistory()).length, 0);
  assert.equal(await prisma.shopifyOrderLine.count({ where: { orderId: redacted.id } }), 0);
  assert.equal(await prisma.shopifyOrderSync.findUnique({ where: { integrationId } }), null);
});
