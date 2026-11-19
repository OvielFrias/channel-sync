import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Low-stock alerts: a variant below its threshold opens exactly one alert on the next check,
// stays single while it is still below, is resolved by restocking, and the `clients` query
// reports the open count. Inventory is read live from Shopify and never stored.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'stock-alerts.db').replaceAll('\\', '/');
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
const { checkStockAlerts } = await import('../src/services/stock-alerts.js');

const SHOP = 'stock-store.myshopify.com';
const PRODUCT = 'gid://shopify/Product/10';
const CAPS = 'gid://shopify/Product/20';
const JACKET_SMALL = 'gid://shopify/ProductVariant/101';
const CAP_ONE_SIZE = 'gid://shopify/ProductVariant/201';
const CAP_SOLD_OUT = 'gid://shopify/ProductVariant/202';

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); });

type Variant = { id: string; title: string; sku: string | null; quantity: number | null; tracked?: boolean };
type Product = { id: string; title: string; variants: Variant[] };
// The stock Shopify reports to the stubbed inventory query; each test starts from the same page.
let products: Product[] = [];
let inventoryRequests = 0;
const variant = (id: string, quantity: number | null, tracked = true): Variant =>
  ({ id: 'gid://shopify/ProductVariant/' + id, title: 'Size ' + id, sku: 'SKU-' + id, quantity, tracked });

before(async () => {
  await prisma.user.createMany({ data: [
    { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
    { id: 'analyst', email: 'analyst@example.test', passwordHash: 'x' },
    { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
    { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
    { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' },
  ] });
  await prisma.organization.createMany({ data: [
    { id: 'org-a', name: 'Agency A' },
    { id: 'org-b', name: 'Agency B' },
  ] });
  await prisma.organizationMembership.createMany({ data: [
    { userId: 'owner', organizationId: 'org-a', role: 'OWNER' },
    // An analyst in the organization reads only the clients assigned to them.
    { userId: 'analyst', organizationId: 'org-a', role: 'ANALYST' },
    { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
  ] });
  await prisma.client.createMany({ data: [
    { id: 'client-a', organizationId: 'org-a', name: 'Alpha', reportingTimezone: 'UTC' },
    { id: 'client-a2', organizationId: 'org-a', name: 'Alpha Two', reportingTimezone: 'UTC' },
    { id: 'client-b', organizationId: 'org-b', name: 'Beta', reportingTimezone: 'UTC' },
  ] });
  await prisma.clientMembership.create({ data: { userId: 'analyst', clientId: 'client-a' } });
  // Only client-a has a connected store; the other clients show how the scope behaves.
  const integration = await prisma.integration.create({ data: {
    id: 'shop-a', clientId: 'client-a', platform: 'shopify',
    sourceAccountId: SHOP, sourceTimezone: 'UTC',
  } });
  await prisma.shopifyCredential.create({ data: {
    integrationId: integration.id, encryptedAccessToken: encryptSecret('shpat_token'),
  } });
});

beforeEach(async () => {
  // Each test starts from the same store, one client default rule, and no alert history.
  inventoryRequests = 0;
  products = [{ id: PRODUCT, title: 'Field Jacket', variants: [variant('101', 2), variant('102', 9)] }];
  await prisma.notification.deleteMany({ where: { clientId: 'client-a' } });
  await prisma.stockAlertRule.deleteMany({ where: { clientId: 'client-a' } });
  await prisma.stockAlertRule.create({ data: { clientId: 'client-a', productKey: '', thresholdUnits: 5 } });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/graphql.json')) throw new Error('Unexpected fetch ' + url);
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    const pageInfo = { hasNextPage: false, endCursor: null };
    if (query.includes('BusinessHealthOrders')) {
      return Response.json({ data: { shop: { currencyCode: 'USD' }, orders: { nodes: [], pageInfo } } });
    }
    if (query.includes('BusinessHealthInventory')) {
      inventoryRequests++;
      const nodes = products.flatMap(product => product.variants.map(item => ({
        id: item.id, title: item.title, sku: item.sku, inventoryQuantity: item.quantity,
        inventoryItem: { tracked: item.tracked ?? true, unitCost: null },
        product: { id: product.id, title: product.title },
      })));
      return Response.json({ data: { productVariants: { nodes, pageInfo } } });
    }
    if (!query.includes('Inventory')) throw new Error('Unexpected query ' + query.slice(0, 40));
    inventoryRequests++;
    return Response.json({ data: { products: {
      nodes: products.map(product => ({
        id: product.id,
        title: product.title,
        variants: {
          nodes: product.variants.map(item => ({
            id: item.id, title: item.title, sku: item.sku,
            inventoryQuantity: item.quantity, inventoryItem: { tracked: item.tracked ?? true },
          })),
          pageInfo: { hasNextPage: false },
        },
      })),
      pageInfo: { hasNextPage: false, endCursor: null },
    } } });
  }) as typeof fetch;
});

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}

const RUN = 'mutation { runStockAlertCheck { clientsChecked opened refreshed resolved failed } }';
const RULES = `query($clientId: ID!) { stockAlertRules(clientId: $clientId) {
  id clientId productKey thresholdUnits enabled } }`;
const UPSERT = `mutation($clientId: ID!, $input: StockAlertRuleInput!) {
  upsertStockAlertRule(clientId: $clientId, input: $input) {
    id clientId productKey thresholdUnits enabled } }`;
const ALERTS = `query($filter: NotificationFilter) { notifications(filter: $filter) { edges { node {
  id title message severity metricType metricKey subjectKey currentValue thresholdValue
  thresholdOperator resolvedAt read } } } }`;

const openAlerts = () => prisma.notification.findMany({
  where: { clientId: 'client-a', resolvedAt: null }, orderBy: { subjectKey: 'asc' },
});
const emptyResult = { clientsChecked: 1, opened: 0, refreshed: 0, resolved: 0, failed: 0 };

test('a variant dropping below the threshold opens exactly one alert on the next check', async () => {
  const result = await request(RUN, 'owner');
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.runStockAlertCheck, { ...emptyResult, opened: 1 });

  const alerts = await openAlerts();
  assert.equal(alerts.length, 1);
  const listed = await request(ALERTS, 'owner');
  assert.equal(listed.errors, undefined);
  assert.deepEqual(listed.data.notifications.edges.map((edge: { node: unknown }) => edge.node), [{
    id: alerts[0]!.id,
    title: 'Low stock: Field Jacket — Size 101',
    message: '2 left, below the 5-unit threshold',
    severity: 'WARNING',
    metricType: 'inventory',
    metricKey: 'stock_units',
    subjectKey: JACKET_SMALL,
    currentValue: '2',
    thresholdValue: '5',
    thresholdOperator: 'lt',
    resolvedAt: null,
    read: false,
  }]);
  // The variant at 9 units is above the threshold and stays quiet. Inventory is read live
  // and never written to Metric.
  assert.equal(inventoryRequests, 1);
  assert.equal(await prisma.metric.count(), 0);
});

test('staying below the threshold keeps one alert and follows the stock level', async () => {
  await request(RUN, 'owner');
  const unchanged = await request(RUN, 'owner');
  assert.deepEqual(unchanged.data.runStockAlertCheck, emptyResult);
  assert.equal((await openAlerts()).length, 1);

  // One unit sold: the same alert is updated, never duplicated.
  products[0]!.variants[0]!.quantity = 1;
  const lowered = await request(RUN, 'owner');
  assert.deepEqual(lowered.data.runStockAlertCheck, { ...emptyResult, refreshed: 1 });
  const alerts = await openAlerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.currentValue, 1n);
  assert.equal(alerts[0]!.message, '1 left, below the 5-unit threshold');
  assert.equal(await prisma.notification.count({ where: { clientId: 'client-a' } }), 1);
});

test('restocking resolves the alert, and dropping again opens a new one', async () => {
  await request(RUN, 'owner');
  products[0]!.variants[0]!.quantity = 12;
  const recovered = await request(RUN, 'owner');
  assert.deepEqual(recovered.data.runStockAlertCheck, { ...emptyResult, resolved: 1 });
  assert.deepEqual(await openAlerts(), []);
  const resolved = await prisma.notification.findFirstOrThrow({ where: { clientId: 'client-a' } });
  assert.ok(resolved.resolvedAt);

  // The resolved filter separates history from what is open now.
  const history = await request(ALERTS, 'owner', { filter: { resolved: true } });
  assert.equal(history.errors, undefined);
  assert.deepEqual(history.data.notifications.edges.map((edge: { node: { id: string } }) => edge.node.id), [resolved.id]);
  const openNow = await request(ALERTS, 'owner', { filter: { resolved: false } });
  assert.deepEqual(openNow.data.notifications.edges, []);

  // A later crossing is a new alert, not a reopened one, so the history stays auditable.
  products[0]!.variants[0]!.quantity = 0;
  const crossed = await request(RUN, 'owner');
  assert.deepEqual(crossed.data.runStockAlertCheck, { ...emptyResult, opened: 1 });
  const rows = await prisma.notification.findMany({
    where: { clientId: 'client-a' }, orderBy: { createdAt: 'asc' },
  });
  assert.deepEqual(rows.map(row => [row.dedupeKey, row.resolvedAt == null]),
    [['low_stock:' + JACKET_SMALL, false], ['low_stock:' + JACKET_SMALL + '#2', true]]);
});

test('the clients query returns the open alert count', async () => {
  await request(RUN, 'owner');
  const before = await request('{ clients { id openAlertCount } }', 'owner');
  assert.equal(before.errors, undefined);
  assert.deepEqual(before.data.clients, [
    { id: 'client-a', openAlertCount: 1 },
    { id: 'client-a2', openAlertCount: 0 },
  ]);
  // Resolved alerts are history, not open alerts.
  products[0]!.variants[0]!.quantity = 40;
  await request(RUN, 'owner');
  const restocked = await request('{ clients { id openAlertCount } }', 'owner');
  assert.deepEqual(restocked.data.clients, [
    { id: 'client-a', openAlertCount: 0 },
    { id: 'client-a2', openAlertCount: 0 },
  ]);
});

test('a product override replaces the client threshold for its variants', async () => {
  products.push({ id: CAPS, title: 'Cap', variants: [variant('201', 2), variant('202', 0)] });
  // Both cap variants may sit at 2 units without an alert under the product's own threshold.
  const overridden = await request(UPSERT, 'owner', {
    clientId: 'client-a', input: { productKey: CAPS, thresholdUnits: 2 },
  });
  assert.equal(overridden.errors, undefined);
  assert.equal(overridden.data.upsertStockAlertRule.productKey, CAPS);
  assert.equal(overridden.data.upsertStockAlertRule.thresholdUnits, 2);

  // The manual check covers the caller's own clients, which includes client-a.
  await request(RUN, 'owner');
  // The jacket still uses the 5-unit default; only the sold-out cap is below its 2-unit rule.
  assert.deepEqual((await openAlerts()).map(row => [row.subjectKey, row.thresholdValue]),
    [[JACKET_SMALL, 5n], [CAP_SOLD_OUT, 2n]]);

  // A variant rule is more specific than its product's, and applies to that variant alone.
  await request(UPSERT, 'owner', {
    clientId: 'client-a', input: { productKey: CAP_ONE_SIZE, thresholdUnits: 5 },
  });
  const third = await request(RUN, 'owner');
  assert.deepEqual(third.data.runStockAlertCheck, { ...emptyResult, opened: 1 });
  assert.deepEqual((await openAlerts()).map(row => [row.subjectKey, row.thresholdValue]),
    [[JACKET_SMALL, 5n], [CAP_ONE_SIZE, 5n], [CAP_SOLD_OUT, 2n]]);

  const rules = await request(RULES, 'owner', { clientId: 'client-a' });
  assert.equal(rules.errors, undefined);
  // The client default sorts first, then the overrides by key.
  assert.deepEqual(rules.data.stockAlertRules.map((rule: { productKey: string; thresholdUnits: number }) =>
    [rule.productKey, rule.thresholdUnits]), [['', 5], [CAPS, 2], [CAP_ONE_SIZE, 5]]);
});

test('untracked variants never alert, and a disabled rule opens nothing', async () => {
  products[0]!.variants = [variant('101', null, false), variant('102', 1)];
  await request(UPSERT, 'owner', { clientId: 'client-a', input: { thresholdUnits: 5, enabled: false } });
  // With no enabled rule the client is not even evaluated.
  const disabled = await request(RUN, 'owner');
  assert.deepEqual(disabled.data.runStockAlertCheck, { ...emptyResult, clientsChecked: 0 });
  assert.deepEqual(await openAlerts(), []);
  assert.equal(inventoryRequests, 0);

  await request(UPSERT, 'owner', { clientId: 'client-a', input: { thresholdUnits: 5 } });
  await request(RUN, 'owner');
  // Only the tracked variant at 1 unit; the untracked one has no quantity to compare.
  assert.deepEqual((await openAlerts()).map(row => row.subjectKey), ['gid://shopify/ProductVariant/102']);
});

test('users without access to the client see neither its alerts nor its rules', async () => {
  await request(RUN, 'owner');
  assert.equal((await openAlerts()).length, 1);

  // The analyst assigned to client-a reads its alerts and rules.
  assert.equal((await request(RULES, 'analyst', { clientId: 'client-a' })).errors, undefined);
  const analystAlerts = await request(ALERTS, 'analyst');
  assert.equal(analystAlerts.errors, undefined);
  assert.equal(analystAlerts.data.notifications.edges.length, 1);

  // A user in no organization, and the platform operator without a membership, learn nothing.
  for (const userId of ['outsider', 'operator']) {
    assert.equal((await request(RULES, userId, { clientId: 'client-a' })).errors[0].extensions.code, 'FORBIDDEN');
    const hidden = await request(ALERTS, userId);
    assert.equal(hidden.errors, undefined);
    assert.deepEqual(hidden.data.notifications.edges, []);
    assert.deepEqual((await request('{ clients { id } }', userId)).data.clients, []);
  }
  // Anonymous callers are rejected outright.
  assert.equal((await request(RULES, null, { clientId: 'client-a' })).errors[0].extensions.code, 'UNAUTHENTICATED');
  assert.equal((await request(RUN, null)).errors[0].extensions.code, 'UNAUTHENTICATED');
  assert.equal((await request(ALERTS, null)).errors[0].extensions.code, 'UNAUTHENTICATED');

  // Rules are agency configuration: reading follows client access, writing needs a manager.
  for (const userId of ['analyst', 'outsider']) {
    assert.equal((await request(UPSERT, userId, {
      clientId: 'client-a', input: { thresholdUnits: 9 },
    })).errors[0].extensions.code, 'FORBIDDEN');
    assert.equal((await request(RUN, userId)).errors[0].extensions.code, 'FORBIDDEN');
  }
  // A manager of another organization cannot make the check read client-a's store: their own
  // organization has no connected store, so nothing is fetched.
  await prisma.stockAlertRule.create({ data: { clientId: 'client-b', thresholdUnits: 4 } });
  inventoryRequests = 0;
  const otherAgency = await request(RUN, 'owner-b');
  assert.equal(otherAgency.errors, undefined);
  assert.deepEqual(otherAgency.data.runStockAlertCheck, { ...emptyResult, clientsChecked: 0 });
  assert.equal(inventoryRequests, 0);
  await prisma.stockAlertRule.deleteMany({ where: { clientId: 'client-b' } });
  const rule = await prisma.stockAlertRule.findFirstOrThrow({ where: { clientId: 'client-a', productKey: '' } });
  assert.equal((await request('mutation($id: ID!) { deleteStockAlertRule(id: $id) }', 'analyst', { id: rule.id }))
    .errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await request('mutation($id: ID!) { deleteStockAlertRule(id: $id) }', 'owner', { id: rule.id }))
    .data.deleteStockAlertRule, true);
  // Deleting a rule of another organization's client is indistinguishable from a missing one.
  await prisma.stockAlertRule.deleteMany({ where: { clientId: 'client-b' } });
  const foreign = await prisma.stockAlertRule.create({ data: { clientId: 'client-b', thresholdUnits: 3 } });
  assert.equal((await request('mutation($id: ID!) { deleteStockAlertRule(id: $id) }', 'owner', { id: foreign.id }))
    .errors[0].extensions.code, 'FORBIDDEN');
});

test('open stock alerts are listed for the dashboard cards, scoped like notifications', async () => {
  await request(RUN, 'owner');
  const query = `query($clientId: ID) { stockAlerts(clientId: $clientId) {
    id clientId clientName title message severity subjectKey currentValue thresholdValue resolvedAt } }`;

  const alerts = await request(query, 'owner');
  assert.equal(alerts.errors, undefined);
  assert.deepEqual(alerts.data.stockAlerts.map((alert: Record<string, unknown>) => alert.title),
    ['Low stock: Field Jacket — Size 101']);
  assert.equal(alerts.data.stockAlerts[0].clientName, 'Alpha');
  assert.equal(alerts.data.stockAlerts[0].severity, 'WARNING');
  assert.equal(alerts.data.stockAlerts[0].subjectKey, JACKET_SMALL);
  assert.equal(alerts.data.stockAlerts[0].resolvedAt, null);

  // A client filter narrows the list; another client's id yields nothing but stays readable.
  assert.equal((await request(query, 'owner', { clientId: 'client-a' })).data.stockAlerts.length, 1);
  assert.deepEqual((await request(query, 'owner', { clientId: 'client-a2' })).data.stockAlerts, []);

  // Restocked alerts leave the open list.
  products[0]!.variants[0]!.quantity = 40;
  await request(RUN, 'owner');
  assert.deepEqual((await request(query, 'owner')).data.stockAlerts, []);

  // Users without access to the client see none of it.
  for (const userId of ['analyst', 'outsider', 'operator']) {
    const hidden = await request(query, userId);
    assert.equal(hidden.errors, undefined);
    assert.deepEqual(hidden.data.stockAlerts, []);
  }
  assert.equal((await request(query, null)).errors[0].extensions.code, 'UNAUTHENTICATED');
});

test('an unreadable store leaves its alerts alone instead of resolving them', async () => {
  await request(RUN, 'owner');
  assert.equal((await openAlerts()).length, 1);

  globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch;
  const failed = await request(RUN, 'owner');
  assert.equal(failed.errors, undefined);
  assert.deepEqual(failed.data.runStockAlertCheck, { ...emptyResult, clientsChecked: 0, failed: 1 });
  assert.equal((await openAlerts()).length, 1);
});

test('a threshold outside the allowed range is rejected', async () => {
  for (const thresholdUnits of [-1, 1.5, 1_000_001]) {
    const result = await request(UPSERT, 'owner', { clientId: 'client-a', input: { thresholdUnits } });
    assert.equal(result.errors[0].extensions.code, 'BAD_USER_INPUT');
  }
  // Zero is allowed: it alerts only once the variant is oversold.
  const zero = await request(UPSERT, 'owner', { clientId: 'client-a2', input: { thresholdUnits: 0 } });
  assert.equal(zero.errors, undefined);
  assert.equal(zero.data.upsertStockAlertRule.thresholdUnits, 0);
});

test('the scheduled check runs the stock pass without a signed-in user', async () => {
  const { syncAllIntegrations } = await import('../src/sync-scheduler.js');
  // client-a2 has a rule but no store, so only client-a can be evaluated.
  await syncAllIntegrations();
  assert.ok(inventoryRequests > 0);
  const alerts = await prisma.notification.findMany({ where: { clientId: 'client-a' } });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.metricType, 'inventory');
});

test('the check records when it looked, and reports which clients it could evaluate', async () => {
  const result = await checkStockAlerts(new Date('2026-10-28T02:00:00Z'));
  assert.deepEqual(result, { ...emptyResult, opened: 1 });
  const alert = await prisma.notification.findFirstOrThrow({ where: { clientId: 'client-a' } });
  assert.equal(alert.sourceAt.toISOString(), '2026-10-28T02:00:00.000Z');
});
