import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// One Meta connection per organization: who may use it, which token each read uses, and the upgrade.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
const MIGRATION = '20261024000000_meta_connection_per_organization';
const migrations = (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort();
const migrationSql = (name: string) => readFile(`prisma/migrations/${name}/migration.sql`, 'utf8');
const dbUrl = (name: string) => 'file:' + path.join(folder, name).replaceAll('\\', '/');

process.env.DATABASE_URL = dbUrl('meta-per-organization.db');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.API_PUBLIC_URL = 'https://api.example.test';
process.env.FRONTEND_ORIGIN = 'https://app.example.test';
const setup = createClient({ url: process.env.DATABASE_URL });
for (const name of migrations) await setup.executeMultiple(await migrationSql(name));
setup.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken, hashToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const { decryptSecret, encryptSecret } = await import('../src/services/secret-box.js');
const { completeMetaOAuth } = await import('../src/services/meta-oauth.js');
const { syncAllIntegrations, syncQueueIdle } = await import('../src/sync-scheduler.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); });

await prisma.organization.createMany({ data: [
  { id: 'org-a', name: 'A' }, { id: 'org-b', name: 'B' }, { id: 'org-c', name: 'C' },
] });
await prisma.user.createMany({ data: [
  { id: 'admin-a', email: 'admin-a@example.test', passwordHash: 'x' },
  { id: 'analyst-a', email: 'analyst-a@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
  { id: 'owner-c', email: 'owner-c@example.test', passwordHash: 'x' },
  { id: 'both', email: 'both@example.test', passwordHash: 'x' },
  // A platform operator gets no Meta access from that role alone.
  { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'admin-a', organizationId: 'org-a', role: 'ADMIN' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
  { userId: 'owner-c', organizationId: 'org-c', role: 'OWNER' },
  { userId: 'both', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'both', organizationId: 'org-b', role: 'ADMIN' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'A', reportingTimezone: 'UTC' },
  { id: 'client-b', organizationId: 'org-b', name: 'B', reportingTimezone: 'UTC' },
  { id: 'client-c', organizationId: 'org-c', name: 'C', reportingTimezone: 'UTC' },
] });
const TOKEN_A = 'token-for-org-a', TOKEN_B = 'token-for-org-b', OAUTH_TOKEN = 'token-from-oauth';
await prisma.metaConnection.create({ data: { organizationId: 'org-b', encryptedAccessToken: encryptSecret(TOKEN_B), name: 'B reader' } });
await prisma.integration.create({ data: {
  id: 'meta-c', clientId: 'client-c', platform: 'meta_ads', sourceAccountId: 'act_3', sourceTimezone: 'UTC', currency: 'USD',
} });

let requests: { path: string; auth: string | null }[] = [];
beforeEach(() => {
  requests = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== 'graph.facebook.com') throw new Error('Unexpected fetch ' + url);
    const auth = new Headers(init?.headers).get('Authorization');
    requests.push({ path: url.pathname, auth });
    if (url.pathname.endsWith('/oauth/access_token')) return Response.json({ access_token: OAUTH_TOKEN, expires_in: 3600 });
    if (url.pathname.endsWith('/me')) return Response.json({ name: 'Reader' });
    if (url.pathname.endsWith('/me/adaccounts')) return Response.json({ data: [], paging: {} });
    if (url.pathname.endsWith('/insights')) {
      return Response.json({ data: [{ date_start: '2026-10-01', account_currency: 'USD', spend: '1', impressions: '2' }], paging: {} });
    }
    return Response.json({ currency: 'USD', timezone_name: 'UTC' });
  }) as typeof fetch;
});

async function request(query: string, userId: string, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}
const link = (clientId: string, adAccountId: string, userId: string) => request(
  'mutation($c: ID!, $a: String!) { linkMetaAdAccount(clientId: $c, adAccountId: $a) { id } }', userId, { c: clientId, a: adAccountId });
const code = (result: { errors?: { extensions?: { code?: string } }[] }) => result.errors?.[0]?.extensions?.code;
const storedToken = async (organizationId: string) => {
  const row = await prisma.metaConnection.findUnique({ where: { organizationId } });
  return row && decryptSecret(row.encryptedAccessToken);
};

test('org A\'s admin cannot link an ad account through org B\'s connection', async () => {
  // Org A has no connection of its own, so nothing is linked and org B's token is never used.
  assert.match((await link('client-a', 'act_1', 'admin-a')).errors[0].message, /Meta is not connected yet/);
  assert.equal(code(await link('client-b', 'act_1', 'admin-a')), 'FORBIDDEN');
  assert.equal(code(await request('{ metaAdAccounts(organizationId:"org-b") { id } }', 'admin-a')), 'FORBIDDEN');
  assert.equal(code(await request('{ metaConnection(organizationId:"org-b") { connected } }', 'admin-a')), 'FORBIDDEN');
  assert.equal(code(await link('client-b', 'act_1', 'operator')), 'FORBIDDEN');
  assert.deepEqual(requests, []);
  assert.equal(await prisma.integration.count({ where: { sourceAccountId: 'act_1' } }), 0);

  // Each organization links through its own token.
  await prisma.metaConnection.create({ data: { organizationId: 'org-a', encryptedAccessToken: encryptSecret(TOKEN_A), name: 'A reader' } });
  assert.equal(code(await link('client-a', 'act_1', 'admin-a')), undefined);
  assert.equal(code(await link('client-b', 'act_2', 'owner-b')), undefined);
  assert.deepEqual(requests, [
    { path: '/v26.0/act_1', auth: 'Bearer ' + TOKEN_A },
    { path: '/v26.0/act_2', auth: 'Bearer ' + TOKEN_B },
  ]);
  const status = await request('{ integrations(clientId:"client-c") { connectionStatus } }', 'owner-c');
  assert.deepEqual(status.data.integrations, [{ connectionStatus: 'not_registered' }]);
  const connected = await request('{ integrations(clientId:"client-a") { connectionStatus } }', 'admin-a');
  assert.deepEqual(connected.data.integrations, [{ connectionStatus: 'connected' }]);
});

test('the sync uses each client\'s own organization connection and skips organizations without one', async () => {
  await syncAllIntegrations();
  const insights = requests.filter(call => call.path.endsWith('/insights'));
  assert.deepEqual(insights.sort((x, y) => x.path.localeCompare(y.path)), [
    { path: '/v26.0/act_1/insights', auth: 'Bearer ' + TOKEN_A },
    { path: '/v26.0/act_2/insights', auth: 'Bearer ' + TOKEN_B },
  ]);
  for (const sourceAccountId of ['act_1', 'act_2']) {
    assert.ok(await prisma.metric.count({ where: { integration: { sourceAccountId }, isMock: false } }) > 0, sourceAccountId);
  }
  assert.equal(await prisma.metric.count({ where: { integrationId: 'meta-c' } }), 0);
});

test('linking an ad account or saving a token starts the first sync of that organization\'s accounts', async () => {
  const insights = () => requests.filter(call => call.path.endsWith('/insights'));
  const previous = process.env.SYNC_SCHEDULE;
  process.env.SYNC_SCHEDULE = '';
  try {
    assert.equal(code(await link('client-a', 'act_4', 'admin-a')), undefined);
    await syncQueueIdle();
    assert.deepEqual(insights(), [{ path: '/v26.0/act_4/insights', auth: 'Bearer ' + TOKEN_A }]);

    requests = [];
    const saved = await request('mutation($t: String!) { connectMeta(accessToken: $t) { connected } }', 'owner-b', { t: TOKEN_B });
    assert.equal(code(saved), undefined);
    await syncQueueIdle();
    assert.deepEqual(insights(), [{ path: '/v26.0/act_2/insights', auth: 'Bearer ' + TOKEN_B }]);
  } finally {
    process.env.SYNC_SCHEDULE = previous;
  }
});

test('an ANALYST cannot connect, reconnect, disconnect or read the connection', async () => {
  for (const query of [
    'mutation { connectMeta(accessToken:"new-token") { connected } }',
    'mutation { startMetaOAuth }',
    'mutation { disconnectMeta }',
    '{ metaConnection { connected } }',
    '{ metaAdAccounts { id } }',
  ]) assert.equal(code(await request(query, 'analyst-a')), 'FORBIDDEN', query);
  assert.deepEqual(requests, []);
  assert.equal(await storedToken('org-a'), TOKEN_A);
  assert.equal(await prisma.metaOAuthState.count(), 0);

  // An ADMIN of the organization reconnects and disconnects only its own connection.
  assert.equal(code(await request('mutation { connectMeta(accessToken:"replaced-token") { connected } }', 'admin-a')), undefined);
  assert.equal(await storedToken('org-a'), 'replaced-token');
  assert.equal((await request('mutation { disconnectMeta }', 'admin-a')).data.disconnectMeta, true);
  assert.equal(await storedToken('org-a'), null);
  assert.equal(await storedToken('org-b'), TOKEN_B);
  assert.deepEqual((await request('{ metaConnection { connected } }', 'admin-a')).data.metaConnection, { connected: false });
});

test('the OAuth state is bound to its organization', async () => {
  await prisma.appSetting.create({ data: { id: 'instance', metaAppId: '123', encryptedMetaAppSecret: encryptSecret('app-secret') } });
  // A manager of two organizations has to say which one to connect.
  assert.equal(code(await request('mutation { startMetaOAuth }', 'both')), 'BAD_USER_INPUT');
  const started = await request('mutation { startMetaOAuth(organizationId:"org-b") }', 'both');
  const state = new URL(started.data.startMetaOAuth).searchParams.get('state')!;
  const row = await prisma.metaOAuthState.findUniqueOrThrow({ where: { stateHash: hashToken(state) } });
  assert.equal(row.organizationId, 'org-b');

  const location = await completeMetaOAuth(new URLSearchParams({ state, code: 'auth-code' }));
  assert.equal(location, 'https://app.example.test/settings/connections?meta=connected');
  assert.equal(await storedToken('org-b'), OAUTH_TOKEN);
  assert.equal(await storedToken('org-a'), null);

  // Managing another organization does not keep a state alive after losing this one.
  const again = new URL((await request('mutation { startMetaOAuth(organizationId:"org-b") }', 'both')).data.startMetaOAuth).searchParams.get('state')!;
  await prisma.organizationMembership.update({
    where: { userId_organizationId: { userId: 'both', organizationId: 'org-b' } }, data: { role: 'ANALYST' },
  });
  const calls = requests.length;
  assert.equal(await completeMetaOAuth(new URLSearchParams({ state: again, code: 'auth-code' })),
    'https://app.example.test/settings/connections?meta=error&reason=state');
  assert.equal(requests.length, calls);
  assert.equal(await storedToken('org-a'), null);
});

// Upgrades a database from just before this migration with an install-wide "agency" row.
async function upgrade(name: string, metaOwners: string[]) {
  const db = createClient({ url: dbUrl(name) });
  for (const migration of migrations.filter(migration => migration < MIGRATION)) await db.executeMultiple(await migrationSql(migration));
  await db.executeMultiple(`
    INSERT INTO "Organization" ("id","name","updatedAt") VALUES ('org-x','X',0),('org-y','Y',0);
    INSERT INTO "User" ("id","email","passwordHash","role") VALUES ('op','op@example.test','x','ADMIN');
    INSERT INTO "Client" ("id","organizationId","name","reportingTimezone","updatedAt") VALUES ('cx','org-x','X','UTC',0),('cy','org-y','Y','UTC',0);
    INSERT INTO "Integration" ("id","clientId","platform","sourceAccountId","sourceTimezone","updatedAt") VALUES ('shop-y','cy','shopify','y.myshopify.com','UTC',0);
    INSERT INTO "MetaConnection" ("id","encryptedAccessToken","name","expiresAt","updatedAt") VALUES ('agency','encrypted-agency-token','Agency',NULL,0);
    INSERT INTO "MetaOAuthState" ("id","stateHash","userId","expiresAt") VALUES ('state','hash','op',9999999999999);
  `);
  for (const [index, client] of metaOwners.entries()) {
    await db.execute({ sql: `INSERT INTO "Integration" ("id","clientId","platform","sourceAccountId","sourceTimezone","updatedAt")
      VALUES (?, ?, 'meta_ads', ?, 'UTC', 0)`, args: ['meta-' + index, client, 'act_' + index] });
  }
  await db.executeMultiple(await migrationSql(MIGRATION));
  const result = {
    connections: (await db.execute('SELECT "organizationId", "encryptedAccessToken", "name" FROM "MetaConnection"')).rows.map(row => ({ ...row })),
    states: (await db.execute('SELECT "id", "organizationId" FROM "MetaOAuthState"')).rows.map(row => ({ ...row })),
    integrations: Number((await db.execute('SELECT COUNT(*) AS n FROM "Integration"')).rows[0].n),
    foreignKeyErrors: (await db.execute('PRAGMA foreign_key_check')).rows.length,
  };
  db.close();
  return result;
}

test('migration moves the agency connection to the one organization that owns the Meta clients', async () => {
  const moved = await upgrade('meta-upgrade-one.db', ['cx', 'cx']);
  assert.deepEqual(moved.connections, [{ organizationId: 'org-x', encryptedAccessToken: 'encrypted-agency-token', name: 'Agency' }]);
  assert.deepEqual(moved.states, [{ id: 'state', organizationId: 'org-x' }]);
  assert.equal(moved.integrations, 3);
  assert.equal(moved.foreignKeyErrors, 0);
});

test('migration drops the agency connection when several or no organizations own Meta clients', async () => {
  for (const [name, owners] of [['meta-upgrade-two.db', ['cx', 'cy']], ['meta-upgrade-none.db', []]] as const) {
    const dropped = await upgrade(name, [...owners]);
    assert.deepEqual(dropped.connections, [], name);
    assert.deepEqual(dropped.states, [], name);
    assert.equal(dropped.integrations, 1 + owners.length, name);
    assert.equal(dropped.foreignKeyErrors, 0, name);
  }
});
