import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Clear-box connector coverage: each provider's sync runs against a stubbed HTTP endpoint and the
// rows it writes are read back through the portfolio and client-detail queries the dashboard uses.
// Only the external APIs are stubbed; the database, Prisma, the metrics import and the GraphQL
// resolvers are the real code.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'sync-readback.db').replaceAll('\\', '/');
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
const { addDays, closedDayRange, localMidnightInstant, storeDate } = await import('../src/services/shopify-daily.js');
const { KLAVIYO_REVISION } = await import('../src/services/email-platforms.js');
const { syncEmailReportsFor } = await import('../src/services/email-reports.js');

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

await prisma.user.createMany({ data: [
  { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
  { id: 'analyst', email: 'analyst@example.test', passwordHash: 'x' },
  { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
] });
await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner', organizationId: 'org', role: 'OWNER' },
  { userId: 'analyst', organizationId: 'org', role: 'ANALYST' },
] });
await prisma.client.create({ data: {
  id: 'client', organizationId: 'org', name: 'Readback Client', reportingTimezone: 'UTC' } });
await prisma.clientMembership.create({ data: { userId: 'analyst', clientId: 'client' } });
await prisma.metaConnection.create({ data: {
  organizationId: 'org', encryptedAccessToken: encryptSecret('meta-system-token'), name: 'Agency reader' } });
await prisma.integration.createMany({ data: [
  { id: 'shop', clientId: 'client', platform: 'shopify', sourceAccountId: 'readback.myshopify.com',
    sourceTimezone: 'UTC', currency: 'USD', enabled: true },
  { id: 'meta', clientId: 'client', platform: 'meta_ads', sourceAccountId: 'act_readback',
    sourceTimezone: 'UTC', currency: 'USD', enabled: true },
  { id: 'klaviyo', clientId: 'client', platform: 'klaviyo', sourceAccountId: 'KLV_READBACK',
    sourceTimezone: 'UTC', currency: 'USD', enabled: true },
  { id: 'omnisend', clientId: 'client', platform: 'omnisend', sourceAccountId: 'omni-readback',
    sourceTimezone: 'UTC', currency: 'USD', enabled: true },
] });
await prisma.shopifyCredential.create({ data: {
  integrationId: 'shop', encryptedAccessToken: encryptSecret('shpat_readback') } });
const KLAVIYO_KEY = 'pk_test_readback_key';
const OMNISEND_KEY = 'omni-readback-key';
await prisma.emailCredential.createMany({ data: [
  { integrationId: 'klaviyo', encryptedApiKey: encryptSecret(KLAVIYO_KEY), accountName: 'Klaviyo Brand' },
  { integrationId: 'omnisend', encryptedApiKey: encryptSecret(OMNISEND_KEY), accountName: 'Omnisend Brand' },
] });

// Two closed days, so stored values can be checked per day and not only as a total.
const today = storeDate(Date.now(), 'UTC');
const dayOne = addDays(today, -2);
const dayTwo = addDays(today, -1);
const range = closedDayRange(Date.now(), 'UTC', 2);

interface Call { method: string; host: string; path: string; body: any }
let calls: Call[] = [];
beforeEach(() => { calls = []; });

// One stub for every provider. Each branch asserts its credential travelled in a header, never a URL.
function stubProviders() {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, host: url.hostname, path: url.pathname, body });

    if (url.hostname === 'readback.myshopify.com') {
      assert.equal(headers.get('X-Shopify-Access-Token'), 'shpat_readback');
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query.includes('DailyStats')) {
        return Response.json({ data: {
          shop: { currencyCode: 'USD' },
          sales: { parseErrors: [], tableData: { rows: [
            { day: dayOne, gross_sales: '400.00', discounts: '-20.00', net_returns: '0.00', net_sales: '380.00',
              orders: '5', net_items_sold: '7' },
            { day: dayTwo, gross_sales: '120.00', discounts: '0.00', net_returns: '-20.00', net_sales: '100.00',
              orders: '2', net_items_sold: '3' },
            // The still-open day: returned by the stub, never stored.
            { day: today, gross_sales: '999.00', discounts: '0.00', net_returns: '0.00', net_sales: '999.00',
              orders: '9', net_items_sold: '9' },
          ] } },
          traffic: { parseErrors: [], tableData: { rows: [{ day: dayOne, sessions: '200' }, { day: dayTwo, sessions: '50' }] } },
        } });
      }
      assert.match(query, /Refunds/);
      return Response.json({ data: { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    }

    if (url.hostname === 'graph.facebook.com') {
      assert.equal(headers.get('Authorization'), 'Bearer meta-system-token');
      assert.equal(url.searchParams.get('access_token'), null);
      assert.equal(url.pathname, '/v26.0/act_readback/insights');
      const { since, until } = JSON.parse(url.searchParams.get('time_range')!);
      assert.deepEqual([since, until], [range.since, range.until]);
      return Response.json({ data: [
        { date_start: dayOne, account_currency: 'USD', spend: '200.00', impressions: '20000', clicks: '500',
          actions: [{ action_type: 'omni_purchase', value: '10' }], action_values: [{ action_type: 'omni_purchase', value: '600.00' }] },
        { date_start: dayTwo, account_currency: 'USD', spend: '100.00', impressions: '10000', clicks: '250',
          actions: [{ action_type: 'omni_purchase', value: '2' }], action_values: [{ action_type: 'omni_purchase', value: '150.00' }] },
      ] });
    }

    if (url.hostname === 'a.klaviyo.com') {
      assert.equal(headers.get('Authorization'), 'Klaviyo-API-Key ' + KLAVIYO_KEY);
      assert.equal(headers.get('revision'), KLAVIYO_REVISION);
      if (url.pathname === '/api/metrics') {
        return Response.json({ data: [{ type: 'metric', id: 'PO', attributes: { name: 'Placed Order', integration: { name: 'Shopify' } } }] });
      }
      if (url.pathname === '/api/metric-aggregates') {
        // Klaviyo reports day buckets as local midnights with an offset.
        const dates = [dayOne, dayTwo].map(day => localMidnightInstant(day, 'UTC').replace('.000Z', '+00:00'));
        return Response.json({ data: { type: 'metric-aggregate', attributes: { dates, data: [
          { dimensions: ['email'], measurements: { sum_value: [90.5, 40], count: [3, 1] } },
          // Another channel must not be counted as email.
          { dimensions: ['sms'], measurements: { sum_value: [999, 999], count: [9, 9] } },
        ] } } });
      }
      if (url.pathname === '/api/campaign-values-reports') {
        return Response.json({ data: { attributes: { results: [
          { groupings: { campaign_id: 'C1', campaign_message_id: 'M1' },
            statistics: { conversion_value: 90.5, conversions: 3, recipients: 1000, opens_unique: 300, clicks_unique: 40 } },
        ] } } });
      }
      if (url.pathname === '/api/flow-values-reports') {
        return Response.json({ data: { attributes: { results: [] } } });
      }
      if (url.pathname === '/api/campaigns') {
        return Response.json({
          data: [{ type: 'campaign', id: 'C1', attributes: { definition: { name: 'Readback Sale' } },
            // Audiences and messages come back as includes, named by the campaign's relations.
            relationships: {
              'campaign-audiences': { data: [{ type: 'campaign-audience', id: 'A1' }] },
              'campaign-messages': { data: [{ type: 'campaign-message', id: 'M1' }] },
            } }],
          included: [
            { type: 'campaign-audience', id: 'A1', attributes: { definition: { included: [] } } },
            { type: 'campaign-message', id: 'M1', attributes: { definition: { send_options: { send_time: dayTwo + 'T15:00:00+00:00' } } } },
          ],
        });
      }
      if (url.pathname === '/api/campaign-messages/M1/template') {
        return Response.json({ data: { type: 'template', id: 'M1', attributes: { html: '<p>Readback sale copy</p>' } } });
      }
      assert.fail('Unexpected Klaviyo request ' + url.pathname);
    }

    if (url.hostname === 'api.omnisend.com') {
      assert.equal(headers.get('Authorization'), 'Omnisend-API-Key ' + OMNISEND_KEY);
      if (url.pathname === '/api/analytics/reports') {
        const { queries } = body as { queries: { alias: string }[] };
        assert.ok(queries.length >= 1 && queries.length <= 4, 'Omnisend allows at most four queries per request');
        return Response.json({ reports: queries.map(({ alias }) => alias === 'activities'
          ? { alias, rows: [{ marketingActivityType: 'Campaign', marketingActivityID: 'oc1',
            attributedRevenue: 25, attributedOrders: 1, sent: 500, openedUnique: 100, clickedUnique: 20 }] }
          : { alias, rows: [
            { timestamp: dayOne, attributedRevenue: 30, attributedOrders: 1 },
            { timestamp: dayTwo, attributedRevenue: 10, attributedOrders: 1 },
            // Omnisend returns the still-open day too; it is never stored.
            { timestamp: addDays(dayTwo, 1), attributedRevenue: 77, attributedOrders: 7 },
          ] }) });
      }
      if (url.pathname === '/api/campaigns/oc1') {
        return Response.json({ id: 'oc1', name: 'Readback Omnisend', startedAt: dayTwo + 'T10:00:00Z', audience: {}, content: {} });
      }
      assert.fail('Unexpected Omnisend request ' + url.pathname);
    }

    throw new Error('Unexpected fetch ' + url);
  }) as typeof fetch;
}

/** Runs every connector's sync once, in the order the scheduler uses. */
let synced: Promise<void> | undefined;
function syncEverything() {
  return synced ??= (async () => {
    stubProviders();
    const shop = await request('mutation($i: ID!) { syncShopifyDailyMetrics(integrationId: $i, days: 2) { daysSynced metricsImported refundsImported } }',
      'owner', { i: 'shop' });
    noErrors(shop);
    assert.deepEqual(shop.data!.syncShopifyDailyMetrics, { daysSynced: 2, metricsImported: 14, refundsImported: 0 });
    const meta = await request('mutation($i: ID!) { syncMetaInsights(integrationId: $i, isMock: false, days: 2) }', 'owner', { i: 'meta' });
    noErrors(meta);
    // Five reported values on each of the two days.
    assert.equal(meta.data!.syncMetaInsights, 10);
    for (const id of ['klaviyo', 'omnisend']) {
      await syncEmailReportsFor(await prisma.integration.findUniqueOrThrow({ where: { id } }), 2);
    }
  })();
}

const CLIENTS_OVERVIEW = `query($from: String!, $to: String!) {
  clientsOverview(from: $from, to: $to) {
    clientId currency mixedCurrency isMock hasShopify hasMeta
    totals { spend revenue orders impressions clicks metaRevenue metaConversions emailRevenue emailOrders mer blendedCpa metaRoas }
    previousTotals { spend revenue }
  }
}`;
const overviewFor = async (user = 'analyst') => {
  const result = await request(CLIENTS_OVERVIEW, user, { from: range.since, to: range.until });
  noErrors(result);
  const rows = result.data!.clientsOverview as Array<Record<string, any>>;
  assert.equal(rows.length, 1);
  return rows[0]!;
};

test('Shopify daily rows are stored for closed days only and the portfolio query returns them', async () => {
  await syncEverything();
  const stored = await prisma.metric.findMany({ where: { integrationId: 'shop' },
    orderBy: [{ sourceKey: 'asc' }, { metricKey: 'asc' }] });
  assert.deepEqual([...new Set(stored.map(row => row.sourceKey))], ['day:' + dayOne, 'day:' + dayTwo]);
  assert.ok(!stored.some(row => row.sourceKey === 'day:' + today), 'the open day is never stored');
  const value = (day: string, metricKey: string) =>
    stored.find(row => row.sourceKey === 'day:' + day && row.metricKey === metricKey)!.valueScaled;
  assert.equal(value(dayOne, 'net_sales'), 380_000000n);
  assert.equal(value(dayTwo, 'net_sales'), 100_000000n);
  // Discounts and returns are stored as the positive amount taken off sales.
  assert.equal(value(dayOne, 'discounts'), 20_000000n);
  assert.equal(value(dayTwo, 'returns'), 20_000000n);

  const summary = await overviewFor();
  assert.equal(summary.currency, 'USD');
  assert.equal(summary.mixedCurrency, false);
  assert.equal(summary.isMock, false);
  assert.equal(summary.hasShopify, true);
  assert.equal(summary.hasMeta, true);
  assert.equal(summary.totals.revenue, 480);
  assert.equal(summary.totals.orders, 7);
  assert.equal(summary.totals.spend, 300);
  assert.equal(summary.totals.aov, undefined); // not selected by this query
});

test('Meta closed account days are stored at account midnight with the purchase attribution', async () => {
  await syncEverything();
  const spend = await prisma.metric.findFirstOrThrow({ where: {
    integrationId: 'meta', metricKey: 'ad_spend', sourceKey: 'day:' + dayOne } });
  assert.equal(spend.valueScaled, 200_000000n);
  assert.equal(spend.periodStart.toISOString(), dayOne + 'T00:00:00.000Z');
  assert.equal(spend.periodEnd!.toISOString(), dayTwo + 'T00:00:00.000Z');
  assert.equal(spend.attributionKey, 'none');
  const conversions = await prisma.metric.findFirstOrThrow({ where: {
    integrationId: 'meta', metricKey: 'conversions', sourceKey: 'day:' + dayOne } });
  assert.equal(conversions.attributionKey, 'purchase:7d-click:1d-view:impression-time');
  assert.equal(conversions.valueScaled, 10_000000n);

  const summary = await overviewFor();
  assert.equal(summary.totals.spend, 300);
  assert.equal(summary.totals.metaRevenue, 750);
  assert.equal(summary.totals.metaConversions, 12);
  assert.equal(summary.totals.impressions, 30000);
  assert.equal(summary.totals.clicks, 750);
  assert.equal(summary.totals.mer, 1.6);
  assert.equal(summary.totals.metaRoas, 2.5);
  // Previous period has no rows, so its totals are zero rather than a repeat of this one.
  assert.deepEqual(summary.previousTotals, { spend: 0, revenue: 0 });
});

test('Klaviyo and Omnisend daily totals reach the portfolio query beside the other channels', async () => {
  await syncEverything();
  const daily = await prisma.metric.findMany({ where: { integrationId: 'klaviyo', granularity: 'day' },
    orderBy: [{ sourceKey: 'asc' }, { metricKey: 'asc' }] });
  assert.equal(daily.length, 4);
  assert.ok(daily.every(row => row.attributionKey === 'total'));
  const klaviyoValue = (day: string, metricKey: string) =>
    daily.find(row => row.sourceKey === 'day:' + day && row.metricKey === metricKey)!.valueScaled;
  assert.equal(klaviyoValue(dayOne, 'email_revenue'), 90_500000n);
  assert.equal(klaviyoValue(dayTwo, 'email_orders'), 1_000000n);
  // The SMS channel row and the still-open day are not stored.
  assert.equal(await prisma.metric.count({ where: { integrationId: 'klaviyo', sourceKey: 'day:' + addDays(dayTwo, 1) } }), 0);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'omnisend', sourceKey: 'day:' + addDays(dayTwo, 1) } }), 0);
  // Campaign numbers are window totals, with the campaign's name kept for the Email tab.
  const campaign = await prisma.metric.findFirstOrThrow({ where: {
    integrationId: 'klaviyo', attributionKey: 'campaign:C1', metricKey: 'email_revenue' } });
  assert.equal(campaign.granularity, 'window');
  assert.equal(campaign.valueScaled, 90_500000n);
  assert.equal((await prisma.emailActivity.findFirstOrThrow({ where: { integrationId: 'klaviyo', sourceId: 'C1' } })).name,
    'Readback Sale');
  assert.equal((await prisma.emailActivity.findFirstOrThrow({ where: { integrationId: 'omnisend', sourceId: 'oc1' } })).name,
    'Readback Omnisend');

  const summary = await overviewFor();
  // 90.5 + 40 from Klaviyo and 30 + 10 from Omnisend, summed from their daily totals.
  assert.equal(summary.totals.emailRevenue, 170.5);
  assert.equal(summary.totals.emailOrders, 6);
  // Email revenue never joins Shopify revenue, nor email orders the Shopify order count.
  assert.equal(summary.totals.revenue, 480);
  assert.equal(summary.totals.orders, 7);
  assert.equal(summary.totals.spend, 300);
});

const OVERVIEW = `query($c: ID!, $from: String!, $to: String!) {
  clientOverview(clientId: $c, from: $from, to: $to) {
    hasShopify hasMeta hasEmail currency mixedCurrency
    days { date spend revenue orders impressions clicks emailRevenue emailOrders emailSends }
    emailCampaigns { date name activityId }
    totals { spend revenue orders emailRevenue emailOrders metaRevenue impressions clicks mer metaRoas }
    channels { integrationId platform spend revenue orders }
  }
}`;

test('the client detail query returns the same numbers per day and per channel', async () => {
  await syncEverything();
  const result = await request(OVERVIEW, 'analyst', { c: 'client', from: range.since, to: range.until });
  noErrors(result);
  const overview = result.data!.clientOverview as Record<string, any>;
  assert.equal(overview.hasShopify, true);
  assert.equal(overview.hasMeta, true);
  assert.equal(overview.hasEmail, true);
  assert.equal(overview.currency, 'USD');
  assert.equal(overview.mixedCurrency, false);
  assert.deepEqual(overview.days.map((day: any) => day.date), [dayOne, dayTwo]);
  // Each day's stored rows come back on their own day instead of being folded into a total.
  // Two campaigns were sent on the second day: one Klaviyo and one Omnisend.
  assert.deepEqual(overview.days.map((day: any) => [day.spend, day.revenue, day.orders, day.emailRevenue, day.emailOrders, day.emailSends]), [
    [200, 380, 5, 120.5, 4, 0],
    [100, 100, 2, 50, 2, 2],
  ]);
  assert.deepEqual([overview.totals.spend, overview.totals.revenue, overview.totals.emailRevenue], [300, 480, 170.5]);
  // One channel row per integration, each with its own contribution.
  const channels = Object.fromEntries(overview.channels.map((row: any) => [row.platform, row]));
  assert.deepEqual([channels.shopify.spend, channels.shopify.revenue, channels.shopify.orders], [0, 480, 7]);
  assert.deepEqual([channels.meta_ads.spend, channels.meta_ads.revenue, channels.meta_ads.orders], [300, 0, 0]);
  assert.deepEqual([channels.klaviyo.spend, channels.klaviyo.revenue, channels.klaviyo.orders], [0, 0, 0]);
  assert.deepEqual([channels.omnisend.spend, channels.omnisend.revenue, channels.omnisend.orders], [0, 0, 0]);
  // A campaign send is dated in the reporting timezone; each store's campaign is listed.
  assert.deepEqual(overview.emailCampaigns.map((row: any) => [row.date, row.name]).sort(),
    [[dayTwo, 'Readback Omnisend'], [dayTwo, 'Readback Sale']]);

  // The same stored data is unreadable to someone outside the client's organization.
  const foreign = await request(OVERVIEW, 'outsider', { c: 'client', from: range.since, to: range.until });
  assert.equal(foreign.errors?.[0]?.extensions?.code, 'FORBIDDEN');
  assert.equal(foreign.data, null);
});
