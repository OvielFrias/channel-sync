import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Thresholds, on both sides of the boundary.
//
// The performance rules (MER floor, blended CPA ceiling, MER drop) are evaluated by the dashboard
// from stored totals: this file seeds the rows, runs the real GraphQL query, and asserts that the
// totals the rules compare are exact at each threshold and move the right way just past it. The
// rule evaluation's own boundary cases live beside it in frontend/src/lib/client-health.test.ts.
//
// The break-even ROAS alert is a persisted server-side alert, driven here through the real scheduled
// check over stored orders, Meta rows and a stubbed Shopify inventory read.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'alert-thresholds.db').replaceAll('\\', '/');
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
const { checkBusinessHealthAlerts } = await import('../src/services/business-health-alerts.js');
const { addDays } = await import('../src/services/shopify-daily.js');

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

await prisma.user.create({ data: { id: 'owner', email: 'owner@example.test', passwordHash: 'x' } });
await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
await prisma.organizationMembership.create({ data: { userId: 'owner', organizationId: 'org', role: 'OWNER' } });

const DAY = '2026-09-10';
const money = (value: number) => BigInt(Math.round(value * 1_000_000));

/**
 * A client with one Meta and one Shopify integration, and the exact spend, revenue and order count
 * requested on one day. MER is revenue / spend and blended CPA is spend / orders, so passing
 * (140, 280, 4) yields MER 2 and CPA 35 exactly.
 */
async function seedTotals(id: string, shape: { spend: number; revenue: number; orders: number; previousRevenue?: number }) {
  await prisma.client.create({ data: { id, organizationId: 'org', name: 'Client ' + id, reportingTimezone: 'UTC' } });
  await prisma.integration.createMany({ data: [
    { id: 'meta-' + id, clientId: id, platform: 'meta_ads', sourceAccountId: 'act_' + id, sourceTimezone: 'UTC', currency: 'USD' },
    { id: 'shop-' + id, clientId: id, platform: 'shopify', sourceAccountId: id + '.myshopify.com', sourceTimezone: 'UTC', currency: 'USD' },
  ] });
  const row = (date: string, extra: Record<string, unknown>) => ({
    granularity: 'day', sourceKey: 'day:' + date, attributionKey: 'none', periodStart: new Date(date + 'T00:00:00Z'),
    isMock: false, ...extra,
  });
  const shopify = (date: string, metricKey: string, valueScaled: bigint, scale: number, currency: string) => ({
    integrationId: 'shop-' + id, metricKey, valueScaled, scale, currency,
    unit: scale === 0 ? 'count' : 'money', ...row(date, {}),
  });
  await prisma.metric.createMany({ data: [
    { integrationId: 'meta-' + id, metricKey: 'ad_spend', valueScaled: money(shape.spend), scale: 6,
      unit: 'money', currency: 'USD', ...row(DAY, {}) },
    shopify(DAY, 'net_sales', money(shape.revenue), 6, 'USD'),
    shopify(DAY, 'orders', BigInt(shape.orders), 0, ''),
  ] });
  if (shape.previousRevenue !== undefined) {
    const previous = '2026-09-09';
    await prisma.metric.createMany({ data: [
      { integrationId: 'meta-' + id, metricKey: 'ad_spend', valueScaled: money(shape.spend), scale: 6,
        unit: 'money', currency: 'USD', ...row(previous, {}) },
      shopify(previous, 'net_sales', money(shape.previousRevenue), 6, 'USD'),
    ] });
  }
}

/** The totals the dashboard's rule evaluation compares, straight from the real query. */
async function totalsFor(id: string) {
  const result = await request(`query($c: ID!, $from: String!, $to: String!) {
    clientOverview(clientId: $c, from: $from, to: $to) {
      totals { spend revenue orders mer blendedCpa }
      previousTotals { mer }
    }
  }`, 'owner', { c: id, from: DAY, to: DAY });
  noErrors(result);
  return result.data!.clientOverview as {
    totals: { spend: number; revenue: number; orders: number; mer: number | null; blendedCpa: number | null };
    previousTotals: { mer: number | null };
  };
}

test('MER and CPA arrive at the rules exactly at their thresholds and move the right way past them', async () => {
  // The rules compare with < and >, so a value at the threshold must arrive exactly, not rounded
  // onto the wrong side of it.
  await seedTotals('at', { spend: 140, revenue: 280, orders: 4 });
  const at = await totalsFor('at');
  assert.deepEqual(at.totals, { spend: 140, revenue: 280, orders: 4, mer: 2, blendedCpa: 35 });
  // At the threshold: neither the 2.0x MER floor nor the $35 CPA ceiling is breached.
  assert.equal(at.totals.mer! < 2, false);
  assert.equal(at.totals.blendedCpa! > 35, false);

  // One cent of revenue less: MER is under the floor while CPA is unchanged.
  await seedTotals('mer-under', { spend: 140, revenue: 279.99, orders: 4 });
  const merUnder = await totalsFor('mer-under');
  assert.equal(merUnder.totals.mer, 1.999929);
  assert.equal(merUnder.totals.mer! < 2, true);
  assert.equal(merUnder.totals.blendedCpa, 35);

  // One more currency unit of spend: CPA is over the ceiling while MER stays at the floor.
  await seedTotals('cpa-over', { spend: 141, revenue: 282, orders: 4 });
  const cpaOver = await totalsFor('cpa-over');
  assert.equal(cpaOver.totals.blendedCpa, 35.25);
  assert.equal(cpaOver.totals.blendedCpa! > 35, true);
  assert.equal(cpaOver.totals.mer, 2);
});

test('a MER drop lands exactly on the percentage the rule compares', async () => {
  // Previous MER 2.5 against today's 2.0 is exactly a 20% drop.
  await seedTotals('drop-exact', { spend: 100, revenue: 200, orders: 4, previousRevenue: 250 });
  const exact = await totalsFor('drop-exact');
  assert.equal(exact.totals.mer, 2);
  assert.equal(exact.previousTotals.mer, 2.5);
  assert.equal(((exact.totals.mer! - exact.previousTotals.mer!) / exact.previousTotals.mer!) * 100, -20);

  // A 19.6% drop is under the same threshold.
  await seedTotals('drop-under', { spend: 100, revenue: 201, orders: 4, previousRevenue: 250 });
  const under = await totalsFor('drop-under');
  const change = ((under.totals.mer! - under.previousTotals.mer!) / under.previousTotals.mer!) * 100;
  assert.ok(change > -20 && change < -19);
});

// ---- Persisted break-even ROAS alert ----

const NOW = new Date('2026-11-18T07:30:00.000Z'); // 00:30 in Denver.
const CLOSED_DAY = '2026-11-17';

/**
 * Net sales 1000 with 10 units at unit cost 20, so contribution is 800 and break-even ROAS is
 * 1000 / 800 = 1.25. Spend 200 with the given purchase revenue sets the actual ROAS.
 */
async function seedBreakEven(id: string, metaRevenue: number) {
  await prisma.client.create({ data: { id,
    organizationId: 'org', name: 'Break-even ' + id, reportingTimezone: 'America/Denver' } });
  await prisma.integration.createMany({ data: [
    { id: 'health-shop-' + id, clientId: id, platform: 'shopify', sourceAccountId: id + '.myshopify.com', sourceTimezone: 'UTC' },
    { id: 'health-meta-' + id, clientId: id, platform: 'meta_ads', sourceAccountId: 'act_' + id, sourceTimezone: 'UTC', currency: 'USD' },
  ] });
  await prisma.shopifyCredential.create({ data: {
    integrationId: 'health-shop-' + id, encryptedAccessToken: encryptSecret('test-token') } });
  await prisma.shopifyOrderSync.create({ data: {
    integrationId: 'health-shop-' + id, readAllOrdersGranted: false, backfillComplete: true, historyComplete: false,
    lastSyncCursor: NOW, oldestOrderAt: new Date('2026-10-01T06:00:00Z') } });
  await prisma.shopifyOrder.create({ data: {
    id: id + '-order', shopifyId: id + '-order', integrationId: 'health-shop-' + id, currency: 'USD', test: false,
    createdAt: new Date(CLOSED_DAY + 'T06:00:00Z'), processedAt: new Date(CLOSED_DAY + 'T06:00:00Z'),
    shopifyUpdatedAt: new Date(CLOSED_DAY + 'T06:00:00Z'),
    lines: { create: { id: id + '-line', shopifyId: id + '-line', variantId: 'gid://shopify/ProductVariant/1',
      productId: 'gid://shopify/Product/1', quantity: 10, discountedSubtotal: '1000', isGiftCard: false,
      unitCost: '20', costSource: 'shopify_at_sync' } } } });
  // Meta must cover every day of the compared window or the comparison is reported unavailable, so
  // the other days carry a zero spend and no revenue; only the last day sets the ratio under test.
  const firstDay = addDays('2026-10-19', 0);
  const metaRow = (day: string, metricKey: string, valueScaled: bigint, currency: string) => ({
    integrationId: 'health-meta-' + id, metricKey, granularity: 'day', sourceKey: 'day:' + day,
    attributionKey: metricKey === 'ad_spend' ? 'none' : 'purchase:7d-click:1d-view:impression-time',
    periodStart: new Date(day + 'T00:00:00Z'), valueScaled, scale: 2, unit: 'money', currency, isMock: false,
  });
  const rows: ReturnType<typeof metaRow>[] = [];
  for (let day = firstDay; day < CLOSED_DAY; day = addDays(day, 1)) {
    rows.push(metaRow(day, 'ad_spend', 0n, 'USD'), metaRow(day, 'conversion_value', 0n, 'USD'));
  }
  rows.push(metaRow(CLOSED_DAY, 'ad_spend', 20000n, 'USD'),
    metaRow(CLOSED_DAY, 'conversion_value', BigInt(Math.round(metaRevenue * 100)), 'USD'));
  await prisma.metric.createMany({ data: rows });
}

const stubInventory = () => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.match(String(input), /\.myshopify\.com/);
    assert.match(String(init?.body), /BusinessHealthInventory/);
    return Response.json({ data: { productVariants: { pageInfo: { hasNextPage: false },
      nodes: [{ id: 'gid://shopify/ProductVariant/1', title: 'Default Title', sku: '1', inventoryQuantity: 999,
        product: { id: 'gid://shopify/Product/1', title: 'Coat' },
        inventoryItem: { tracked: true, unitCost: { amount: '20' } } }] } } });
  }) as typeof fetch;
};

const roasAlerts = (clientId: string) => prisma.notification.findMany({
  where: { clientId, metricType: 'business_health', metricKey: 'break_even_roas' }, orderBy: { createdAt: 'asc' },
});
const openRoasAlerts = async (clientId: string) => (await roasAlerts(clientId)).filter(row => row.resolvedAt === null);

test('the break-even ROAS alert opens only below break-even and reopens as a new alert after recovering', async () => {
  stubInventory();
  // Revenue 300 on spend 200 is ROAS 1.5, above the 1.25 break-even.
  await seedBreakEven('be-above', 300);
  await checkBusinessHealthAlerts(NOW, ['be-above']);
  assert.deepEqual(await roasAlerts('be-above'), []);

  // Revenue 250 is ROAS 1.25 exactly: at break-even, not below it, so no alert.
  await seedBreakEven('be-at', 250);
  await checkBusinessHealthAlerts(NOW, ['be-at']);
  assert.deepEqual(await roasAlerts('be-at'), []);

  // Revenue 249.99 is ROAS 1.24995, below break-even.
  await seedBreakEven('be-below', 249.99);
  await checkBusinessHealthAlerts(NOW, ['be-below']);
  const [alert] = await openRoasAlerts('be-below');
  assert.ok(alert, 'a ROAS below break-even opens an alert');
  assert.equal(alert.severity, 'WARNING');
  assert.equal(alert.subjectKey, null);
  assert.equal(alert.thresholdOperator, 'lt');
  assert.match(alert.title, /below break-even ROAS/);
  assert.match(alert.message, /^Meta ROAS is 1\.25× against a 1\.25× break-even ROAS/);

  // Still below on the next run: the same alert is kept, never duplicated.
  await checkBusinessHealthAlerts(NOW, ['be-below']);
  assert.equal((await roasAlerts('be-below')).length, 1);

  // Recovering above break-even resolves it.
  // Only the last day's value changes: the other days stay at zero revenue.
  await prisma.metric.updateMany({ where: {
    integrationId: 'health-meta-be-below', metricKey: 'conversion_value', sourceKey: 'day:' + CLOSED_DAY,
  }, data: { valueScaled: 30000n } });
  await checkBusinessHealthAlerts(NOW, ['be-below']);
  assert.deepEqual(await openRoasAlerts('be-below'), []);
  const resolved = await roasAlerts('be-below');
  assert.equal(resolved.length, 1);
  assert.ok(resolved[0]!.resolvedAt);

  // Crossing again opens a second, distinct alert so the history stays auditable.
  await prisma.metric.updateMany({ where: {
    integrationId: 'health-meta-be-below', metricKey: 'conversion_value', sourceKey: 'day:' + CLOSED_DAY,
  }, data: { valueScaled: 20000n } });
  await checkBusinessHealthAlerts(NOW, ['be-below']);
  const reopened = await roasAlerts('be-below');
  assert.deepEqual(reopened.map(row => [row.dedupeKey, row.resolvedAt === null]), [['break_even_roas', false], ['break_even_roas#2', true]]);
});

test('a disabled ROAS rule opens nothing and closes an alert it had opened', async () => {
  stubInventory();
  await seedBreakEven('disabled', 100);
  await checkBusinessHealthAlerts(NOW, ['disabled']);
  assert.equal((await openRoasAlerts('disabled')).length, 1);

  await prisma.stockAlertRule.create({ data: {
    clientId: 'disabled', type: 'BREAK_EVEN_ROAS', productKey: '', enabled: false } });
  await checkBusinessHealthAlerts(NOW, ['disabled']);
  assert.deepEqual(await openRoasAlerts('disabled'), []);
});

test('a failed Shopify read cannot be read as recovery for the ROAS alert', async () => {
  await seedBreakEven('read-fails', 100);
  stubInventory();
  await checkBusinessHealthAlerts(NOW, ['read-fails']);
  assert.equal((await openRoasAlerts('read-fails')).length, 1);

  globalThis.fetch = (async () => new Response('Unavailable', { status: 503 })) as typeof fetch;
  const totals = await checkBusinessHealthAlerts(NOW, ['read-fails']);
  assert.ok(totals.failed > 0);
  assert.equal((await openRoasAlerts('read-fails')).length, 1);
});
