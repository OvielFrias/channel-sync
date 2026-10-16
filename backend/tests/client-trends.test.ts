import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Own database file: node --test runs each test file in its own process.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'trends.db').replaceAll('\\', '/');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { importMetrics } = await import('../src/services/metric-import.js');
const { metaDailyBatch } = await import('../src/services/meta-metric-mapping.js');
const { shopifyDailyBatch } = await import('../src/services/shopify-daily.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
after(async () => { await server.stop(); await prisma.$disconnect(); });

const POINT = 'day metaSpend metaLinkClicks metaConversions metaConversionValue shopifyNetSales shopifyOrders roas mer cpa';
const TRENDS = `query ($clientId: ID, $from: String!, $to: String!) {
  clientTrends(clientId: $clientId, from: $from, to: $to) { currency days { ${POINT} } total { ${POINT} } } }`;
const range = { from: '2026-10-01', to: '2026-10-03' };

async function request(userId: string | null, variables: Record<string, unknown>) {
  const response = await server.executeOperation({ query: TRENDS, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}

await prisma.user.createMany({ data: [
  { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
  { id: 'analyst', email: 'analyst@example.test', passwordHash: 'x' },
  { id: 'unassigned', email: 'unassigned@example.test', passwordHash: 'x' },
  { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
  { id: 'platform-admin', email: 'platform-admin@example.test', passwordHash: 'x', role: 'ADMIN' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner', organizationId: 'org-move-fwd', role: 'OWNER' },
  { userId: 'analyst', organizationId: 'org-move-fwd', role: 'ANALYST' },
  { userId: 'unassigned', organizationId: 'org-move-fwd', role: 'ANALYST' },
] });
await prisma.client.createMany({ data: ['a', 'b', 'empty'].map(id => (
  { id: 'client-' + id, name: id, reportingTimezone: 'UTC', organizationId: 'org-move-fwd' })) });
await prisma.clientMembership.create({ data: { userId: 'analyst', clientId: 'client-a' } });
await prisma.integration.createMany({ data: [
  { id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act-a', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'meta-a2', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act-a2', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'shop-a', sourceTimezone: 'UTC' },
  { id: 'meta-b', clientId: 'client-b', platform: 'meta_ads', sourceAccountId: 'act-b', sourceTimezone: 'UTC', currency: 'CAD' },
  { id: 'meta-off', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act-off', sourceTimezone: 'UTC', currency: 'USD' },
] });

const bounds = (date: string) => ({ date, periodStart: date + 'T00:00:00Z',
  periodEnd: new Date(Date.parse(date + 'T00:00:00Z') + 86_400_000).toISOString() });
const meta = (integrationId: string, currency: string, isMock: boolean, days: Array<[string, string, string, string, string]>) =>
  importMetrics(metaDailyBatch({ integrationId, sourceAccountId: integrationId.replace('meta', 'act'), currency,
    attributionKey: 'purchase:7d-click:1d-view:impression-time', isMock },
  days.map(([date, spend, linkClicks, conversions, conversionValue]) => ({ ...bounds(date), spend, linkClicks, conversions, conversionValue }))));

await meta('meta-a', 'USD', false, [['2026-10-01', '100', '40', '4', '300'], ['2026-10-02', '50', '10', '0', '0']]);
await meta('meta-a2', 'USD', false, [['2026-10-01', '25.5', '5', '1', '50']]);
await meta('meta-a', 'USD', true, [['2026-10-01', '9999', '999', '99', '99999'], ['2026-10-03', '9999', '999', '99', '99999']]);
await meta('meta-b', 'CAD', false, [['2026-10-01', '80', '8', '2', '160']]);
await meta('meta-off', 'USD', false, [['2026-10-01', '7777', '7', '7', '7']]);
await prisma.integration.update({ where: { id: 'meta-off' }, data: { enabled: false } });
const shopifyContext = { integrationId: 'shop-a', sourceAccountId: 'shop-a', isMock: false };
await importMetrics(shopifyDailyBatch(shopifyContext, 'UTC', 'USD', new Map([
  ['2026-10-01', { net_sales: '500.25', orders: '5' }], ['2026-10-03', { net_sales: '80', orders: '2' }],
])));
await importMetrics(shopifyDailyBatch({ ...shopifyContext, isMock: true }, 'UTC', 'USD',
  new Map([['2026-10-02', { net_sales: '9999', orders: '99' }]])));

const usd = {
  currency: 'USD',
  days: [
    { day: '2026-10-01', metaSpend: 125.5, metaLinkClicks: 45, metaConversions: 5, metaConversionValue: 350,
      shopifyNetSales: 500.25, shopifyOrders: 5, roas: 350 / 125.5, mer: 500.25 / 125.5, cpa: 125.5 / 5 },
    // Zero conversions: CPA has no divisor. No real Shopify row that day: null, not zero.
    { day: '2026-10-02', metaSpend: 50, metaLinkClicks: 10, metaConversions: 0, metaConversionValue: 0,
      shopifyNetSales: null, shopifyOrders: null, roas: 0, mer: null, cpa: null },
    // Shopify only (the mock Meta day is excluded): no Meta fields and no ratios.
    { day: '2026-10-03', metaSpend: null, metaLinkClicks: null, metaConversions: null, metaConversionValue: null,
      shopifyNetSales: 80, shopifyOrders: 2, roas: null, mer: null, cpa: null },
  ],
  total: { day: null, metaSpend: 175.5, metaLinkClicks: 55, metaConversions: 5, metaConversionValue: 350,
    shopifyNetSales: 580.25, shopifyOrders: 7, roas: 350 / 175.5, mer: 580.25 / 175.5, cpa: 175.5 / 5 },
};
const cadPoint = { metaSpend: 80, metaLinkClicks: 8, metaConversions: 2, metaConversionValue: 160,
  shopifyNetSales: null, shopifyOrders: null, roas: 2, mer: null, cpa: 40 };
const cad = { currency: 'CAD', days: [{ day: '2026-10-01', ...cadPoint }], total: { day: null, ...cadPoint } };

test('one client sums its real Meta and Shopify days; mock rows and disabled integrations are excluded', async () => {
  const result = await request('owner', { clientId: 'client-a', ...range });
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.clientTrends, [usd]);
});

test('all clients keep each currency in its own series instead of summing them', async () => {
  const result = await request('owner', { clientId: null, ...range });
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.clientTrends, [cad, usd]);
});

test('assigned analyst sees only their client; others get nothing or FORBIDDEN', async () => {
  assert.deepEqual((await request('analyst', range)).data.clientTrends, [usd]);
  assert.equal((await request('analyst', { clientId: 'client-b', ...range })).errors[0].extensions.code, 'FORBIDDEN');
  assert.deepEqual((await request('unassigned', range)).data.clientTrends, []);
  assert.equal((await request('unassigned', { clientId: 'client-a', ...range })).errors[0].extensions.code, 'FORBIDDEN');
  assert.deepEqual((await request('outsider', range)).data.clientTrends, []);
  assert.equal((await request('outsider', { clientId: 'client-a', ...range })).errors[0].extensions.code, 'FORBIDDEN');
  // Platform ADMIN is not an implicit cross-organization grant.
  assert.deepEqual((await request('platform-admin', range)).data.clientTrends, []);
  assert.equal((await request('platform-admin', { clientId: 'client-a', ...range })).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await request(null, range)).errors[0].extensions.code, 'UNAUTHENTICATED');
});

test('no stored data returns no series; bad ranges are rejected', async () => {
  assert.deepEqual((await request('owner', { clientId: 'client-empty', ...range })).data.clientTrends, []);
  assert.deepEqual((await request('owner', { clientId: 'client-a', from: '2026-09-01', to: '2026-09-30' })).data.clientTrends, []);
  assert.equal((await request('owner', { from: '2026-10-03', to: '2026-10-01' })).errors[0].extensions.code, 'BAD_USER_INPUT');
  assert.equal((await request('owner', { from: 'last week', to: '2026-10-01' })).errors[0].extensions.code, 'BAD_USER_INPUT');
});
