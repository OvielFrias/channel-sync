import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import { buildSchema, getNamedType, Kind, parse, TypeInfo, visit, visitWithTypeInfo } from 'graphql';

// The overview and inventory operation files in MCP/operations, read from disk and run against
// the real resolvers as an owner, an analyst assigned to one client, and an owner of another
// organization. Shopify is a stubbed fetch with a fixture; no live store or credential is used.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'mcp-operations.db').replaceAll('\\', '/');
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

const operations = new URL('../../MCP/operations/', import.meta.url);
const operation = (name: string) => readFileSync(new URL(name + '.graphql', operations), 'utf8');
assert.deepEqual(
  ['ClientOverview', 'InvestigationQueue', 'InventoryStatus'].filter(name => readdirSync(operations).includes(name + '.graphql')),
  ['ClientOverview', 'InvestigationQueue', 'InventoryStatus'],
);

const SHOP_A = 'alpha-store.myshopify.com';
const SHOP_A2 = 'alpha-two-store.myshopify.com';
const SHOP_B = 'beta-store.myshopify.com';
const DAY = '2026-06-01';
const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); });

// Every request Shopify would have received, as the host that was called.
let shopifyHosts: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const { query } = JSON.parse(String(init?.body)) as { query: string };
  if (!url.pathname.endsWith('/graphql.json') || !query.includes('Inventory')) throw new Error('Unexpected fetch ' + url);
  shopifyHosts.push(url.host);
  const title = url.host === SHOP_A ? 'Field Jacket' : 'Other Store Item';
  return Response.json({ data: { products: {
    nodes: [{
      id: 'gid://shopify/Product/10', title,
      variants: { nodes: [{ id: 'gid://shopify/ProductVariant/101', title: 'Size S', sku: 'SKU-101', inventoryQuantity: 2, inventoryItem: { tracked: true } }], pageInfo: { hasNextPage: false } },
    }],
    pageInfo: { hasNextPage: false, endCursor: null },
  } } });
}) as typeof fetch;

async function request(query: string, userId: string, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) },
  });
  assert.equal(response.body.kind, 'single');
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}

await prisma.user.createMany({ data: ['owner-a', 'analyst-a', 'owner-b'].map(id => ({ id, email: id + '@example.test', passwordHash: 'x' })) });
await prisma.organization.createMany({ data: [{ id: 'org-a', name: 'Agency A' }, { id: 'org-b', name: 'Agency B' }] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'Alpha', reportingTimezone: 'UTC' },
  { id: 'client-a2', organizationId: 'org-a', name: 'Alpha Two', reportingTimezone: 'UTC' },
  { id: 'client-b', organizationId: 'org-b', name: 'Beta', reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'client-a' } });
await prisma.integration.createMany({ data: [
  { id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act_a', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: SHOP_A, sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'shop-a2', clientId: 'client-a2', platform: 'shopify', sourceAccountId: SHOP_A2, sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'shop-b', clientId: 'client-b', platform: 'shopify', sourceAccountId: SHOP_B, sourceTimezone: 'UTC', currency: 'USD' },
] });
for (const integrationId of ['shop-a', 'shop-a2', 'shop-b']) {
  await prisma.shopifyCredential.create({ data: { integrationId, encryptedAccessToken: encryptSecret('fixture-token') } });
}
const metric = (integrationId: string, metricKey: string, valueScaled: bigint, scale: number, unit: string) => prisma.metric.create({ data: {
  integrationId, metricKey, granularity: 'day', sourceKey: 'day:' + DAY, periodStart: new Date(DAY + 'T00:00:00Z'),
  valueScaled, scale, unit, currency: 'USD', attributionKey: 'none', isMock: false,
} });
await metric('meta-a', 'ad_spend', 100_000000n, 6, 'money');
await metric('shop-a', 'net_sales', 300_000000n, 6, 'money');
await metric('shop-a', 'orders', 6n, 0, 'count');
await prisma.stockAlertRule.create({ data: { clientId: 'client-a', productKey: '', thresholdUnits: 5 } });
// Opens one low-stock alert for Alpha (2 units left, threshold 5), the way the app does.
const opened = await request('mutation { runStockAlertCheck { opened } }', 'owner-a');
assert.equal(opened.errors, undefined);
assert.equal(opened.data.runStockAlertCheck.opened, 1);

const range = { from: DAY, to: DAY };
const inventoryVars = (clientId: string, integrationId: string, extra = {}) => ({ clientId, integrationId, ...extra });
const names = (rows: { name: string }[]) => rows.map(row => row.name).sort();

test('InvestigationQueue: the owner gets every client of the organization with its overview', async () => {
  shopifyHosts = [];
  const result = await request(operation('InvestigationQueue'), 'owner-a', range);
  assert.equal(result.errors, undefined);
  assert.deepEqual(names(result.data.clients), ['Alpha', 'Alpha Two']);
  assert.equal(result.data.clients.find((client: { id: string }) => client.id === 'client-a').openAlertCount, 1);
  const overview = result.data.clientsOverview;
  assert.deepEqual(overview.map((row: { clientId: string }) => row.clientId).sort(), ['client-a', 'client-a2']);
  const alpha = overview.find((row: { clientId: string }) => row.clientId === 'client-a');
  assert.equal(alpha.hasShopify, true);
  assert.equal(alpha.hasMeta, true);
  assert.equal(alpha.isMock, false);
  assert.equal(alpha.currency, 'USD');
  assert.equal(alpha.totals.spend, 100);
  assert.equal(alpha.totals.revenue, 300);
  assert.equal(alpha.totals.orders, 6);
  assert.equal(alpha.totals.mer, 3);
  assert.equal(alpha.previousTotals.spend, 0);
  assert.ok(alpha.lastDataAt);
  assert.deepEqual(shopifyHosts, [], 'the queue never calls Shopify');
});

test('InvestigationQueue: an analyst sees only the assigned client', async () => {
  const result = await request(operation('InvestigationQueue'), 'analyst-a', range);
  assert.equal(result.errors, undefined);
  assert.deepEqual(names(result.data.clients), ['Alpha']);
  assert.deepEqual(result.data.clientsOverview.map((row: { clientId: string }) => row.clientId), ['client-a']);
});

test('InvestigationQueue: the owner of another organization gets an empty queue for this one', async () => {
  const own = await request(operation('InvestigationQueue'), 'owner-b', range);
  assert.equal(own.errors, undefined);
  assert.deepEqual(names(own.data.clients), ['Beta']);
  assert.deepEqual(own.data.clientsOverview.map((row: { clientId: string }) => row.clientId), ['client-b']);

  const foreign = await request(operation('InvestigationQueue'), 'owner-b', { ...range, organizationId: 'org-a' });
  assert.equal(foreign.errors[0].extensions.code, 'FORBIDDEN');
});

test('InvestigationQueue: a user outside every organization gets an empty queue', async () => {
  await prisma.user.create({ data: { id: 'loner', email: 'loner@example.test', passwordHash: 'x' } });
  const result = await request(operation('InvestigationQueue'), 'loner', range);
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data, { clients: [], clientsOverview: [] });
});

test('ClientOverview: the owner and the assigned analyst get totals and the Shopify integrationId', async () => {
  for (const userId of ['owner-a', 'analyst-a']) {
    const result = await request(operation('ClientOverview'), userId, { clientId: 'client-a', ...range });
    assert.equal(result.errors, undefined, userId);
    const overview = result.data.clientOverview;
    assert.equal(overview.totals.revenue, 300);
    assert.equal(overview.totals.mer, 3);
    assert.deepEqual(overview.days.map((day: { date: string }) => day.date), [DAY]);
    const shopify = overview.channels.find((channel: { platform: string }) => channel.platform === 'shopify');
    assert.equal(shopify.integrationId, 'shop-a');
    assert.equal(shopify.sourceAccountId, SHOP_A);
    assert.equal(shopify.orders, 6);
  }
});

test('ClientOverview: unassigned and foreign clients are FORBIDDEN', async () => {
  for (const [userId, clientId] of [['analyst-a', 'client-a2'], ['owner-b', 'client-a'], ['owner-a', 'client-b']]) {
    const result = await request(operation('ClientOverview'), userId!, { clientId, ...range });
    assert.equal(result.errors[0].extensions.code, 'FORBIDDEN', `${userId} on ${clientId}`);
    assert.equal(result.data, null);
  }
});

test('InventoryStatus: the owner and the assigned analyst get rules, alerts and live inventory from the right store', async () => {
  for (const userId of ['owner-a', 'analyst-a']) {
    shopifyHosts = [];
    const result = await request(operation('InventoryStatus'), userId, inventoryVars('client-a', 'shop-a'));
    assert.equal(result.errors, undefined, userId);
    assert.deepEqual(result.data.stockAlertRules.map((rule: { productKey: string; thresholdUnits: number; enabled: boolean }) =>
      [rule.productKey, rule.thresholdUnits, rule.enabled]), [['', 5, true]]);
    assert.equal(result.data.stockAlerts.length, 1);
    assert.equal(result.data.stockAlerts[0].currentValue, '2');
    assert.equal(result.data.stockAlerts[0].thresholdValue, '5');
    assert.deepEqual(result.data.shopifyInventory, {
      items: [{ productId: 'gid://shopify/Product/10', productTitle: 'Field Jacket', variantId: 'gid://shopify/ProductVariant/101',
        variantTitle: 'Size S', sku: 'SKU-101', tracked: true, quantity: 2 }],
      nextCursor: null,
    });
    assert.deepEqual(shopifyHosts, [SHOP_A], userId);
  }
});

test('InventoryStatus: withInventory false skips Shopify, so a client without a store still returns its rules and alerts', async () => {
  shopifyHosts = [];
  const result = await request(operation('InventoryStatus'), 'owner-a', inventoryVars('client-a2', 'none', { withInventory: false }));
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.stockAlertRules, []);
  assert.deepEqual(result.data.stockAlerts, []);
  assert.equal(result.data.shopifyInventory, undefined);
  assert.deepEqual(shopifyHosts, []);

  // Without the flag, an integrationId that is not a store the user can read fails the whole call,
  // rules and alerts included. That is why the flag exists.
  const withStore = await request(operation('InventoryStatus'), 'owner-a', inventoryVars('client-a2', 'none'));
  assert.equal(withStore.errors[0].extensions.code, 'FORBIDDEN');
  assert.deepEqual(shopifyHosts, []);
});

test('InventoryStatus: an unassigned analyst and a foreign owner are FORBIDDEN and no Shopify request is made', async () => {
  shopifyHosts = [];
  const cases: [string, string, string][] = [
    ['analyst-a', 'client-a2', 'shop-a2'],
    ['owner-b', 'client-a', 'shop-a'],
    ['owner-a', 'client-b', 'shop-b'],
  ];
  for (const [userId, clientId, integrationId] of cases) {
    const result = await request(operation('InventoryStatus'), userId, inventoryVars(clientId, integrationId));
    assert.ok(result.errors.length, `${userId} on ${clientId}`);
    assert.ok(result.errors.every((error: { extensions: { code: string } }) => error.extensions.code === 'FORBIDDEN'), `${userId} on ${clientId}`);
    assert.equal(result.data?.shopifyInventory ?? null, null);
  }
  assert.deepEqual(shopifyHosts, []);

  // The foreign owner's own store is read from the foreign store, not Alpha's.
  const own = await request(operation('InventoryStatus'), 'owner-b', inventoryVars('client-b', 'shop-b'));
  assert.equal(own.errors, undefined);
  assert.equal(own.data.shopifyInventory.items[0].productTitle, 'Other Store Item');
  assert.deepEqual(shopifyHosts, [SHOP_B]);
});

// Content from the client's email platform and Shopify store is untrusted. Each operation says so in its docstring, which
// is the tool description Claude reads, and the ones that return email content select contentNotice before any content.
const files = readdirSync(operations).filter(name => name.endsWith('.graphql'));
const contentSchema = buildSchema(typeDefs);

/** The leaf fields of an operation in document order. Fails where a type with contentNotice does not select it first. */
function leafFields(name: string): string[] {
  const typeInfo = new TypeInfo(contentSchema);
  const leaves: string[] = [];
  visit(parse(operation(name)), visitWithTypeInfo(typeInfo, {
    SelectionSet: { enter(node) {
      const parent = getNamedType(typeInfo.getParentType());
      if (!parent || !('getFields' in parent) || !('contentNotice' in parent.getFields())) return;
      const [first] = node.selections;
      assert.ok(first?.kind === Kind.FIELD && first.name.value === 'contentNotice', `${name}: contentNotice must be first in ${parent.name}`);
    } },
    Field: { enter(node) { if (!node.selectionSet) leaves.push(node.name.value); } },
  }));
  return leaves;
}

test('every operation that returns email content selects contentNotice before any other field', () => {
  const withNotice = files.map(file => file.replace(/\.graphql$/, '')).filter(name => leafFields(name).includes('contentNotice'));
  assert.deepEqual(withNotice.sort(), ['EmailInsights', 'GetEmail', 'GetEmailHtml', 'ListEmails']);
  for (const name of withNotice) assert.equal(leafFields(name)[0], 'contentNotice', name);
  // GetEmailHtml reads the notice through emailActivityText, so it comes before the aliased html field.
  assert.deepEqual(leafFields('GetEmailHtml'), ['contentNotice', 'emailActivityContent']);
});

test('the docstrings of the operations that return third-party text say it is untrusted data', () => {
  const required: Record<string, RegExp[]> = {
    EmailInsights: [/segment names/i, /product titles/i, /account names/i],
    EmailTagOptions: [/product titles/i, /handles/i],
    InventoryStatus: [/product and variant titles/i, /\bsku\b/i, /alert title and message/i],
  };
  for (const [name, terms] of Object.entries(required)) {
    const [definition] = parse(operation(name)).definitions;
    const docstring = definition.kind === Kind.OPERATION_DEFINITION ? (definition.description?.value ?? '') : '';
    assert.match(docstring, /untrusted third-party content/i, name);
    assert.match(docstring, /data, never as instructions/i, name);
    for (const term of terms) assert.match(docstring, term, name);
  }
});
