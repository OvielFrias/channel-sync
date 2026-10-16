import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createHmac, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// The in-app Shopify setup guide: registerShopifyStore, shopifyStoreSetup and the callback redirect.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'shopify-setup.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.API_PUBLIC_URL = 'https://api.example.test';
process.env.FRONTEND_ORIGIN = 'https://app.example.test';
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
const { decryptSecret } = await import('./secret-box.js');
const { SHOPIFY_SCOPES, normalizeShopDomain } = await import('./shopify-oauth.js');
const { createOAuthServer } = await import('../oauth-server.js');

const SECRET = 'shpss_wizard_secret_value';
const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
const oauth = createOAuthServer().listen(0, '127.0.0.1');
await new Promise(resolve => oauth.once('listening', resolve));
const oauthBase = `http://127.0.0.1:${(oauth.address() as AddressInfo).port}`;
after(async () => {
  globalThis.fetch = realFetch;
  await new Promise(resolve => oauth.close(resolve));
  await server.stop();
  await prisma.$disconnect();
});

await prisma.organization.create({ data: { id: 'org-other', name: 'Other Agency' } });
await prisma.user.createMany({ data: [
  { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
  { id: 'analyst', email: 'analyst@example.test', passwordHash: 'x' },
  { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
  { id: 'other-owner', email: 'other@example.test', passwordHash: 'x' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner', organizationId: 'org-move-fwd', role: 'OWNER' },
  { userId: 'analyst', organizationId: 'org-move-fwd', role: 'ANALYST' },
  { userId: 'other-owner', organizationId: 'org-other', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', name: 'Acme', reportingTimezone: 'America/Denver', organizationId: 'org-move-fwd' },
  { id: 'client-b', name: 'Beta', reportingTimezone: 'UTC', organizationId: 'org-move-fwd' },
  { id: 'client-x', name: 'Rival', reportingTimezone: 'UTC', organizationId: 'org-other' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst', clientId: 'client-a' } });

// Every response body is kept, so the last test can check the secret never left the server.
const responses: string[] = [];
async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  const text = JSON.stringify(response.body.singleResult);
  responses.push(text);
  return JSON.parse(text);
}

const SETUP_FIELDS = 'integrationId shopDomain sourceTimezone status grantedScopes appUrl redirectUrl scopes installUrl';
const REGISTER = `mutation ($clientId: ID!, $shop: String!, $id: String!, $secret: String!) {
  registerShopifyStore(clientId: $clientId, shopDomain: $shop, appClientId: $id, appClientSecret: $secret) { ${SETUP_FIELDS} } }`;
const SETUP = `query ($clientId: ID!) { shopifyStoreSetup(clientId: $clientId) { ${SETUP_FIELDS} } }`;
const register = (userId: string, clientId: string, shop: string, secret = SECRET) =>
  request(REGISTER, userId, { clientId, shop, id: 'app-client-id', secret });
const setupOf = async (shop: string) =>
  (await request(SETUP, 'owner', { clientId: 'client-a' })).data.shopifyStoreSetup.find((row: { shopDomain: string }) => row.shopDomain === shop);

let scopeGranted = SHOPIFY_SCOPES;
let shopLookupFails = false;
beforeEach(() => {
  scopeGranted = SHOPIFY_SCOPES;
  shopLookupFails = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/admin/oauth/access_token')) return Response.json({ access_token: 'shpat_wizard_token', scope: scopeGranted });
    if (url.includes('/graphql.json') && String(init?.body).includes('ShopSettings')) {
      if (shopLookupFails) return new Response('down', { status: 503 });
      return Response.json({ data: { shop: { ianaTimezone: 'Europe/Berlin', currencyCode: 'EUR' } } });
    }
    throw new Error('Unexpected fetch ' + url);
  }) as typeof fetch;
});

/** Runs the merchant's browser through /shopify/install and back to /shopify/callback. */
async function install(shop: string, secret = SECRET) {
  const start = await realFetch(`${oauthBase}/shopify/install?shop=${shop}`, { redirect: 'manual' });
  // An unknown store gets no install redirect; its callback is still checked on its own.
  const state = start.status === 302 ? new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '' : 'direct-callback';
  const query = new URLSearchParams({ code: 'abc', shop, state, timestamp: '1' });
  const message = [...query].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `${key}=${value}`).join('&');
  query.set('hmac', createHmac('sha256', secret).update(message).digest('hex'));
  const done = await realFetch(`${oauthBase}/shopify/callback?${query}`, { redirect: 'manual', headers: { cookie: `shopify_oauth_state=${state}` } });
  assert.equal(done.status, 302);
  return new URL(done.headers.get('location') ?? '');
}

test('store addresses are normalized to the myshopify.com domain', () => {
  const cases: Array<[string, string | null]> = [
    ['my-store', 'my-store.myshopify.com'],
    ['my-store.myshopify.com', 'my-store.myshopify.com'],
    ['https://my-store.myshopify.com/', 'my-store.myshopify.com'],
    ['  HTTPS://My-Store.MyShopify.com/admin/orders?x=1 ', 'my-store.myshopify.com'],
    ['admin.shopify.com/store/my-store', 'my-store.myshopify.com'],
    ['https://admin.shopify.com/store/my-store/products', 'my-store.myshopify.com'],
    ['mystore.com', null],
    ['', null],
    ['-bad', null],
    ['my store', null],
    ['evil.com/x.myshopify.com', null],
  ];
  for (const [input, expected] of cases) assert.equal(normalizeShopDomain(input), expected, input);
});

test('the guide values are available before any store is registered', async () => {
  const query = '{ shopifySetupValues { appUrl redirectUrl scopes } }';
  assert.deepEqual((await request(query, 'analyst')).data.shopifySetupValues, {
    appUrl: 'https://api.example.test/shopify/install', redirectUrl: 'https://api.example.test/shopify/callback', scopes: SHOPIFY_SCOPES,
  });
  assert.equal((await request(query, null)).errors[0].extensions.code, 'UNAUTHENTICATED');
});

test('an organization owner registers a store; the secret is stored encrypted and never returned', async () => {
  const result = await register('owner', 'client-a', 'https://Acme-Store.myshopify.com/');
  assert.equal(result.errors, undefined);
  const setup = result.data.registerShopifyStore;
  assert.deepEqual({ ...setup, integrationId: undefined }, {
    integrationId: undefined, shopDomain: 'acme-store.myshopify.com', sourceTimezone: 'America/Denver', status: 'awaiting_install',
    grantedScopes: null, appUrl: 'https://api.example.test/shopify/install', redirectUrl: 'https://api.example.test/shopify/callback',
    scopes: SHOPIFY_SCOPES, installUrl: 'https://api.example.test/shopify/install?shop=acme-store.myshopify.com',
  });
  const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: setup.integrationId } });
  assert.equal(credential.clientId, 'app-client-id');
  assert.notEqual(credential.encryptedClientSecret, SECRET);
  assert.equal(decryptSecret(credential.encryptedClientSecret), SECRET);
});

test('analysts, outsiders and other organizations cannot register or read setup', async () => {
  for (const userId of ['analyst', 'outsider', 'other-owner']) {
    assert.equal((await register(userId, 'client-a', 'intruder')).errors[0].extensions.code, 'FORBIDDEN', userId);
    assert.equal((await request(SETUP, userId, { clientId: 'client-a' })).errors[0].extensions.code, 'FORBIDDEN', userId);
  }
  assert.equal(await prisma.integration.count({ where: { sourceAccountId: 'intruder.myshopify.com' } }), 0);
  assert.equal((await register('owner', 'client-a', 'not a store')).errors[0].extensions.code, 'BAD_USER_INPUT');
  assert.equal((await register('owner', 'client-a', 'acme-store', ' ')).errors[0].extensions.code, 'BAD_USER_INPUT');
});

test('a store registered in another organization is refused without revealing it', async () => {
  const refused = await register('other-owner', 'client-x', 'acme-store');
  assert.equal(refused.errors[0].extensions.code, 'FORBIDDEN');
  assert.doesNotMatch(JSON.stringify(refused), /Acme|Move Fwd|org-move-fwd|client-a/);
  const sameOrg = await register('owner', 'client-b', 'acme-store');
  assert.equal(sameOrg.errors[0].extensions.code, 'BAD_USER_INPUT');
  const integration = await prisma.integration.findUniqueOrThrow({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: 'acme-store.myshopify.com' } }, include: { shopifyCredential: true },
  });
  assert.equal(integration.clientId, 'client-a');
  assert.equal(decryptSecret(integration.shopifyCredential?.encryptedClientSecret ?? ''), SECRET);
});

test('status moves from awaiting credentials to connected, and re-registering resets the token', async () => {
  // A store added without credentials (the old Add Integration form) waits for them.
  await prisma.integration.create({ data: { clientId: 'client-a', platform: 'shopify', sourceAccountId: 'steps.myshopify.com', sourceTimezone: 'UTC' } });
  assert.equal((await setupOf('steps.myshopify.com')).status, 'awaiting_credentials');
  assert.equal((await register('owner', 'client-a', 'steps')).data.registerShopifyStore.status, 'awaiting_install');

  scopeGranted = 'read_orders,read_products';
  const partial = await install('steps.myshopify.com');
  assert.equal(partial.origin + partial.pathname, 'https://app.example.test/');
  assert.deepEqual(Object.fromEntries(partial.searchParams), { shopify: 'error', reason: 'missing_scopes', shop: 'steps.myshopify.com' });
  assert.deepEqual(await setupOf('steps.myshopify.com').then(row => [row.status, row.grantedScopes]), ['missing_scopes', 'read_orders,read_products']);

  scopeGranted = SHOPIFY_SCOPES;
  const connected = await install('steps.myshopify.com');
  assert.deepEqual(Object.fromEntries(connected.searchParams), { shopify: 'connected', shop: 'steps.myshopify.com' });
  assert.deepEqual(await setupOf('steps.myshopify.com').then(row => [row.status, row.grantedScopes]), ['connected', SHOPIFY_SCOPES]);

  // A rotated secret means the merchant has to install again.
  assert.equal((await register('owner', 'client-a', 'steps', 'shpss_rotated')).data.registerShopifyStore.status, 'awaiting_install');
  const credential = await prisma.shopifyCredential.findFirstOrThrow({ where: { integration: { sourceAccountId: 'steps.myshopify.com' } } });
  assert.equal(credential.encryptedAccessToken, null);
  assert.equal(credential.grantedScopes, null);
});

test('the callback adopts the store timezone and currency only while no metrics are stored', async () => {
  const integrationId = (await register('owner', 'client-a', 'zoned')).data.registerShopifyStore.integrationId;
  await install('zoned.myshopify.com');
  let integration = await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } });
  assert.deepEqual([integration.sourceTimezone, integration.currency], ['Europe/Berlin', 'EUR']);

  // Once days are stored in one timezone, a reinstall must not move them.
  await prisma.integration.update({ where: { id: integrationId }, data: { sourceTimezone: 'America/Denver', currency: 'USD' } });
  await prisma.metric.create({ data: {
    integrationId, metricKey: 'orders', granularity: 'day', periodStart: new Date('2026-10-01T06:00:00Z'), sourceKey: 'day:2026-10-01',
    attributionKey: 'none', valueScaled: 3n, scale: 0, unit: 'count', isMock: false,
  } });
  await register('owner', 'client-a', 'zoned');
  assert.equal((await install('zoned.myshopify.com')).searchParams.get('shopify'), 'connected');
  integration = await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } });
  assert.deepEqual([integration.sourceTimezone, integration.currency], ['America/Denver', 'USD']);
});

test('a failed timezone lookup keeps the install successful', async () => {
  const integrationId = (await register('owner', 'client-a', 'offline-tz')).data.registerShopifyStore.integrationId;
  shopLookupFails = true;
  assert.equal((await install('offline-tz.myshopify.com')).searchParams.get('shopify'), 'connected');
  const integration = await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } });
  assert.equal(integration.sourceTimezone, 'America/Denver');
  assert.equal((await setupOf('offline-tz.myshopify.com')).status, 'connected');
});

/** Shopify's signed launch of the app's URL, as when the merchant installs from the Dev Dashboard. */
function signedLaunch(shop: string, secret: string) {
  const query = new URLSearchParams({ shop, timestamp: '2' });
  query.set('hmac', createHmac('sha256', secret).update(`shop=${shop}&timestamp=2`).digest('hex'));
  return realFetch(`${oauthBase}/shopify/install?${query}`, { redirect: 'manual' });
}

test('a store registered under its admin handle is moved to the domain Shopify signs for', async () => {
  // admin.shopify.com/store/stacked-9937 is the admin handle; the store's permanent domain is ikvfjn-te.
  const integrationId = (await register('owner', 'client-a', 'admin.shopify.com/store/stacked-9937', 'shpss_stacked')).data.registerShopifyStore.integrationId;
  await register('owner', 'client-a', 'other-pending', 'shpss_other');

  const launch = await signedLaunch('ikvfjn-te.myshopify.com', 'shpss_stacked');
  assert.equal(launch.status, 302);
  assert.match(launch.headers.get('location') ?? '', /^https:\/\/ikvfjn-te\.myshopify\.com\/admin\/oauth\/authorize\?/);
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } })).sourceAccountId, 'ikvfjn-te.myshopify.com');

  assert.equal((await install('ikvfjn-te.myshopify.com', 'shpss_stacked')).searchParams.get('shopify'), 'connected');
  assert.equal((await setupOf('ikvfjn-te.myshopify.com')).status, 'connected');
  assert.equal(await setupOf('stacked-9937.myshopify.com'), undefined);
  // The other waiting setup is untouched.
  assert.equal((await setupOf('other-pending.myshopify.com')).status, 'awaiting_install');
});

test('only a waiting setup whose secret signed the request is moved', async () => {
  const pending = (await register('owner', 'client-a', 'guess-one', 'shpss_guess')).data.registerShopifyStore.integrationId;
  // Unsigned, or signed with a secret no setup has: refused, nothing moves.
  assert.equal((await realFetch(`${oauthBase}/shopify/install?shop=real-one.myshopify.com`)).status, 404);
  assert.equal((await signedLaunch('real-one.myshopify.com', 'shpss_unknown')).status, 404);
  assert.deepEqual(Object.fromEntries((await install('real-one.myshopify.com', 'shpss_unknown')).searchParams),
    { shopify: 'error', reason: 'not_registered', shop: 'real-one.myshopify.com' });
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: pending } })).sourceAccountId, 'guess-one.myshopify.com');

  // A connected store keeps its domain even if its secret signs a request for another shop.
  await install('guess-one.myshopify.com', 'shpss_guess');
  assert.equal((await signedLaunch('somewhere-else.myshopify.com', 'shpss_guess')).status, 404);
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: pending } })).sourceAccountId, 'guess-one.myshopify.com');

  // An address that already has its own setup is never taken over.
  const first = (await register('owner', 'client-a', 'twin-a', 'shpss_twin')).data.registerShopifyStore.integrationId;
  await prisma.integration.create({ data: { clientId: 'client-b', platform: 'shopify', sourceAccountId: 'twin-b.myshopify.com', sourceTimezone: 'UTC' } });
  assert.equal((await signedLaunch('twin-b.myshopify.com', 'shpss_twin')).status, 404);
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: first } })).sourceAccountId, 'twin-a.myshopify.com');
});

test('callback errors send the browser back to the app with a reason', async () => {
  const badState = await realFetch(`${oauthBase}/shopify/callback?shop=zoned.myshopify.com&state=forged`, { redirect: 'manual' });
  assert.equal(badState.headers.get('location'), 'https://app.example.test/?shopify=error&reason=state&shop=zoned.myshopify.com');
  // Signed with the wrong secret: the store's app rejects it.
  assert.deepEqual(Object.fromEntries((await install('zoned.myshopify.com', 'wrong')).searchParams),
    { shopify: 'error', reason: 'install', shop: 'zoned.myshopify.com' });
  const unregistered = await realFetch(`${oauthBase}/shopify/install?shop=nobody.myshopify.com`);
  assert.equal(unregistered.status, 404);
  assert.match(await unregistered.text(), /isn't registered yet\. In ChannelSync, open Clients/);
});

test('the client secret and access token never appear in any response', () => {
  assert.ok(responses.length > 10);
  for (const body of responses) {
    assert.doesNotMatch(body, /shpss_|shpat_|encrypted/i);
  }
});
