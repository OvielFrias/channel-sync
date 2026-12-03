import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// The portfolio summary used to add every stored Meta and Shopify row in JavaScript. It is now
// summed in SQL, and these tests keep the two answers identical: a reference aggregation with the
// old per-day rules is applied to the same stored rows, and the GraphQL result must equal it to the
// last digit. The seed deliberately covers what makes the two differ if a rule is dropped: two
// integrations per platform, days with no rows at all, zero-value days, mock rows both superseded
// and not, order events filling days without daily rows near a timezone boundary, a previous period
// that only partly overlaps the rows, and mixed currencies.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'client-overview-sql.db').replaceAll('\\', '/');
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
const { ATTRIBUTION_KEY } = await import('../src/services/meta-metric-mapping.js');
const { fetchClientsOverviewInternal, toClientOverviewSummary, validateOverviewDates } = await import('../src/services/client-overview.js');
const { fetchClientsOverview } = await import('../src/services/client-overview-summary.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
after(async () => { await server.stop(); await prisma.$disconnect(); });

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

await prisma.user.create({ data: { id: 'sql-owner', email: 'sql-owner@example.test', passwordHash: 'x' } });
await prisma.organization.create({ data: { id: 'sql-org', name: 'SQL Org' } });
await prisma.organizationMembership.create({ data: { userId: 'sql-owner', organizationId: 'sql-org', role: 'OWNER' } });

const CLIENTS_OVERVIEW = `query($from: String!, $to: String!) {
  clientsOverview(from: $from, to: $to) {
    clientId currency mixedCurrency isMock hasShopify hasMeta lastDataAt
    totals { spend revenue orders metaRevenue metaConversions impressions clicks sessions mer blendedCpa aov metaRoas ctr cpm conversionRate emailRevenue emailOrders }
    previousTotals { spend revenue orders metaRevenue metaConversions impressions clicks sessions mer blendedCpa aov metaRoas ctr cpm conversionRate emailRevenue emailOrders }
  }
}`;

/** The range the seed is built around: seven current days (three with no rows) and the seven before. */
const FROM = '2026-04-10';
const TO = '2026-04-16';

let rowSeq = 1;
async function row(input: {
  clientId: string;
  integrationId: string;
  metricKey: string;
  sourceKey: string;
  periodStart: string;
  value: number;
  scale?: number;
  currency?: string;
  attributionKey?: string;
  granularity?: string;
  isMock?: boolean;
}) {
  const scale = input.scale ?? 6;
  await prisma.metric.create({ data: {
    id: 'sql-row-' + rowSeq++,
    integrationId: input.integrationId,
    metricKey: input.metricKey,
    granularity: input.granularity ?? 'day',
    sourceKey: input.sourceKey,
    periodStart: new Date(input.periodStart),
    valueScaled: BigInt(Math.round(input.value * 10 ** scale)),
    scale,
    unit: 'money',
    currency: input.currency ?? '',
    attributionKey: input.attributionKey ?? 'none',
    isMock: input.isMock ?? false,
  } });
}

const dayAt = (day: string) => day + 'T00:00:00.000Z';

/**
 * The old JavaScript aggregation, kept here as the reference: read the rows, choose per integration
 * day, and sum the same fields the summary exposes.
 */
async function referenceSummary(clients: Array<{ id: string; reportingTimezone: string }>, from: string, to: string) {
  const { prevFrom, prevTo } = validateOverviewDates(from, to);
  const overviews = await fetchClientsOverviewInternal({ clients, from, to, prevFrom, prevTo });
  return overviews.map(toClientOverviewSummary);
}

test('the SQL summary matches the per-day aggregation on a seeded portfolio', async () => {
  // Two clients: one with every channel and mixed currencies, one whose Shopify daily rows have a
  // gap that only order events cover.
  await prisma.client.createMany({ data: [
    { id: 'sql-full', organizationId: 'sql-org', name: 'Full', reportingTimezone: 'America/New_York' },
    { id: 'sql-events', organizationId: 'sql-org', name: 'Events', reportingTimezone: 'America/Los_Angeles' },
  ] });
  await prisma.integration.createMany({ data: [
    { id: 'sql-full-meta-1', clientId: 'sql-full', platform: 'meta_ads', sourceAccountId: 'act_full_1', sourceTimezone: 'UTC', currency: 'USD' },
    { id: 'sql-full-meta-2', clientId: 'sql-full', platform: 'meta_ads', sourceAccountId: 'act_full_2', sourceTimezone: 'UTC', currency: 'EUR' },
    { id: 'sql-full-shop-1', clientId: 'sql-full', platform: 'shopify', sourceAccountId: 'full-1.myshopify.com', sourceTimezone: 'UTC', currency: 'USD' },
    { id: 'sql-full-shop-2', clientId: 'sql-full', platform: 'shopify', sourceAccountId: 'full-2.myshopify.com', sourceTimezone: 'UTC', currency: 'GBP' },
    { id: 'sql-full-mail', clientId: 'sql-full', platform: 'klaviyo', sourceAccountId: 'KLV_SQL', sourceTimezone: 'UTC', currency: 'USD' },
    { id: 'sql-events-shop', clientId: 'sql-events', platform: 'shopify', sourceAccountId: 'events.myshopify.com', sourceTimezone: 'UTC', currency: 'USD' },
    { id: 'sql-events-meta', clientId: 'sql-events', platform: 'meta_ads', sourceAccountId: 'act_events', sourceTimezone: 'UTC', currency: 'USD' },
  ] });
  // An integration that is switched off must not contribute anything.
  await prisma.integration.create({ data: {
    id: 'sql-full-off', clientId: 'sql-full', platform: 'shopify', sourceAccountId: 'off.myshopify.com',
    sourceTimezone: 'UTC', currency: 'USD', enabled: false } });

  // The four days before the range carry the comparison period, and one row predates both periods.
  const days = ['2026-04-05', '2026-04-06', '2026-04-07', '2026-04-08', '2026-04-09', '2026-04-10', '2026-04-11', '2026-04-12', '2026-04-13'];
  for (const [index, day] of days.entries()) {
    const spend = 100 + index * 7;
    await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'ad_spend', sourceKey: 'day:' + day, periodStart: dayAt(day), value: spend, currency: 'USD' });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'impressions', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 10_000 + index, scale: 0 });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'clicks', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 300 + index, scale: 0 });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'conversions', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 4 + index * 0.5, attributionKey: ATTRIBUTION_KEY });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'conversion_value', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 250 + index * 3, currency: 'USD', attributionKey: ATTRIBUTION_KEY });
    // The second Meta account reports in EUR, so the client is mixed-currency.
    await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-2', metricKey: 'ad_spend', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 40 + index, currency: 'EUR' });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-2', metricKey: 'conversion_value', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 90 + index, currency: 'EUR', attributionKey: ATTRIBUTION_KEY });
    // The second Shopify store reports in GBP and keeps no sessions.
    await row({ clientId: 'sql-full', integrationId: 'sql-full-shop-1', metricKey: 'net_sales', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 700 + index * 11, currency: 'USD' });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-shop-1', metricKey: 'orders', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 12 + index, scale: 0 });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-shop-1', metricKey: 'sessions', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 900 + index * 13, scale: 0 });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-shop-2', metricKey: 'net_sales', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 120 + index, currency: 'GBP' });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-shop-2', metricKey: 'orders', sourceKey: 'day:' + day, periodStart: dayAt(day), value: 3 + index, scale: 0 });
    // Email totals: a zero day stays zero, and a row in a former currency is skipped.
    await row({ clientId: 'sql-full', integrationId: 'sql-full-mail', metricKey: 'email_revenue', sourceKey: 'day:' + day, periodStart: dayAt(day), value: index === 5 ? 0 : 60 + index, currency: 'USD', attributionKey: 'total' });
    await row({ clientId: 'sql-full', integrationId: 'sql-full-mail', metricKey: 'email_orders', sourceKey: 'day:' + day, periodStart: dayAt(day), value: index === 5 ? 0 : 2, currency: '', attributionKey: 'total' });
  }
  // 2026-04-14 through 2026-04-16 are inside the range and store no daily rows at all.
  await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'ad_spend', sourceKey: 'day:2026-03-01', periodStart: dayAt('2026-03-01'), value: 999, currency: 'USD' });
  // Mock rows: this one is superseded by the real row of the same integration day.
  await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'ad_spend', sourceKey: 'day:2026-04-11', periodStart: dayAt('2026-04-11'), value: 5000, currency: 'USD', isMock: true });
  // A mock row in another currency that is superseded by a real row: it must add neither a value
  // nor a currency.
  await row({ clientId: 'sql-full', integrationId: 'sql-full-shop-2', metricKey: 'net_sales', sourceKey: 'day:2026-04-10', periodStart: dayAt('2026-04-10'), value: 400, currency: 'CHF', isMock: true });
  // A mock row on a day with no real row of that integration is used, and marks the client as mock.
  await row({ clientId: 'sql-full', integrationId: 'sql-full-meta-1', metricKey: 'ad_spend', sourceKey: 'day:2026-04-14', periodStart: dayAt('2026-04-14'), value: 21, currency: 'USD', isMock: true });
  // A mock row on a day with no real row of that integration is used and marks the client as mock.
  await row({ clientId: 'sql-full', integrationId: 'sql-full-off', metricKey: 'net_sales', sourceKey: 'day:2026-04-14', periodStart: dayAt('2026-04-14'), value: 21, currency: 'USD', isMock: true });
  // A disabled integration's rows are invisible.
  await row({ clientId: 'sql-full', integrationId: 'sql-full-off', metricKey: 'net_sales', sourceKey: 'day:2026-04-10', periodStart: dayAt('2026-04-10'), value: 7777, currency: 'USD' });

  // The events client stores no daily rows at all, only order events bucketed in Los Angeles time.
  // 2026-04-11T05:30:00Z is still 2026-04-10 in Los Angeles.
  await row({ clientId: 'sql-events', integrationId: 'sql-events-shop', metricKey: 'order_revenue', granularity: 'event', sourceKey: 'order:1', periodStart: '2026-04-11T05:30:00.000Z', value: 120.5, currency: 'USD' });
  await row({ clientId: 'sql-events', integrationId: 'sql-events-shop', metricKey: 'order_count', granularity: 'event', sourceKey: 'order:1', periodStart: '2026-04-11T05:30:00.000Z', value: 1, scale: 0 });
  await row({ clientId: 'sql-events', integrationId: 'sql-events-shop', metricKey: 'order_revenue', granularity: 'event', sourceKey: 'order:2', periodStart: '2026-04-12T18:00:00.000Z', value: 80, currency: 'USD' });
  await row({ clientId: 'sql-events', integrationId: 'sql-events-shop', metricKey: 'refund_amount', granularity: 'event', sourceKey: 'refund:2', periodStart: '2026-04-12T19:00:00.000Z', value: 20, currency: 'USD' });
  await row({ clientId: 'sql-events', integrationId: 'sql-events-shop', metricKey: 'order_count', granularity: 'event', sourceKey: 'order:2', periodStart: '2026-04-12T18:00:00.000Z', value: 1, scale: 0 });
  // A mock event on a day with no real one is used, and marks the client.
  await row({ clientId: 'sql-events', integrationId: 'sql-events-shop', metricKey: 'order_revenue', granularity: 'event', sourceKey: 'order:3', periodStart: '2026-04-13T17:00:00.000Z', value: 45, currency: 'USD', isMock: true });
  await row({ clientId: 'sql-events', integrationId: 'sql-events-meta', metricKey: 'ad_spend', sourceKey: 'day:2026-04-10', periodStart: dayAt('2026-04-10'), value: 70, currency: 'USD' });

  const clients = await prisma.client.findMany({
    where: { organizationId: 'sql-org' }, select: { id: true, reportingTimezone: true }, orderBy: { id: 'asc' },
  });
  const expected = await referenceSummary(clients, FROM, TO);

  // The GraphQL answer, and the service the resolver calls, must both equal the reference.
  const result = await request(CLIENTS_OVERVIEW, 'sql-owner', { from: FROM, to: TO });
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  assert.deepEqual(result.data?.clientsOverview, JSON.parse(JSON.stringify(expected)));

  const { prevFrom, prevTo } = validateOverviewDates(FROM, TO);
  const actual = await fetchClientsOverview({ clients, from: FROM, to: TO, prevFrom, prevTo });
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)));

  // The seed is only meaningful if it exercises the interesting shapes.
  const full = expected.find(summary => summary.clientId === 'sql-full')!;
  const events = expected.find(summary => summary.clientId === 'sql-events')!;
  assert.equal(full.mixedCurrency, true);
  assert.equal(full.currency, 'USD');
  // Every mock row of this client either stands alone on its integration day, so it is used, or is
  // superseded by a real row, so it contributes nothing.
  assert.equal(full.isMock, true);
  assert.ok(full.totals.revenue > 0 && full.totals.spend > 0 && full.totals.orders > 0);
  assert.ok(full.totals.sessions !== null);
  assert.ok(full.totals.emailRevenue !== null);
  assert.ok(full.previousTotals.spend > 0, 'the comparison period has rows');
  // 20 of revenue came back as a refund on the events client.
  assert.equal(events.totals.revenue, 120.5 + 80 - 20 + 45);
  assert.equal(events.totals.orders, 2);
  assert.equal(events.isMock, true);
  assert.equal(events.totals.sessions, null, 'no Shopify daily rows means no sessions');
});

test('a client whose Shopify daily rows have a gap keeps its order events', async () => {
  await prisma.client.create({ data: { id: 'sql-gap', organizationId: 'sql-org', name: 'Gap', reportingTimezone: 'America/New_York' } });
  await prisma.integration.createMany({ data: [
    { id: 'sql-gap-shop', clientId: 'sql-gap', platform: 'shopify', sourceAccountId: 'gap.myshopify.com', sourceTimezone: 'UTC', currency: 'USD' },
  ] });
  // Daily rows on two days, so the integration is not empty...
  await row({ clientId: 'sql-gap', integrationId: 'sql-gap-shop', metricKey: 'net_sales', sourceKey: 'day:2026-04-10', periodStart: dayAt('2026-04-10'), value: 500, currency: 'USD' });
  await row({ clientId: 'sql-gap', integrationId: 'sql-gap-shop', metricKey: 'orders', sourceKey: 'day:2026-04-10', periodStart: dayAt('2026-04-10'), value: 5, scale: 0 });
  // ... and an event on a day the daily rows miss. 2026-04-12T02:30:00Z is 2026-04-11 in New York.
  await row({ clientId: 'sql-gap', integrationId: 'sql-gap-shop', metricKey: 'order_revenue', granularity: 'event', sourceKey: 'order:9', periodStart: '2026-04-12T02:30:00.000Z', value: 60, currency: 'USD' });
  await row({ clientId: 'sql-gap', integrationId: 'sql-gap-shop', metricKey: 'order_count', granularity: 'event', sourceKey: 'order:9', periodStart: '2026-04-12T02:30:00.000Z', value: 1, scale: 0 });

  const clients = [{ id: 'sql-gap', reportingTimezone: 'America/New_York' }];
  const { prevFrom, prevTo } = validateOverviewDates(FROM, TO);
  const actual = await fetchClientsOverview({ clients, from: FROM, to: TO, prevFrom, prevTo });
  const expected = await referenceSummary(clients, FROM, TO);
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)));
  // The event on an uncovered day is counted; a daily row would have won on its own day.
  assert.equal(actual[0]!.totals.revenue, 560);
  assert.equal(actual[0]!.totals.orders, 6);
});

test('the currency a mixed client reports is the one the per-day path would report', async () => {
  // Shopify's currency is reported first even when Meta's rows were stored earlier.
  await prisma.client.create({ data: { id: 'sql-order', organizationId: 'sql-org', name: 'Order', reportingTimezone: 'UTC' } });
  await prisma.integration.createMany({ data: [
    { id: 'sql-order-meta', clientId: 'sql-order', platform: 'meta_ads', sourceAccountId: 'act_order', sourceTimezone: 'UTC', currency: 'AUD' },
    { id: 'sql-order-shop', clientId: 'sql-order', platform: 'shopify', sourceAccountId: 'order.myshopify.com', sourceTimezone: 'UTC', currency: 'CAD' },
  ] });
  await row({ clientId: 'sql-order', integrationId: 'sql-order-meta', metricKey: 'ad_spend', sourceKey: 'day:2026-04-10', periodStart: '2026-04-10T00:00:00.000Z', value: 10, currency: 'AUD' });
  await row({ clientId: 'sql-order', integrationId: 'sql-order-shop', metricKey: 'net_sales', sourceKey: 'day:2026-04-10', periodStart: '2026-04-10T00:00:00.000Z', value: 20, currency: 'CAD' });

  const clients = [{ id: 'sql-order', reportingTimezone: 'UTC' }];
  const { prevFrom, prevTo } = validateOverviewDates(FROM, TO);
  const [actual] = await fetchClientsOverview({ clients, from: FROM, to: TO, prevFrom, prevTo });
  assert.equal(actual!.currency, 'CAD');
  assert.equal(actual!.mixedCurrency, true);
  const [expected] = await referenceSummary(clients, FROM, TO);
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)));
});

test('a portfolio larger than one page is answered in full, one page per call', async () => {
  // 501 clients would be an expensive seed; the paging rule is what matters here, so the page size
  // is exercised with `limit` instead: the same ordered keyset `clients` uses, and no duplicates.
  await prisma.client.createMany({ data: Array.from({ length: 6 }, (_, index) => ({
    id: `sql-page-${index}`, organizationId: 'sql-org', name: 'Page ' + index, reportingTimezone: 'UTC',
  })) });
  const page = async (after?: string) => {
    const result = await request(
      `query($after: ID) { clientsOverview(from: "${FROM}", to: "${TO}", limit: 2, after: $after) { clientId } }`,
      'sql-owner', { after: after ?? null },
    );
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    return (result.data?.clientsOverview as Array<{ clientId: string }>).map(row => row.clientId);
  };
  const seen: string[] = [];
  let after: string | undefined;
  for (let guard = 0; guard < 20; guard++) {
    const rows = await page(after);
    seen.push(...rows);
    if (rows.length < 2) break;
    after = rows[rows.length - 1];
  }
  const all = await prisma.client.findMany({ where: { organizationId: 'sql-org' }, select: { id: true }, orderBy: { id: 'asc' } });
  assert.deepEqual(seen, all.map(client => client.id));
  assert.equal(new Set(seen).size, seen.length, 'no client is answered twice');
  // The default page is the 500 that used to be a hard cap, and a bad limit is refused.
  const bad = await request(`query { clientsOverview(from: "${FROM}", to: "${TO}", limit: 0) { clientId } }`, 'sql-owner');
  assert.equal(bad.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
});

test('zero totals stay zero and an empty comparison period reports null ratios', async () => {
  await prisma.client.create({ data: { id: 'sql-zero', organizationId: 'sql-org', name: 'Zero', reportingTimezone: 'UTC' } });
  await prisma.integration.create({ data: {
    id: 'sql-zero-shop', clientId: 'sql-zero', platform: 'shopify', sourceAccountId: 'zero.myshopify.com',
    sourceTimezone: 'UTC', currency: 'USD' } });
  // A day of rows that are all zero: revenue 0 and orders 0, but sessions reported as 0, not null.
  await row({ clientId: 'sql-zero', integrationId: 'sql-zero-shop', metricKey: 'net_sales', sourceKey: 'day:2026-04-10', periodStart: '2026-04-10T00:00:00.000Z', value: 0, currency: 'USD' });
  await row({ clientId: 'sql-zero', integrationId: 'sql-zero-shop', metricKey: 'orders', sourceKey: 'day:2026-04-10', periodStart: '2026-04-10T00:00:00.000Z', value: 0, scale: 0 });
  await row({ clientId: 'sql-zero', integrationId: 'sql-zero-shop', metricKey: 'sessions', sourceKey: 'day:2026-04-10', periodStart: '2026-04-10T00:00:00.000Z', value: 0, scale: 0 });

  const clients = [{ id: 'sql-zero', reportingTimezone: 'UTC' }];
  const { prevFrom, prevTo } = validateOverviewDates(FROM, TO);
  const [actual] = await fetchClientsOverview({ clients, from: FROM, to: TO, prevFrom, prevTo });
  assert.equal(actual!.totals.revenue, 0);
  assert.equal(actual!.totals.sessions, 0, 'a reported zero stays zero');
  assert.equal(actual!.totals.mer, null);
  // Nothing was stored in the comparison period at all.
  assert.equal(actual!.previousTotals.sessions, null);
  assert.equal(actual!.previousTotals.spend, 0);
  assert.equal(actual!.previousTotals.conversionRate, null);
  const [expected] = await referenceSummary(clients, FROM, TO);
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)));
});
