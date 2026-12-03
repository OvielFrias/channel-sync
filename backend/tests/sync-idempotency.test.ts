import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Re-running a sync must not change what is stored. Each connector runs twice against the same
// stubbed payload and the whole affected table is compared row for row, so an extra row, a moved
// timestamp or a changed value fails the test even when the totals look the same.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'sync-idempotency.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const { encryptSecret } = await import('../src/services/secret-box.js');
const { addDays, localMidnightInstant, storeDate } = await import('../src/services/shopify-daily.js');
const { syncEmailReportsFor } = await import('../src/services/email-reports.js');
const { syncShopifyOrderHistory } = await import('../src/services/shopify-order-sync.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); });

async function request(query: string, userId: string, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) },
  });
  assert.equal(response.body.kind, 'single');
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult)) as {
    data?: Record<string, any> | null;
    errors?: { message: string; extensions?: { code?: string } }[];
  };
}
const noErrors = (result: Awaited<ReturnType<typeof request>>) => assert.equal(result.errors, undefined, JSON.stringify(result.errors));

const raw = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
after(() => raw.close());

/**
 * A stable digest of every row of each table, including the columns a totals query would not see
 * (row id, importedAt, timestamps) except the two that a re-run legitimately moves: `importedAt`
 * records when the row was last written, and the connector's own `updatedAt`. Everything else must
 * match exactly, and the row count is compared separately so an insert shows up even if a row
 * elsewhere disappeared.
 */
async function snapshot(tables: string[]) {
  const results = await raw.batch(tables.map(table => `SELECT * FROM "${table}"`), 'read');
  return Object.fromEntries(results.map(({ columns, rows }, index) => {
    const values = rows.map(row => JSON.stringify(columns
      .filter(column => !['importedAt', 'updatedAt'].includes(column))
      .map(column => {
        const value = row[column];
        if (value instanceof ArrayBuffer) return ['blob', Buffer.from(value).toString('base64')];
        return value === null ? null : [typeof value, String(value)];
      }))).sort();
    return [tables[index], { count: rows.length, digest: createHash('sha256').update(JSON.stringify(values)).digest('hex') }];
  }));
}
async function assertUnchanged(tables: string[], before: Awaited<ReturnType<typeof snapshot>>) {
  const afterSnapshot = await snapshot(tables);
  for (const table of tables) {
    assert.equal(afterSnapshot[table]!.count, before[table]!.count, `${table} row count changed`);
    assert.equal(afterSnapshot[table]!.digest, before[table]!.digest, `${table} rows changed`);
  }
}

await prisma.user.createMany({ data: [
  { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
  { id: 'analyst', email: 'analyst@example.test', passwordHash: 'x' },
] });
await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner', organizationId: 'org', role: 'OWNER' },
  { userId: 'analyst', organizationId: 'org', role: 'ANALYST' },
] });
await prisma.client.create({ data: { id: 'client', organizationId: 'org', name: 'Idempotency', reportingTimezone: 'UTC' } });
await prisma.clientMembership.create({ data: { userId: 'analyst', clientId: 'client' } });
await prisma.metaConnection.create({ data: {
  organizationId: 'org', encryptedAccessToken: encryptSecret('meta-token'), name: 'Reader' } });
await prisma.integration.createMany({ data: [
  { id: 'shop', clientId: 'client', platform: 'shopify', sourceAccountId: 'idem.myshopify.com',
    sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'meta', clientId: 'client', platform: 'meta_ads', sourceAccountId: 'act_idem',
    sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'klaviyo', clientId: 'client', platform: 'klaviyo', sourceAccountId: 'KLV_IDEM',
    sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'omnisend', clientId: 'client', platform: 'omnisend', sourceAccountId: 'omni-idem',
    sourceTimezone: 'UTC', currency: 'USD' },
] });
await prisma.shopifyCredential.create({ data: {
  integrationId: 'shop', encryptedAccessToken: encryptSecret('shpat_idem') } });
const KLAVIYO_KEY = 'pk_test_idem';
const OMNISEND_KEY = 'omni-idem';
await prisma.emailCredential.createMany({ data: [
  { integrationId: 'klaviyo', encryptedApiKey: encryptSecret(KLAVIYO_KEY), accountName: 'Klaviyo Idem' },
  { integrationId: 'omnisend', encryptedApiKey: encryptSecret(OMNISEND_KEY), accountName: 'Omnisend Idem' },
] });

const today = storeDate(Date.now(), 'UTC');
const dayOne = addDays(today, -2);
const dayTwo = addDays(today, -1);

/** The same provider responses on every call; nothing in the stub varies between runs. */
function stubProviders() {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.hostname === 'idem.myshopify.com') {
      assert.equal(headers.get('X-Shopify-Access-Token'), 'shpat_idem');
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query.includes('DailyStats')) {
        return Response.json({ data: {
          shop: { currencyCode: 'USD' },
          sales: { parseErrors: [], tableData: { rows: [
            { day: dayOne, gross_sales: '500.00', discounts: '-25.00', net_returns: '0.00', net_sales: '475.00',
              orders: '4', net_items_sold: '6' },
            { day: dayTwo, gross_sales: '210.00', discounts: '0.00', net_returns: '-10.00', net_sales: '200.00',
              orders: '2', net_items_sold: '2' },
          ] } },
          traffic: { parseErrors: [], tableData: { rows: [{ day: dayOne, sessions: '300' }, { day: dayTwo, sessions: '90' }] } },
        } });
      }
      if (query.includes('Refunds')) {
        return Response.json({ data: { orders: { nodes: [{
          id: 'gid://shopify/Order/5001',
          refunds: [{ id: 'gid://shopify/Refund/9001', createdAt: dayTwo + 'T18:00:00Z',
            totalRefundedSet: { shopMoney: { amount: '15.00', currencyCode: 'USD' } } }],
        }], pageInfo: { hasNextPage: false, endCursor: null } } } });
      }
      // Order history: one order with one line, so a replayed sync rewrites the same rows.
      if (query.includes('OrderSyncInstallation')) {
        return Response.json({ data: { shop: { id: 'gid://shopify/Shop/1', createdAt: '2021-01-01T00:00:00Z', currencyCode: 'USD' },
          currentAppInstallation: { accessScopes: [{ handle: 'read_orders' }] } } });
      }
      const pageInfo = { hasNextPage: false, endCursor: null };
      if (query.includes('OrderSyncOrders')) {
        return Response.json({ data: { orders: { pageInfo, nodes: [{
          id: 'gid://shopify/Order/7001', createdAt: dayTwo + 'T12:00:00Z', processedAt: dayTwo + 'T12:00:00Z',
          updatedAt: dayTwo + 'T12:00:00Z', cancelledAt: null, test: false, currencyCode: 'USD', customer: null,
          lineItems: { pageInfo, nodes: [{
            id: 'gid://shopify/LineItem/1', currentQuantity: 2, product: { id: 'gid://shopify/Product/1' }, isGiftCard: false,
            variant: { id: 'gid://shopify/ProductVariant/1', inventoryItem: { unitCost: { amount: '4.50' } } },
            priceAfterAllDiscountsBeforeTaxesSet: { shopMoney: { amount: '120.00' } },
          }] },
          refunds: [],
        }] } } });
      }
      if (query.includes('OrderSyncRefund')) {
        return Response.json({ data: { node: { refundLineItems: { pageInfo, nodes: [] },
          refundShippingLines: { pageInfo, nodes: [] }, orderAdjustments: { pageInfo, nodes: [] } } } });
      }
      assert.fail('Unexpected Shopify query ' + query.slice(0, 60));
    }

    if (url.hostname === 'graph.facebook.com') {
      assert.equal(headers.get('Authorization'), 'Bearer meta-token');
      assert.equal(url.pathname, '/v26.0/act_idem/insights');
      return Response.json({ data: [
        { date_start: dayOne, account_currency: 'USD', spend: '150.00', impressions: '15000', clicks: '300',
          actions: [{ action_type: 'omni_purchase', value: '6' }], action_values: [{ action_type: 'omni_purchase', value: '450.00' }] },
        { date_start: dayTwo, account_currency: 'USD', spend: '90.00', impressions: '9000', clicks: '180',
          actions: [{ action_type: 'omni_purchase', value: '3' }], action_values: [{ action_type: 'omni_purchase', value: '180.00' }] },
      ] });
    }

    if (url.hostname === 'a.klaviyo.com') {
      assert.equal(headers.get('Authorization'), 'Klaviyo-API-Key ' + KLAVIYO_KEY);
      if (url.pathname === '/api/metrics') {
        return Response.json({ data: [{ type: 'metric', id: 'PO', attributes: { name: 'Placed Order', integration: { name: 'Shopify' } } }] });
      }
      if (url.pathname === '/api/metric-aggregates') {
        const dates = [dayOne, dayTwo].map(day => localMidnightInstant(day, 'UTC').replace('.000Z', '+00:00'));
        return Response.json({ data: { type: 'metric-aggregate', attributes: { dates, data: [
          { dimensions: ['email'], measurements: { sum_value: [111.25, 55.5], count: [4, 2] } },
        ] } } });
      }
      if (url.pathname === '/api/campaign-values-reports') {
        return Response.json({ data: { attributes: { results: [
          { groupings: { campaign_id: 'C9', campaign_message_id: 'M9' },
            statistics: { conversion_value: 111.25, conversions: 4, recipients: 2000, opens_unique: 700, clicks_unique: 90 } },
        ] } } });
      }
      if (url.pathname === '/api/flow-values-reports') {
        return Response.json({ data: { attributes: { results: [
          { groupings: { flow_id: 'F9', flow_message_id: 'FM9', flow_name: 'Welcome Idem' },
            statistics: { conversion_value: 55.5, conversions: 2, recipients: 500, opens_unique: 200, clicks_unique: 30 } },
        ] } } });
      }
      if (url.pathname === '/api/campaigns') {
        return Response.json({ data: [{ type: 'campaign', id: 'C9', attributes: { definition: { name: 'Idem Sale' } } }],
          included: [{ type: 'campaign-message', id: 'M9', attributes: { definition: { send_options: { send_time: dayTwo + 'T15:00:00+00:00' } } } }] });
      }
      if (url.pathname === '/api/campaign-messages/M9/template') {
        return Response.json({ data: { attributes: { html: '<p>Idem copy</p>' } } });
      }
      assert.fail('Unexpected Klaviyo request ' + url.pathname);
    }

    if (url.hostname === 'api.omnisend.com') {
      assert.equal(headers.get('Authorization'), 'Omnisend-API-Key ' + OMNISEND_KEY);
      if (url.pathname === '/api/analytics/reports') {
        const { queries } = body as { queries: { alias: string }[] };
        return Response.json({ reports: queries.map(({ alias }) => alias === 'activities'
          ? { alias, rows: [{ marketingActivityType: 'Campaign', marketingActivityID: 'oc9',
            attributedRevenue: 33.5, attributedOrders: 2, sent: 800, openedUnique: 250, clickedUnique: 35 }] }
          : { alias, rows: [
            { timestamp: dayOne, attributedRevenue: 44, attributedOrders: 2 },
            { timestamp: dayTwo, attributedRevenue: 22, attributedOrders: 1 },
          ] }) });
      }
      if (url.pathname === '/api/campaigns/oc9') {
        return Response.json({ id: 'oc9', name: 'Omnisend Idem', startedAt: dayTwo + 'T09:00:00Z', audience: {}, content: {} });
      }
      assert.fail('Unexpected Omnisend request ' + url.pathname);
    }

    throw new Error('Unexpected fetch ' + url);
  }) as typeof fetch;
}

const shopifySync = () => request('mutation($i: ID!) { syncShopifyDailyMetrics(integrationId: $i, days: 2) { daysSynced metricsImported refundsImported } }',
  'owner', { i: 'shop' });
const metaSync = () => request('mutation($i: ID!) { syncMetaInsights(integrationId: $i, isMock: false, days: 2) }', 'owner', { i: 'meta' });
const integration = (id: string) => prisma.integration.findUniqueOrThrow({ where: { id } });

test('re-running the Shopify daily sync leaves every stored row exactly as it was', async () => {
  stubProviders();
  const tables = ['Metric', 'EmailActivity', 'ShopifyOrder', 'ShopifyOrderLine', 'ShopifyRefund'];
  noErrors(await shopifySync());
  const before = await snapshot(tables);
  assert.ok(before.Metric!.count > 0, 'the first run stored metrics');
  const refunds = await prisma.metric.count({ where: { integrationId: 'shop', metricKey: 'refund_amount' } });
  assert.equal(refunds, 1);

  // Same payload twice more: no new rows, no changed values, no moved timestamps.
  noErrors(await shopifySync());
  noErrors(await shopifySync());
  await assertUnchanged(tables, before);
});

test('re-running the Meta sync leaves every stored row exactly as it was', async () => {
  stubProviders();
  const tables = ['Metric', 'BusinessHealthMetaSync'];
  noErrors(await metaSync());
  const before = await snapshot(tables);
  // Five reported values on each of the two closed days.
  assert.equal(await prisma.metric.count({ where: { integrationId: 'meta' } }), 10);
  noErrors(await metaSync());
  await assertUnchanged(tables, before);
});

test('re-running each email sync leaves stored metrics and campaign rows exactly as they were', async () => {
  stubProviders();
  const tables = ['Metric', 'EmailActivity'];
  for (const id of ['klaviyo', 'omnisend']) {
    await syncEmailReportsFor(await integration(id), 2);
    const before = await snapshot(tables);
    await syncEmailReportsFor(await integration(id), 2);
    await assertUnchanged(tables, before);
  }
});

test('re-running the Shopify order history sync leaves stored orders, lines and refunds as they were', async () => {
  stubProviders();
  const tables = ['ShopifyOrder', 'ShopifyOrderLine', 'ShopifyRefund', 'ShopifyRefundLine', 'ShopifyOrderSync', 'Metric'];
  await syncShopifyOrderHistory('shop', new Date('2026-11-20T02:00:00Z'));
  const before = await snapshot(tables);
  assert.equal(before.ShopifyOrder!.count, 1);
  assert.equal(before.ShopifyOrderLine!.count, 1);

  await syncShopifyOrderHistory('shop', new Date('2026-11-20T02:00:00Z'));
  await assertUnchanged(tables, before);
});

test('all four connectors run twice in a row leave the whole metric table unchanged', async () => {
  stubProviders();
  const tables = ['Metric', 'EmailActivity'];
  const syncAll = async () => {
    noErrors(await shopifySync());
    noErrors(await metaSync());
    for (const id of ['klaviyo', 'omnisend']) await syncEmailReportsFor(await integration(id), 2);
  };
  await syncAll();
  const before = await snapshot(tables);
  await syncAll();
  await assertUnchanged(tables, before);
  // The portfolio query sees the same numbers after the repeat as before it.
  const overview = await request('query($f: String!, $t: String!) { clientsOverview(from: $f, to: $t) { totals { spend revenue orders emailRevenue } } }',
    'analyst', { f: dayOne, t: dayTwo });
  noErrors(overview);
  assert.deepEqual(overview.data!.clientsOverview[0].totals,
    { spend: 240, revenue: 675, orders: 6, emailRevenue: 232.75 });
});
