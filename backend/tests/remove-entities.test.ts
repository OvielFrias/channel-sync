import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// deleteIntegration and deleteClient: who may delete, what goes, and the Shopify token revoke.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'remove-entities.db').replaceAll('\\', '/');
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

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
const realConsoleError = console.error;
after(async () => {
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  await server.stop();
  await prisma.$disconnect();
});

await prisma.organization.create({ data: { id: 'org-other', name: 'Other Agency' } });
await prisma.user.createMany({ data: [
  { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
  { id: 'org-admin', email: 'org-admin@example.test', passwordHash: 'x' },
  { id: 'analyst', email: 'analyst@example.test', passwordHash: 'x' },
  { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
  { id: 'other-owner', email: 'other@example.test', passwordHash: 'x' },
  { id: 'platform', email: 'platform@example.test', passwordHash: 'x', role: 'ADMIN' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner', organizationId: 'org-move-fwd', role: 'OWNER' },
  { userId: 'org-admin', organizationId: 'org-move-fwd', role: 'ADMIN' },
  { userId: 'analyst', organizationId: 'org-move-fwd', role: 'ANALYST' },
  { userId: 'other-owner', organizationId: 'org-other', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', name: 'Acme', reportingTimezone: 'UTC', organizationId: 'org-move-fwd' },
  { id: 'client-b', name: 'Beta', reportingTimezone: 'UTC', organizationId: 'org-move-fwd' },
] });
await prisma.clientMembership.createMany({ data: [
  { userId: 'analyst', clientId: 'client-a' }, { userId: 'analyst', clientId: 'client-b' },
] });
await prisma.metaConnection.create({ data: { organizationId: 'org-move-fwd', encryptedAccessToken: encryptSecret('agency-token'), name: 'Agency' } });

const TOKENS: Record<string, string> = {
  'shop-a': 'shpat_token_a', 'shop-a2': 'shpat_token_a2', 'shop-a3': 'shpat_token_a3', 'shop-b': 'shpat_token_b',
};
const integrations = [
  { id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'store-a.myshopify.com' },
  { id: 'shop-a2', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'store-a2.myshopify.com' },
  { id: 'shop-a3', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'store-a3.myshopify.com' },
  { id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act_a' },
  { id: 'shop-b', clientId: 'client-b', platform: 'shopify', sourceAccountId: 'store-b.myshopify.com' },
  { id: 'meta-b', clientId: 'client-b', platform: 'meta_ads', sourceAccountId: 'act_b' },
];
for (const integration of integrations) {
  await prisma.integration.create({ data: { ...integration, sourceTimezone: 'UTC' } });
  if (TOKENS[integration.id]) {
    await prisma.shopifyCredential.create({ data: {
      integrationId: integration.id, clientId: 'app-' + integration.id,
      encryptedClientSecret: encryptSecret('shpss_secret'), encryptedAccessToken: encryptSecret(TOKENS[integration.id]),
    } });
  }
  await prisma.metric.createMany({ data: ['2026-10-01', '2026-10-02'].map(day => ({
    integrationId: integration.id, metricKey: 'net_sales', granularity: 'day', periodStart: new Date(day + 'T00:00:00Z'),
    sourceKey: 'day:' + day, attributionKey: 'none', valueScaled: 1_000_000n, scale: 6, unit: 'money', isMock: false,
  })) });
}
await prisma.clientNote.createMany({ data: ['client-a', 'client-b'].map(clientId => ({
  clientId, type: 'PROMO' as const, title: 'Sale', body: 'Fall sale', startDate: new Date('2026-10-01T00:00:00Z'), createdBy: 'owner',
})) });

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}
const DELETE_INTEGRATION = 'mutation ($id: ID!) { deleteIntegration(id: $id) }';
const DELETE_CLIENT = 'mutation ($id: ID!, $name: String!) { deleteClient(id: $id, confirmName: $name) }';

// Every row that hangs off a client, so a test can show nothing else changed.
async function snapshot(clientId: string) {
  const integration = { clientId };
  return {
    clients: await prisma.client.count({ where: { id: clientId } }),
    integrations: await prisma.integration.count({ where: integration }),
    metrics: await prisma.metric.count({ where: { integration } }),
    credentials: await prisma.shopifyCredential.count({ where: { integration } }),
    notes: await prisma.clientNote.count({ where: { clientId } }),
    memberships: await prisma.clientMembership.count({ where: { clientId } }),
  };
}

let revokes: { url: string; method?: string; token: string | null }[] = [];
let failingShops = new Set<string>();
let logged: string[] = [];
beforeEach(() => {
  revokes = [];
  failingShops = new Set();
  logged = [];
  console.error = (...args: unknown[]) => { logged.push(args.join(' ')); };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    revokes.push({ url, method: init?.method, token: new Headers(init?.headers).get('X-Shopify-Access-Token') });
    const shop = new URL(url).hostname;
    if (failingShops.has(shop)) return new Response('{"errors":"boom"}', { status: 500 });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
});

test('callers who do not manage the client cannot delete, and missing IDs look the same', async () => {
  const before = await snapshot('client-a');
  for (const userId of ['analyst', 'outsider', 'other-owner', 'platform']) {
    const integration = await request(DELETE_INTEGRATION, userId, { id: 'shop-a' });
    assert.equal(integration.errors?.[0].extensions.code, 'FORBIDDEN', userId);
    const client = await request(DELETE_CLIENT, userId, { id: 'client-a', name: 'Acme' });
    assert.equal(client.errors?.[0].extensions.code, 'FORBIDDEN', userId);
  }
  for (const [query, variables] of [[DELETE_INTEGRATION, { id: 'shop-a' }], [DELETE_CLIENT, { id: 'client-a', name: 'Acme' }]] as const) {
    assert.equal((await request(query, null, variables)).errors?.[0].extensions.code, 'UNAUTHENTICATED');
  }
  const foreign = await request(DELETE_INTEGRATION, 'other-owner', { id: 'shop-a' });
  const missing = await request(DELETE_INTEGRATION, 'other-owner', { id: 'no-such-integration' });
  assert.deepEqual(missing.errors?.[0].message, foreign.errors?.[0].message);
  assert.deepEqual(missing.errors?.[0].extensions, foreign.errors?.[0].extensions);
  const missingClient = await request(DELETE_CLIENT, 'owner', { id: 'no-such-client', name: 'Acme' });
  assert.equal(missingClient.errors?.[0].message, foreign.errors?.[0].message);
  assert.deepEqual(await snapshot('client-a'), before);
  assert.equal(revokes.length, 0);
});

test('deleteClient refuses a confirmation name that does not match exactly', async () => {
  const before = await snapshot('client-a');
  for (const name of ['acme', 'Acme ', 'Beta', '']) {
    const result = await request(DELETE_CLIENT, 'owner', { id: 'client-a', name });
    assert.equal(result.errors?.[0].extensions.code, 'BAD_USER_INPUT', name);
  }
  assert.deepEqual(await snapshot('client-a'), before);
  assert.equal(revokes.length, 0);
});

test('owner deletes a Shopify integration: token revoked, metrics and credential gone', async () => {
  const sibling = await snapshot('client-b');
  assert.equal((await request(DELETE_INTEGRATION, 'owner', { id: 'shop-a' })).data?.deleteIntegration, true);
  assert.deepEqual(revokes, [{
    url: 'https://store-a.myshopify.com/admin/api_permissions/current.json', method: 'DELETE', token: TOKENS['shop-a'],
  }]);
  assert.equal(await prisma.integration.count({ where: { id: 'shop-a' } }), 0);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'shop-a' } }), 0);
  assert.equal(await prisma.shopifyCredential.count({ where: { integrationId: 'shop-a' } }), 0);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'shop-a2' } }), 2);
  assert.deepEqual(await snapshot('client-b'), sibling);
  // Deleting again is indistinguishable from an ID that never existed.
  assert.equal((await request(DELETE_INTEGRATION, 'owner', { id: 'shop-a' })).errors?.[0].extensions.code, 'FORBIDDEN');
});

test('a failed Shopify revoke is logged without the token and still deletes locally', async () => {
  failingShops.add('store-a2.myshopify.com');
  assert.equal((await request(DELETE_INTEGRATION, 'org-admin', { id: 'shop-a2' })).data?.deleteIntegration, true);
  assert.equal(revokes.length, 1);
  assert.equal(await prisma.integration.count({ where: { id: 'shop-a2' } }), 0);
  assert.equal(await prisma.shopifyCredential.count({ where: { integrationId: 'shop-a2' } }), 0);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'shop-a2' } }), 0);
  assert.match(logged.join('\n'), /store-a2\.myshopify\.com/);
  assert.doesNotMatch(logged.join('\n'), /shpat_/);
});

test('removing a Meta integration unlinks it and keeps the shared agency connection', async () => {
  assert.equal((await request(DELETE_INTEGRATION, 'owner', { id: 'meta-a' })).data?.deleteIntegration, true);
  assert.equal(revokes.length, 0);
  assert.equal(await prisma.integration.count({ where: { id: 'meta-a' } }), 0);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'meta-a' } }), 0);
  assert.equal(await prisma.metaConnection.count(), 1);
});

test('deleteClient removes everything tied to the client and nothing of its sibling', async () => {
  const sibling = await snapshot('client-b');
  failingShops.add('store-a3.myshopify.com');
  assert.equal((await request(DELETE_CLIENT, 'owner', { id: 'client-a', name: 'Acme' })).data?.deleteClient, true);
  assert.deepEqual(revokes.map(({ url, token }) => ({ url, token })), [{
    url: 'https://store-a3.myshopify.com/admin/api_permissions/current.json', token: TOKENS['shop-a3'],
  }]);
  assert.deepEqual(await snapshot('client-a'), { clients: 0, integrations: 0, metrics: 0, credentials: 0, notes: 0, memberships: 0 });
  assert.deepEqual(sibling, { clients: 1, integrations: 2, metrics: 4, credentials: 1, notes: 1, memberships: 1 });
  assert.deepEqual(await snapshot('client-b'), sibling);
  assert.equal(await prisma.metaConnection.count(), 1);
  assert.equal(await prisma.user.count({ where: { id: { in: ['owner', 'analyst'] } } }), 2);
});
