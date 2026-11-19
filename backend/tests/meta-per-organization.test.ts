import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// One Meta connection per organization: who may use it, which token each read uses.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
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
test('Meta pagination cannot send a bearer token to another origin', async () => {
  const { listMetaAdAccounts } = await import('../src/services/meta-insights.js');
  const hosts: string[] = [];
  globalThis.fetch = async (input, init) => {
    hosts.push(new URL(String(input)).hostname);
    assert.equal(hosts.length, 1);
    assert.equal(init?.redirect, 'error');
    return Response.json({ data: [], paging: { next: 'https://example.invalid/page' } });
  };
  await assert.rejects(listMetaAdAccounts('org-b'), /Unexpected Meta API URL/);
  assert.deepEqual(hosts, ['graph.facebook.com']);
});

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
      const { until } = JSON.parse(url.searchParams.get('time_range')!);
      return Response.json({ data: [{ date_start: until, account_currency: 'USD', spend: '1', impressions: '2' }], paging: {} });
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

test('a manager demoted during Meta verification cannot replace the organization token', async t => {
  const where = { userId_organizationId: { userId: 'owner-b', organizationId: 'org-b' } };
  const original = await storedToken('org-b');
  const verify = t.mock.method(globalThis, 'fetch', async () => {
    await prisma.organizationMembership.update({ where, data: { role: 'ANALYST' } });
    return Response.json({ name: 'Test account' });
  });
  try {
    const result = await request('mutation { connectMeta(accessToken:"replacement") { connected } }', 'owner-b');
    assert.equal(verify.mock.callCount(), 1);
    assert.equal(code(result), 'FORBIDDEN');
    assert.equal(await storedToken('org-b'), original);
  } finally {
    await prisma.organizationMembership.update({ where, data: { role: 'OWNER' } });
  }
});

test('a manager removed during Meta verification cannot create a connection', async t => {
  const where = { userId_organizationId: { userId: 'owner-c', organizationId: 'org-c' } };
  const verify = t.mock.method(globalThis, 'fetch', async () => {
    await prisma.organizationMembership.delete({ where });
    return Response.json({ name: 'Test account' });
  });
  try {
    const result = await request('mutation { connectMeta(accessToken:"first-token") { connected } }', 'owner-c');
    assert.equal(verify.mock.callCount(), 1);
    assert.equal(code(result), 'FORBIDDEN');
    assert.equal(await storedToken('org-c'), null);
  } finally {
    await prisma.organizationMembership.create({ data: { ...where.userId_organizationId, role: 'OWNER' } });
  }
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
