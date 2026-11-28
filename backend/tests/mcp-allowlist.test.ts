import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import { buildSchema, isCompositeType, getNamedType, Kind, parse, type GraphQLField } from 'graphql';
import type { Context } from '../src/context.js';

// What a Claude (MCP) token can reach: the plugin from src/mcp-allowlist.ts in front of the real
// resolvers. Shopify is a stubbed fetch with a fixture; no live store or credential is used.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'mcp-allowlist.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { encryptSecret } = await import('../src/services/secret-box.js');
const { mcpAllowlist, MCP_ROOT_FIELDS } = await import('../src/mcp-allowlist.js');

const schema = buildSchema(typeDefs);
const queryFields = schema.getQueryType()!.getFields();
const mutationFields = schema.getMutationType()!.getFields();

const server = new ApolloServer<Context>({ typeDefs, resolvers, plugins: [mcpAllowlist] });
// The same server with a root field nobody has listed, and a type that can nest without end.
const extended = new ApolloServer<Context>({
  typeDefs: [typeDefs, 'extend type Query { addedLater: String } extend type Client { parent: Client }'],
  resolvers, plugins: [mcpAllowlist],
});
await server.start();
await extended.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await extended.stop(); await prisma.$disconnect(); });

let shopifyCalls = 0;
const productTitle = 'Field\u200b Jack\u00adet\u{e007f}';
const variantTitle = 'Size \u202eS';
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const { query } = JSON.parse(String(init?.body)) as { query: string };
  if (!url.pathname.endsWith('/graphql.json')) throw new Error('Unexpected fetch ' + url);
  shopifyCalls++;
  const pageInfo = { hasNextPage: false, endCursor: null };
  if (query.includes('query InventoryVariants')) {
    return Response.json({ data: { productVariants: { nodes: [], pageInfo } } });
  }
  if (query.includes('query TagProducts')) return Response.json({ data: { nodes: [{ id: 'gid://shopify/Product/10' }] } });
  if (query.includes('query Products')) {
    return Response.json({ data: { products: { nodes: [{ id: 'gid://shopify/Product/10', title: productTitle, handle: 'field-jacket' }], pageInfo } } });
  }
  return Response.json({ data: { products: { pageInfo, nodes: [{
    id: 'gid://shopify/Product/10', title: productTitle,
    variants: { nodes: [{ id: 'gid://shopify/ProductVariant/101', title: variantTitle, sku: 'SKU-101', inventoryQuantity: 2, inventoryItem: { tracked: true } }], pageInfo: { hasNextPage: false } },
  }] } } });
}) as typeof fetch;

const DAY = '2026-06-01';
await prisma.user.createMany({ data: ['owner-a', 'analyst-a', 'owner-big'].map(id => ({ id, email: id + '@example.test', passwordHash: 'x' })) });
// A live Claude grant per user: resolvers that run long check it again before answering.
await prisma.oAuthClient.create({ data: { id: 'claude', name: 'Claude', redirectUris: '[]' } });
await prisma.oAuthGrant.createMany({ data: ['owner-a', 'analyst-a', 'owner-big'].map(userId => ({
  id: 'grant-' + userId, userId, clientId: 'claude', scope: 'mcp', expiresAt: new Date(Date.now() + 86_400_000),
})) });
await prisma.organization.createMany({ data: [{ id: 'org-a', name: 'Agency A' }, { id: 'org-big', name: 'Agency Big' }] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-big', organizationId: 'org-big', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'Alpha', reportingTimezone: 'UTC' },
  // A name over the 1 MB answer limit.
  { id: 'client-big', organizationId: 'org-big', name: 'x'.repeat(1_100_000), reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'client-a' } });
await prisma.integration.createMany({ data: [
  { id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'alpha-store.myshopify.com', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'mail-a', clientId: 'client-a', platform: 'klaviyo', sourceAccountId: 'KLV_A', sourceTimezone: 'UTC', currency: 'USD' },
] });
await prisma.shopifyCredential.create({ data: { integrationId: 'shop-a', encryptedAccessToken: encryptSecret('fixture-token') } });
await prisma.stockAlertRule.create({ data: { clientId: 'client-a', productKey: '', thresholdUnits: 5 } });
const email = await prisma.emailActivity.create({ data: {
  integrationId: 'mail-a', kind: 'campaign', sourceId: 'C1', name: 'June Sale', sentAt: new Date(DAY + 'T10:00:00Z'),
  contentHtml: '<div hidden><a href="https://shop.example/products/internal">Hidden promo</a></div>'
    + '<p style="display:none">Hidden preheader</p><p>20% off the fie\ufeffld jacket</p>',
} });

const claude = (userId: string): Context => ({ userId, mcp: { grantId: 'grant-' + userId, clientId: 'claude' } });
const app = (userId: string): Context => ({ userId });

type Result = { status: number | undefined; data?: Record<string, any> | null; errors?: { message: string; extensions: { code: string } }[] };
async function request(query: string, contextValue: Context, options: { variables?: Record<string, unknown>; operationName?: string; on?: ApolloServer<Context> } = {}): Promise<Result> {
  const response = await (options.on ?? server).executeOperation(
    { query, variables: options.variables, operationName: options.operationName }, { contextValue });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return { status: response.http.status, ...JSON.parse(JSON.stringify(response.body.singleResult)) };
}
/** Refused by the plugin: a request error, so no resolver ran and there is no data key at all. */
function assertRefused(result: Result, code: string, label: string) {
  assert.equal(result.errors?.[0]?.extensions.code, code, label + ': ' + JSON.stringify(result.errors?.map(error => error.message)));
  assert.ok(!('data' in result), label + ' returned data');
}

/** A query for one root field that passes validation: required arguments as variables, left unset. */
function probe(kind: 'query' | 'mutation', field: GraphQLField<unknown, unknown>): string {
  const required = field.args.filter(arg => String(arg.type).endsWith('!'));
  const variables = required.length ? `(${required.map(arg => `$${arg.name}: ${arg.type}`).join(', ')})` : '';
  const args = required.length ? `(${required.map(arg => `${arg.name}: $${arg.name}`).join(', ')})` : '';
  return `${kind}${variables} { ${field.name}${args}${isCompositeType(getNamedType(field.type)) ? ' { __typename }' : ''} }`;
}

const operations = new URL('../../MCP/operations/', import.meta.url);
const VARIABLES: Record<string, Record<string, unknown>> = {
  ClientOverview: { clientId: 'client-a', from: DAY, to: DAY },
  EmailInsights: { clientId: 'client-a' },
  EmailTagOptions: { clientId: 'client-a' },
  GetEmail: { activityId: email.id },
  GetEmailHtml: { activityId: email.id },
  InventoryStatus: { clientId: 'client-a', integrationId: 'shop-a' },
  InvestigationQueue: { from: DAY, to: DAY },
  ListClients: {},
  ListEmails: { clientId: 'client-a' },
  TagEmails: { mode: 'SUGGEST', items: [{ activityId: email.id, format: 'designed', intent: 'offer', productIds: ['gid://shopify/Product/10'] }] },
};

test('every tool in MCP/operations runs for a Claude token, and the lists are their root fields plus __typename, me and organizations', async () => {
  const files = readdirSync(operations).filter(name => name.endsWith('.graphql')).map(name => name.replace(/\.graphql$/, ''));
  assert.deepEqual(files.sort(), Object.keys(VARIABLES).sort(), 'add the new operation file to VARIABLES');
  const selected = { query: new Set<string>(), mutation: new Set<string>() };
  for (const name of files) {
    const text = readFileSync(new URL(name + '.graphql', operations), 'utf8');
    for (const definition of parse(text).definitions) {
      assert.equal(definition.kind, Kind.OPERATION_DEFINITION, name);
      if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
      // TagEmails is the one write.
      assert.equal(definition.operation, name === 'TagEmails' ? 'mutation' : 'query', name);
      for (const selection of definition.selectionSet.selections) {
        assert.equal(selection.kind, Kind.FIELD, name);
        if (selection.kind === Kind.FIELD) selected[definition.operation as 'query' | 'mutation'].add(selection.name.value);
      }
    }
    for (const userId of ['owner-a', 'analyst-a']) {
      const result = await request(text, claude(userId), { variables: VARIABLES[name] });
      assert.equal(result.errors, undefined, `${name} as ${userId}: ${JSON.stringify(result.errors?.map(error => error.message))}`);
      assert.ok(Object.values(result.data!).every(value => value !== null), `${name} as ${userId}`);
    }
  }
  assert.deepEqual([...MCP_ROOT_FIELDS.query].sort(), [...selected.query, '__typename', 'me', 'organizations'].sort());
  assert.deepEqual([...MCP_ROOT_FIELDS.mutation], [...selected.mutation]);

  const extras = await request('{ __typename me { id email } organizations { id name myRole } }', claude('analyst-a'));
  assert.deepEqual([extras.errors, extras.data], [undefined, {
    __typename: 'Query', me: { id: 'analyst-a', email: 'analyst-a@example.test' }, organizations: [{ id: 'org-a', name: 'Agency A', myRole: 'ANALYST' }],
  }]);
});

test('TagEmails passes the list for a Claude token and records the user and Claude on the email', async () => {
  const text = readFileSync(new URL('TagEmails.graphql', operations), 'utf8');
  const result = await request(text, claude('analyst-a'), { variables: VARIABLES.TagEmails });
  assert.deepEqual([result.errors, result.data], [undefined, { tagEmailActivities: [{ activityId: email.id, status: 'SAVED', reason: null }] }]);
  const row = await prisma.emailActivity.findUniqueOrThrow({ where: { id: email.id } });
  assert.deepEqual([row.suggestedBy, row.suggestedProductIds, row.taggedByUserId, row.taggedVia, row.reviewedAt],
    ['claude', '["gid://shopify/Product/10"]', 'analyst-a', 'claude', null]);
});

test('GetEmail drops hidden markup and strips invisible characters from visible copy', async () => {
  const query = readFileSync(new URL('GetEmail.graphql', operations), 'utf8');
  const result = await request(query, claude('analyst-a'), { variables: VARIABLES.GetEmail });
  assert.equal(result.errors, undefined);
  const { text, links, productHandles } = result.data!.emailActivityText;
  assert.deepEqual({ text, links, productHandles }, { text: '20% off the field jacket', links: [], productHandles: [] });
});

test('EmailTagOptions and InventoryStatus strip invisible characters from product titles and stored alert text for Claude', async () => {
  const title = `Low stock: ${productTitle} — ${variantTitle}`;
  const message = '2\u2060 left, below the 5-unit threshold\u{e0001}';
  await prisma.notification.create({ data: {
    clientId: 'client-a', organizationId: 'org-a', title, message, severity: 'WARNING',
    metricType: 'inventory', metricKey: 'stock_units', sourceAt: new Date(DAY), dedupeKey: 'stock-fixture',
  } });
  for (const [context, expected] of [
    [claude('analyst-a'), { productTitle: 'Field Jacket', variantTitle: 'Size S', title: 'Low stock: Field Jacket — Size S', message: '2 left, below the 5-unit threshold' }],
    [app('analyst-a'), { productTitle, variantTitle, title, message }],
  ] as const) {
    const options = readFileSync(new URL('EmailTagOptions.graphql', operations), 'utf8');
    const products = await request(options, context, { variables: VARIABLES.EmailTagOptions });
    assert.equal(products.errors, undefined);
    assert.deepEqual(products.data!.clientShopifyProducts, [
      { id: 'gid://shopify/Product/10', title: expected.productTitle, handle: 'field-jacket' },
    ]);
    const status = readFileSync(new URL('InventoryStatus.graphql', operations), 'utf8');
    const inventory = await request(status, context, { variables: VARIABLES.InventoryStatus });
    assert.equal(inventory.errors, undefined);
    const [item] = inventory.data!.shopifyInventory.items;
    const [alert] = inventory.data!.stockAlerts;
    assert.deepEqual([item.productTitle, item.variantTitle, alert.title, alert.message],
      [expected.productTitle, expected.variantTitle, expected.title, expected.message]);
  }
});

test('every entry on the list is a real root field, tagEmailActivities is the only mutation, and no subscriptions', () => {
  for (const name of MCP_ROOT_FIELDS.query) assert.ok(name === '__typename' || name in queryFields, `${name} is not a Query field`);
  for (const name of MCP_ROOT_FIELDS.mutation) assert.ok(name in mutationFields, `${name} is not a Mutation field`);
  assert.deepEqual([...MCP_ROOT_FIELDS.mutation], ['tagEmailActivities']);
  assert.equal(MCP_ROOT_FIELDS.subscription.size, 0);
  assert.equal(schema.getSubscriptionType(), undefined);
});

// One or more named fields per category the allowlist must keep closed. A renamed field fails here
// instead of dropping out of the check.
const REFUSED: Record<string, string[]> = {
  'Meta and Shopify stats': ['metrics', 'metaAdsInsights', 'metaDailyStats', 'metaTodayInsights', 'shopifyOrders', 'shopifyDailyStats'],
  auth: ['login', 'signup', 'signupWithInvite', 'refresh', 'logout'],
  members: ['users', 'organizationMembers', 'organizationInvites', 'setOrganizationMember', 'removeOrganizationMember', 'createOrganizationInvite', 'setClientMembership'],
  integrations: ['integrations', 'allIntegrations', 'createIntegration', 'connectShopifyStore', 'connectEmailPlatform', 'connectMeta', 'deleteIntegration'],
  'app settings and keys': ['appSettings', 'updateMetaAppSettings', 'shopifySetup', 'metaConnection'],
  'alert rules': ['alertRules', 'updateAlertRules'],
  notes: ['clientNotes', 'createClientNote', 'updateClientNote', 'deleteClientNote'],
  expenses: ['clientExpenses', 'addClientExpense', 'endClientExpense', 'replaceClientExpense'],
  'OAuth management': ['oauthAuthorizationRequest', 'connectedApps', 'approveOAuthAuthorization', 'denyOAuthAuthorization', 'revokeConnectedApp'],
  'stock-rule writes': ['upsertStockAlertRule', 'deleteStockAlertRule', 'runStockAlertCheck'],
  // The app's editor; Claude tags through tagEmailActivities only.
  'single email tag edits': ['tagEmailActivity'],
};
// The refusal points at the Meta or Shopify connector for the stats fields and for every meta* field.
const HINT = /ask the Meta or Shopify connector/;
const HINTED = new Set([...REFUSED['Meta and Shopify stats'], 'metaConnection']);

for (const [category, names] of Object.entries(REFUSED)) {
  test(`refused for a Claude token: ${category}`, async () => {
    for (const name of names) {
      const kind = name in queryFields ? 'query' : 'mutation';
      const field = kind === 'query' ? queryFields[name] : mutationFields[name];
      assert.ok(field, `${name} is not in the schema any more`);
      const result = await request(probe(kind, field), claude('owner-a'));
      assertRefused(result, 'FORBIDDEN', name);
      assert.equal(result.status, 403, name);
      assert.match(result.errors![0].message, new RegExp(`^Not available to Claude: ${name}\\.`), name);
      assert.equal(HINT.test(result.errors![0].message), HINTED.has(name), name);
    }
  });
}

test('every Query and Mutation field off the list is refused before its resolver runs', async () => {
  const organizations = await prisma.organization.count();
  let refused = 0;
  for (const [kind, fields] of [['query', queryFields], ['mutation', mutationFields]] as const) {
    for (const field of Object.values(fields)) {
      if (MCP_ROOT_FIELDS[kind].has(field.name)) continue;
      assertRefused(await request(probe(kind, field), claude('owner-a')), 'FORBIDDEN', field.name);
      refused++;
    }
  }
  // Every field that is not on the list. __typename is listed but is not a Query field.
  assert.equal(refused, Object.keys(mutationFields).length - MCP_ROOT_FIELDS.mutation.size
    + Object.keys(queryFields).length - (MCP_ROOT_FIELDS.query.size - 1));
  assertRefused(await request('mutation { __typename }', claude('owner-a')), 'FORBIDDEN', 'mutation __typename');
  assertRefused(await request('mutation { createOrganization(name: "Made by Claude") { id } }', claude('owner-a')), 'FORBIDDEN', 'createOrganization');
  assert.equal(await prisma.organization.count(), organizations);
});

test('a field added to Query later is refused until it is listed', async () => {
  assertRefused(await request('{ addedLater }', claude('owner-a'), { on: extended }), 'FORBIDDEN', 'addedLater');
  assert.deepEqual((await request('{ addedLater }', app('owner-a'), { on: extended })).data, { addedLater: null });
});

test('fragments, aliases, directives and introspection do not get around the list', async () => {
  for (const query of [
    '{ clients: users { id } }',
    '{ me { id } users { id } }',
    '{ me { id } users @skip(if: true) { id } }',
    'query { ...Hidden } fragment Hidden on Query { users { id } }',
    '{ ... on Query { users { id } } }',
    '{ ... { users { id } } }',
    'query { ...A } fragment A on Query { me { id } ...B } fragment B on Query { ... on Query { users { id } } }',
    '{ __schema { queryType { name } } }',
    '{ __type(name: "User") { name } }',
  ]) {
    const result = await request(query, claude('owner-a'));
    assertRefused(result, 'FORBIDDEN', query);
    assert.equal(result.status, 403, query);
  }
  // Only the operation that runs is checked, and a document that does not say which one runs is refused.
  const two = 'query Allowed { me { id } } mutation Refused { logout }';
  assert.equal((await request(two, claude('owner-a'), { operationName: 'Allowed' })).data!.me.id, 'owner-a');
  assertRefused(await request(two, claude('owner-a'), { operationName: 'Refused' }), 'FORBIDDEN', 'operationName Refused');
  assertRefused(await request(two, claude('owner-a')), 'FORBIDDEN', 'no operationName');
});

test('a Claude token gets at most 10 root selections, aliases included', async () => {
  const aliases = (count: number) => Array.from({ length: count }, (_, i) => `a${i}: me { id }`).join(' ');
  assert.equal((await request(`{ ${aliases(10)} }`, claude('owner-a'))).errors, undefined);
  for (const query of [`{ ${aliases(11)} }`, `{ ...Many } fragment Many on Query { ${aliases(11)} }`, `{ ${aliases(5)} ... on Query { ${aliases(6)} } }`]) {
    const result = await request(query, claude('owner-a'));
    assertRefused(result, 'BAD_USER_INPUT', query);
    assert.equal(result.status, 400);
  }
  // Eleven live inventory reads in one request never reach Shopify.
  shopifyCalls = 0;
  const inventory = Array.from({ length: 11 }, (_, i) => `i${i}: shopifyInventory(integrationId: "shop-a") { nextCursor }`).join(' ');
  assertRefused(await request(`{ ${inventory} }`, claude('owner-a')), 'BAD_USER_INPUT', 'inventory aliases');
  assert.equal(shopifyCalls, 0);

  // A fragment spread again adds no fields, so it is counted once, and a document that doubles its
  // spreads 30 levels down is answered without walking a billion of them.
  assert.equal((await request(`{ ...Ten ...Ten } fragment Ten on Query { ${aliases(10)} }`, claude('owner-a'))).errors, undefined);
  const doubling = Array.from({ length: 30 }, (_, i) => `fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`).join(' ');
  const started = Date.now();
  const bomb = await request(`{ ...F0 } ${doubling} fragment F30 on Query { me { id } }`, claude('owner-a'));
  assert.deepEqual([bomb.errors, bomb.data], [undefined, { me: { id: 'owner-a' } }]);
  assert.ok(Date.now() - started < 5000, 'the doubling document took too long');
});

test('a Claude operation permits one full-store inventory scan alongside plain pages', async () => {
  const query = `query ($search: String = "", $stock: InventoryStockFilter) {
    a: shopifyInventory(integrationId: "shop-a", search: $search) { nextCursor }
    ...Inventory
  }
  fragment Inventory on Query {
    b: shopifyInventory(integrationId: "shop-a", stock: $stock) { nextCursor }
    c: shopifyInventory(integrationId: "shop-a") { nextCursor }
  }`;
  shopifyCalls = 0;
  const options = { variables: { stock: 'ALL' } };
  const refused = await request(query, claude('owner-a'), options);
  assertRefused(refused, 'BAD_USER_INPUT', 'full-store inventory aliases');
  assert.match(refused.errors![0].message, /at most one full-store Shopify inventory scan per operation/);
  assert.equal(shopifyCalls, 0);
  assert.equal((await request(query, claude('owner-a'))).errors, undefined);
  assert.equal(shopifyCalls, 3);
  assert.equal((await request(query, app('owner-a'), options)).errors, undefined);

  const byVariant = '{ a: shopifyInventory(integrationId: "shop-a", variantId: "v1") { nextCursor }'
    + ' b: shopifyInventory(integrationId: "shop-a", sort: { key: sku, dir: asc }) { nextCursor } }';
  assertRefused(await request(byVariant, claude('owner-a')), 'BAD_USER_INPUT', 'variant lookup also scans the store');
});

test('aliases cannot take a Claude token over 50 tagged emails in one request', async () => {
  const items = (count: number, from = 0) => Array.from({ length: count }, (_, i) => ({ activityId: 'unknown-' + (from + i), productIds: [] }));
  const literal = (count: number) => `[${items(count).map(item => `{ activityId: "${item.activityId}", productIds: [] }`).join(', ')}]`;
  const two = 'mutation($a: [EmailTagItem!]!, $b: [EmailTagItem!]!) { a: tagEmailActivities(items: $a, mode: SUGGEST) { status } '
    + 'b: tagEmailActivities(items: $b, mode: SUGGEST) { status } }';
  const before = await prisma.emailActivity.findUniqueOrThrow({ where: { id: email.id } });
  const real = { activityId: email.id, format: 'plain-text', intent: 'story', productIds: [] };
  for (const [query, variables] of [
    [two, { a: [real, ...items(25)], b: items(25, 25) }],
    ['mutation($a: [EmailTagItem!]!) { ...T b: tagEmailActivities(items: $a, mode: SUGGEST) { status } } '
      + 'fragment T on Mutation { a: tagEmailActivities(items: $a, mode: SUGGEST) { status } }', { a: [real, ...items(25)] }],
    [`mutation($a: [EmailTagItem!]! = ${literal(26)}) { a: tagEmailActivities(items: $a, mode: SUGGEST) { status } `
      + 'b: tagEmailActivities(items: $a, mode: SUGGEST) { status } }', {}],
    // One item where the list goes counts as one.
    [`mutation { a: tagEmailActivities(items: ${literal(50)}, mode: SUGGEST) { status } `
      + 'b: tagEmailActivities(items: { activityId: "unknown-x", productIds: [] }, mode: SUGGEST) { status } }', {}],
  ] as const) {
    const result = await request(query, claude('owner-a'), { variables });
    assertRefused(result, 'BAD_USER_INPUT', query.slice(0, 80));
    assert.equal(result.status, 400);
    assert.match(result.errors![0].message, /at most 50 emails in one request/);
  }
  assert.deepEqual(await prisma.emailActivity.findUniqueOrThrow({ where: { id: email.id } }), before);
  // 50 across aliases is within the cap.
  const fifty = await request(two, claude('owner-a'), { variables: { a: items(25), b: items(25, 25) } });
  assert.equal(fifty.errors, undefined);
  assert.equal([...fifty.data!.a, ...fifty.data!.b].length, 50);
});

test('invalid GraphQL variables get the normal bad-input response for Claude', async () => {
  const user = claude('analyst-a');
  const tag = readFileSync(new URL('TagEmails.graphql', operations), 'utf8');
  const inventory = readFileSync(new URL('InventoryStatus.graphql', operations), 'utf8');
  const withDefault = 'mutation($items: [EmailTagItem!] = []) { tagEmailActivities(items: $items, mode: SUGGEST) { status } }';
  const nested = 'mutation($id: ID = "default") { tagEmailActivities(items: [{ activityId: $id, productIds: [] }], mode: SUGGEST) { status } }';
  const callsBefore = shopifyCalls;
  const emailBefore = await prisma.emailActivity.findUniqueOrThrow({ where: { id: email.id } });
  for (const [query, variables, message] of [
    [tag, { ...VARIABLES.TagEmails, items: [{ activityId: false, productIds: [] }] }, /^Variable "\$items" got invalid value false at "items\[0\].activityId";/],
    [withDefault, { items: null }, /^Argument "items" of non-null type .* must not be null\.$/],
    [nested, { id: null }, /^Argument "items" has invalid value /],
    [inventory, { ...VARIABLES.InventoryStatus, withInventory: null }, /^Argument "if" of non-null type "Boolean!" must not be null\.$/],
  ] as const) {
    const result = await request(query, user, { variables });
    assert.equal(result.errors?.[0]?.extensions.code, 'BAD_USER_INPUT');
    assert.equal(result.status, 400);
    assert.ok(result.data == null);
    assert.match(result.errors![0].message, message);
  }
  assert.equal(shopifyCalls, callsBefore);
  assert.deepEqual(await prisma.emailActivity.findUniqueOrThrow({ where: { id: email.id } }), emailBefore);
});

test('a Claude token gets at most 6 levels of fields', async () => {
  const nested = (parents: number) => `clients { ${'parent { '.repeat(parents)}id${' }'.repeat(parents)} }`;
  // clients, four parents and id are six levels.
  assert.equal((await request(`{ ${nested(4)} }`, claude('owner-a'), { on: extended })).errors, undefined);
  for (const query of [
    `{ ${nested(5)} }`,
    `{ ...Deep } fragment Deep on Query { ${nested(5)} }`,
    '{ clients { ...One } } fragment One on Client { parent { ...Two } } fragment Two on Client { parent { parent { ...Three } } } fragment Three on Client { parent { parent { id } } }',
  ]) {
    const result = await request(query, claude('owner-a'), { on: extended });
    assertRefused(result, 'BAD_USER_INPUT', query);
    assert.equal(result.status, 400);
  }
});

test('an answer over 1 MB is replaced with an error for a Claude token', async () => {
  const result = await request('{ clients { id name } }', claude('owner-big'));
  assertRefused(result, 'RESPONSE_TOO_LARGE', 'the large answer');
  assert.ok(JSON.stringify(result).length < 1000);
  // Just under the limit goes through.
  await prisma.client.update({ where: { id: 'client-big' }, data: { name: 'x'.repeat(1_000_000) } });
  const under = await request('{ clients { id name } }', claude('owner-big'));
  assert.equal(under.data!.clients[0].name.length, 1_000_000);
  await prisma.client.update({ where: { id: 'client-big' }, data: { name: 'x'.repeat(1_100_000) } });
});

test('app logins are not affected by the list or the limits', async () => {
  const apps = await request('{ connectedApps { id } }', app('owner-a'));
  assert.deepEqual([apps.errors, apps.data], [undefined, { connectedApps: [{ id: 'grant-owner-a' }] }]);
  assert.equal((await request('{ __schema { queryType { name } } }', app('owner-a'))).data!.__schema.queryType.name, 'Query');
  const check = await request('mutation { runStockAlertCheck { opened } }', app('owner-a'));
  assert.equal(check.errors, undefined);
  const aliases = Array.from({ length: 11 }, (_, i) => `a${i}: me { id }`).join(' ');
  assert.equal((await request(`{ ${aliases} }`, app('owner-a'))).errors, undefined);
  const deep = '{ clients { parent { parent { parent { parent { parent { id } } } } } } }';
  assert.equal((await request(deep, app('owner-a'), { on: extended })).errors, undefined);
  assert.equal((await request('{ clients { id name } }', app('owner-big'))).data!.clients[0].name.length, 1_100_000);
});
