import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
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
const { completeInstall, isValidShopifyHmac, registerShopifyApp } = await import('./shopify-oauth.js');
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
await prisma.client.create({ data: { id: 'client-a', name: 'A', reportingTimezone: 'UTC' } });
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
let shopifyRequests: string[] = [];
beforeEach(() => {
  shopifyRequests = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    shopifyRequests.push(url);
    if (url.endsWith('/admin/oauth/access_token')) return Response.json({ access_token: 'shpat_live_token', scope: 'read_orders' });
    if (url.includes('/graphql.json')) {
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

test('completed install stores the access token encrypted', async () => {
  await assert.rejects(completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' }, 'wrong-secret')), /signature/);
  assert.equal(await completeInstall(signedCallback({ code: 'abc', shop: SHOP, timestamp: '1' })), SHOP);
  const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId } });
  assert.notEqual(credential.encryptedAccessToken, 'shpat_live_token');
  assert.equal(decryptSecret(credential.encryptedAccessToken ?? ''), 'shpat_live_token');
  assert.equal(credential.grantedScopes, 'read_orders');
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
