import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import fc from 'fast-check';

// Rapid repeated sync requests: many concurrent sync mutations for one client must not crash, must
// answer with data or a clear error (an in-progress or rate-limit refusal is fine), and must leave
// exactly the rows one sync would. The external APIs are stubbed the way the Shopify and Meta
// suites stub them, so the concurrency is the code under test rather than a network.

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'property-sync.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const { encryptSecret } = await import('../src/services/secret-box.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); sql.close(); });

const SHOP = 'sync-store.myshopify.com';
let integrationId = '';
let metaIntegrationId = '';
let shopifyRequests = 0;

before(async () => {
  await prisma.user.createMany({ data: [
    { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
    { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
  ] });
  await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
  await prisma.organizationMembership.createMany({ data: [
    { userId: 'owner', organizationId: 'org', role: 'OWNER' },
    { userId: 'outsider', organizationId: 'org', role: 'ANALYST' },
  ] });
  await prisma.client.create({ data: { id: 'client-a', organizationId: 'org', name: 'A', reportingTimezone: 'UTC' } });
  await prisma.clientMembership.create({ data: { userId: 'owner', clientId: 'client-a' } });

  const shopify = await prisma.integration.create({ data: {
    id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: SHOP, sourceTimezone: 'UTC',
  } });
  await prisma.shopifyCredential.create({ data: { integrationId: shopify.id, encryptedAccessToken: encryptSecret('shpat_token') } });
  integrationId = shopify.id;
  const meta = await prisma.integration.create({ data: {
    id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act_1', sourceTimezone: 'UTC', currency: 'USD',
  } });
  metaIntegrationId = meta.id;

  // One page of two orders, unchanged however many times it is asked for.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/graphql.json')) throw new Error('Unexpected fetch ' + url);
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    shopifyRequests++;
    // A short delay so concurrent syncs really overlap instead of finishing one at a time.
    await new Promise(resolve => setTimeout(resolve, 5));
    const pageInfo = { hasNextPage: false, endCursor: null };
    if (query.includes('OrderSyncInstallation')) {
      return Response.json({ data: { shop: { createdAt: '2020-01-01T00:00:00Z', currencyCode: 'USD' },
        currentAppInstallation: { accessScopes: [{ handle: 'read_orders' }] } } });
    }
    if (query.includes('OrderSyncOrders')) {
      return Response.json({ data: { orders: { pageInfo, nodes: [
        { id: 'gid://shopify/Order/9001', createdAt: '2026-11-01T00:00:00Z', processedAt: '2026-11-01T00:00:00Z',
          updatedAt: '2026-11-01T00:00:00Z', cancelledAt: null, test: false, currencyCode: 'USD', customer: null,
          lineItems: { pageInfo, nodes: [] }, refunds: [] },
        { id: 'gid://shopify/Order/9002', createdAt: '2026-11-02T00:00:00Z', processedAt: '2026-11-02T00:00:00Z',
          updatedAt: '2026-11-02T00:00:00Z', cancelledAt: null, test: false, currencyCode: 'USD', customer: null,
          lineItems: { pageInfo, nodes: [] }, refunds: [] },
      ] } } });
    }
    return Response.json({ data: { orders: { pageInfo, nodes: [
      { id: 'gid://shopify/Order/9001', name: '#9001', createdAt: '2026-11-01T00:00:00Z', displayFinancialStatus: 'PAID',
        totalPriceSet: { shopMoney: { amount: '120.50', currencyCode: 'USD' } }, totalDiscountsSet: { shopMoney: { amount: '10.00' } } },
      { id: 'gid://shopify/Order/9002', name: '#9002', createdAt: '2026-11-02T00:00:00Z', displayFinancialStatus: 'PAID',
        totalPriceSet: { shopMoney: { amount: '45.00', currencyCode: 'USD' } }, totalDiscountsSet: { shopMoney: { amount: '0.00' } } },
    ] } } });
  }) as typeof fetch;
});

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult)) as {
    data?: Record<string, unknown>;
    errors?: Array<{ message: string; extensions?: { code?: string } }>;
  };
}

const SYNC = 'mutation($id: ID!) { syncShopifyOrders(integrationId: $id, days: 7) { ordersSynced metricsImported } }';
const SYNC_META = 'mutation($id: ID!) { syncMetaInsights(integrationId: $id, isMock: true) }';

const storedMetrics = () => prisma.metric.findMany({
  where: { integrationId },
  select: { metricKey: true, sourceKey: true, valueScaled: true, granularity: true, isMock: true },
  orderBy: [{ sourceKey: 'asc' }, { metricKey: 'asc' }],
});

/** The answer the plan allows for a repeated sync: real progress, or a refusal that says to wait. */
const REPEATED_SYNC_CODES = new Set(['TOO_MANY_REQUESTS', 'BAD_USER_INPUT', 'FORBIDDEN']);

test('many concurrent syncs of one client never crash and leave the rows of a single sync', async () => {
  // The rows one sync writes, measured once rather than assumed.
  await prisma.metric.deleteMany({ where: { integrationId } });
  assert.equal((await request(SYNC, 'owner', { id: integrationId })).errors, undefined);
  const singleSync = await storedMetrics();
  assert.ok(singleSync.length > 0, 'a sync stores its rows');

  const seed = Number(process.env.FAST_CHECK_SEED ?? 20261202);
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 12 }), async (concurrency) => {
    await prisma.metric.deleteMany({ where: { integrationId } });
    const started = Date.now();
    const results = await Promise.all(Array.from({ length: concurrency }, () => request(SYNC, 'owner', { id: integrationId })));
    assert.ok(Date.now() - started < 30_000, 'the concurrent syncs finished rather than deadlocking');

    let succeeded = 0;
    for (const result of results) {
      if (result.errors?.length) {
        // A refusal is a clear reason to retry, never an internal error.
        assert.ok(REPEATED_SYNC_CODES.has(result.errors[0]!.extensions?.code ?? ''),
          `concurrent sync failed with ${result.errors[0]!.extensions?.code}: ${result.errors[0]!.message}`);
        continue;
      }
      succeeded++;
      assert.equal((result.data!.syncShopifyOrders as { ordersSynced: number }).ordersSynced, 2);
    }
    assert.ok(succeeded >= 1, 'at least one of the concurrent syncs must succeed');

    // Whatever the interleaving, the stored rows are the ones one sync writes: no duplicate from
    // two syncs racing to import the same order, and no row lost by an overwrite.
    assert.deepEqual(await storedMetrics(), singleSync);
  }), { seed, numRuns: Number(process.env.FAST_CHECK_RUNS ?? 6) });
});

test('repeating the same sync many times changes nothing after the first', async () => {
  await prisma.metric.deleteMany({ where: { integrationId } });
  assert.equal((await request(SYNC, 'owner', { id: integrationId })).errors, undefined);
  const once = await storedMetrics();
  for (let i = 0; i < 4; i++) assert.equal((await request(SYNC, 'owner', { id: integrationId })).errors, undefined);
  assert.deepEqual(await storedMetrics(), once);
});

test('concurrent meta syncs share the stored rows instead of multiplying them', async () => {
  const results = await Promise.all(Array.from({ length: 6 }, () => request(SYNC_META, 'owner', { id: metaIntegrationId })));
  for (const result of results) {
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  }
  // Every sync imports the same mock days, and an import replaces by identity, so the count is stable.
  const dayRows = await prisma.metric.findMany({ where: { integrationId: metaIntegrationId, isMock: true }, select: { sourceKey: true, metricKey: true } });
  const identities = dayRows.map(row => row.sourceKey + '/' + row.metricKey);
  assert.deepEqual(identities, [...new Set(identities)], 'no metric identity was stored twice');
});

test('a caller without access is refused before any external request is made', async () => {
  const before = shopifyRequests;
  const result = await request(SYNC, 'outsider', { id: integrationId });
  assert.equal(result.errors?.[0]?.extensions?.code, 'FORBIDDEN');
  assert.equal(shopifyRequests, before, 'a refused sync must not reach Shopify');
});

test('a bad sync argument is refused without touching the external API', async () => {
  const before = shopifyRequests;
  for (const days of [0, -1, 61, 2_147_483_647]) {
    const result = await request(
      'mutation($id: ID!, $days: Int) { syncShopifyOrders(integrationId: $id, days: $days) { ordersSynced } }',
      'owner', { id: integrationId, days },
    );
    assert.equal(result.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT', `days ${days}`);
    assert.match(result.errors![0]!.message, /days must be 1\.\.60/);
  }
  assert.equal(shopifyRequests, before, 'a refused argument must not reach Shopify');
});
