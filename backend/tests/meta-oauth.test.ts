import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'meta-oauth.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.API_PUBLIC_URL = 'https://api.example.test';
process.env.FRONTEND_ORIGIN = 'https://app.example.test';
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken, hashToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const { decryptSecret } = await import('../src/services/secret-box.js');
const { createMetaState } = await import('../src/services/meta-oauth.js');
const { createShopifyOAuthServer } = await import('../src/shopify-oauth-server.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
const oauth = createShopifyOAuthServer().listen(0, '127.0.0.1');
await new Promise(resolve => oauth.once('listening', resolve));
const oauthBase = `http://127.0.0.1:${(oauth.address() as AddressInfo).port}`;
after(async () => {
  globalThis.fetch = realFetch;
  await new Promise(resolve => oauth.close(resolve));
  await server.stop();
  await prisma.$disconnect();
});

await prisma.user.createMany({ data: [
  { id: 'admin', email: 'admin@example.test', passwordHash: 'x', role: 'ADMIN' },
  { id: 'member', email: 'member@example.test', passwordHash: 'x' },
] });
// Meta connections belong to an organization; its OWNERs and ADMINs connect it.
await prisma.organizationMembership.createMany({ data: [
  { userId: 'admin', organizationId: 'org-move-fwd', role: 'OWNER' },
  { userId: 'member', organizationId: 'org-move-fwd', role: 'ANALYST' },
] });

async function request(query: string, userId: string | null) {
  const response = await server.executeOperation({ query }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}
const SAVE_APP = 'mutation { updateMetaAppSettings(appId: "123456789012345", appSecret: "app-secret-value") { hasMetaAppSecret } }';
const callback = (params: Record<string, string>) =>
  realFetch(`${oauthBase}/meta/callback?${new URLSearchParams(params)}`, { redirect: 'manual' });
const newState = (now?: number) => createMetaState('admin', 'org-move-fwd', now);
const STATE_ERROR = 'https://app.example.test/settings/connections?meta=error&reason=state';
const storedToken = async () => {
  const row = await prisma.metaConnection.findUnique({ where: { organizationId: 'org-move-fwd' } });
  return row && { ...row, token: decryptSecret(row.encryptedAccessToken) };
};

const SHORT = 'EAA_short_lived_token', LONG = 'EAA_long_lived_token', EXPIRES_IN = 5_184_000;
let graphCalls: Array<{ url: URL; method: string; body: URLSearchParams; auth: string | null }> = [];
let graphFailure: string | null = null;
beforeEach(() => {
  graphCalls = [];
  graphFailure = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== 'graph.facebook.com') throw new Error('Unexpected fetch ' + url);
    const call = { url, method: init?.method ?? 'GET', body: new URLSearchParams(String(init?.body ?? '')), auth: new Headers(init?.headers).get('Authorization') };
    graphCalls.push(call);
    if (graphFailure) return Response.json({ error: { message: graphFailure } }, { status: 400 });
    if (url.pathname.endsWith('/oauth/access_token')) {
      return call.body.get('grant_type') === 'fb_exchange_token'
        ? Response.json({ access_token: LONG, token_type: 'bearer', expires_in: EXPIRES_IN })
        : Response.json({ access_token: SHORT, token_type: 'bearer', expires_in: 3600 });
    }
    if (url.pathname.endsWith('/me')) {
      return call.auth === 'Bearer ' + LONG ? Response.json({ name: 'Agency Admin' }) : Response.json({ error: { message: 'Bad token' } }, { status: 400 });
    }
    throw new Error('Unexpected Graph path ' + url.pathname);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

test('startMetaOAuth is for organization OWNERs and ADMINs and needs the app credentials first', async () => {
  const START = 'mutation { startMetaOAuth }';
  assert.equal((await request(START, null)).errors[0].extensions.code, 'UNAUTHENTICATED');
  assert.equal((await request(START, 'member')).errors[0].extensions.code, 'FORBIDDEN');
  assert.match((await request(START, 'admin')).errors[0].message, /Save the Meta App ID and App Secret/);

  await request(SAVE_APP, 'admin');
  const url = new URL((await request(START, 'admin')).data.startMetaOAuth);
  assert.equal(url.origin + url.pathname, 'https://www.facebook.com/v26.0/dialog/oauth');
  assert.equal(url.searchParams.get('client_id'), '123456789012345');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://api.example.test/meta/callback');
  assert.equal(url.searchParams.get('scope'), 'ads_read,business_management');
  assert.equal(url.searchParams.get('response_type'), 'code');
  const stored = await prisma.metaOAuthState.findUnique({ where: { stateHash: hashToken(url.searchParams.get('state')!) } });
  assert.equal(stored?.userId, 'admin');
  assert.equal(stored?.organizationId, 'org-move-fwd');
  assert.ok(stored!.expiresAt.getTime() - Date.now() <= 10 * 60_000);
  // Only the hash is kept, so a database read does not hand out usable states.
  assert.equal(await prisma.metaOAuthState.count({ where: { stateHash: url.searchParams.get('state')! } }), 0);
  assert.ok(!url.toString().includes('app-secret-value'));
  assert.equal(graphCalls.length, 0);
});

test('an unknown, expired or replayed state is rejected before any Graph call', async () => {
  for (const state of [null, '', 'not-a-state', signAccessToken('admin')]) {
    const response = await callback(state === null ? { code: 'abc' } : { code: 'abc', state });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), STATE_ERROR, String(state));
  }

  // Issued 11 minutes ago, so it expired a minute ago. It is still deleted on use.
  const expired = await newState(Date.now() - 11 * 60_000);
  assert.equal((await callback({ code: 'abc', state: expired })).headers.get('location'), STATE_ERROR);
  assert.equal(await prisma.metaOAuthState.count({ where: { stateHash: hashToken(expired) } }), 0);

  // A manager demoted after starting the flow cannot finish it. Since connections are per
  // organization, demotion means losing OWNER or ADMIN in the organization being connected.
  const demoted = await newState();
  const membership = { userId_organizationId: { userId: 'admin', organizationId: 'org-move-fwd' } };
  await prisma.organizationMembership.update({ where: membership, data: { role: 'ANALYST' } });
  try {
    assert.equal((await callback({ code: 'abc', state: demoted })).headers.get('location'), STATE_ERROR);
  } finally { await prisma.organizationMembership.update({ where: membership, data: { role: 'OWNER' } }); }

  assert.equal(graphCalls.length, 0);
  assert.equal(await storedToken(), null);
});

test('a manager demoted during Meta verification cannot finish the OAuth callback', async t => {
  const started = await request('mutation { startMetaOAuth }', 'admin');
  const state = new URL(started.data.startMetaOAuth).searchParams.get('state')!;
  const where = { userId_organizationId: { userId: 'admin', organizationId: 'org-move-fwd' } };
  const graphFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    if (new URL(String(args[0])).pathname.endsWith('/me')) {
      await prisma.organizationMembership.update({ where, data: { role: 'ANALYST' } });
    }
    return graphFetch(...args);
  });
  try {
    const response = await callback({ code: 'auth-code', state });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), STATE_ERROR);
    assert.deepEqual(graphCalls.map(call => call.url.pathname), [
      '/v26.0/oauth/access_token', '/v26.0/oauth/access_token', '/v26.0/me',
    ]);
    assert.equal(await storedToken(), null);
  } finally {
    await prisma.organizationMembership.update({ where, data: { role: 'OWNER' } });
  }
});

test('a state works once: replaying it, even with a different code, is rejected', async () => {
  const state = await newState();
  assert.equal((await callback({ code: 'admin-code', state })).headers.get('location'),
    'https://app.example.test/settings/connections?meta=connected');
  const first = await storedToken();
  const callsAfterFirst = graphCalls.length;

  const replay = await callback({ code: 'attacker-code', state });
  assert.equal(replay.status, 302);
  assert.equal(replay.headers.get('location'), STATE_ERROR);
  assert.equal(graphCalls.length, callsAfterFirst);
  assert.deepEqual(await storedToken(), first);

  // Two callbacks racing with one state: exactly one gets through.
  const raced = await newState();
  const results = await Promise.all([callback({ code: 'a', state: raced }), callback({ code: 'b', state: raced })]);
  assert.deepEqual(results.map(r => r.headers.get('location')!.endsWith('meta=connected')).sort(), [false, true]);

  await prisma.metaConnection.delete({ where: { organizationId: 'org-move-fwd' } });
});

test('a successful callback stores the long-lived token encrypted, with its expiry', async () => {
  const before = Date.now();
  const response = await callback({ code: 'auth-code', state: await newState() });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://app.example.test/settings/connections?meta=connected');

  const [shortExchange, longExchange, me] = graphCalls;
  assert.equal(shortExchange.method, 'POST');
  assert.equal(shortExchange.url.pathname, '/v26.0/oauth/access_token');
  assert.deepEqual(Object.fromEntries(shortExchange.body), {
    client_id: '123456789012345', client_secret: 'app-secret-value', redirect_uri: 'https://api.example.test/meta/callback', code: 'auth-code',
  });
  assert.deepEqual(Object.fromEntries(longExchange.body), {
    grant_type: 'fb_exchange_token', client_id: '123456789012345', client_secret: 'app-secret-value', fb_exchange_token: SHORT,
  });
  // Secrets and tokens travel in request bodies and headers, never in a URL.
  for (const call of graphCalls) assert.equal(call.url.search.includes('secret') || call.url.search.includes(SHORT) || call.url.search.includes(LONG), false);
  assert.equal(me.auth, 'Bearer ' + LONG);

  const row = await storedToken();
  assert.ok(row);
  assert.equal(row.token, LONG);
  assert.ok(!row.encryptedAccessToken.includes(LONG));
  assert.equal(row.name, 'Agency Admin');
  assert.ok(row.expiresAt);
  assert.ok(Math.abs(row.expiresAt.getTime() - (before + EXPIRES_IN * 1000)) < 5000);

  const status = (await request('{ metaConnection { connected name expiresAt } }', 'admin')).data.metaConnection;
  assert.deepEqual(status, { connected: true, name: 'Agency Admin', expiresAt: row.expiresAt.toISOString() });
  assert.ok(!JSON.stringify(await request('{ metaConnection { connected name expiresAt } }', 'admin')).includes(LONG));
});

test('a Graph error redirects with an error flag and leaves the stored connection alone', async () => {
  const kept = await storedToken();
  graphFailure = 'Error validating verification code SECRET-DETAIL';
  const response = await callback({ code: 'bad-code', state: await newState() });
  assert.equal(response.status, 302);
  const location = response.headers.get('location')!;
  assert.equal(location, 'https://app.example.test/settings/connections?meta=error&reason=exchange');
  assert.ok(!location.includes('SECRET-DETAIL'));
  assert.deepEqual(await storedToken(), kept);

  await prisma.metaConnection.delete({ where: { organizationId: 'org-move-fwd' } });
  assert.equal((await callback({ code: 'bad-code', state: await newState() })).headers.get('location'),
    'https://app.example.test/settings/connections?meta=error&reason=exchange');
  assert.equal(await storedToken(), null);
});

test('declining the Facebook dialog redirects with an error flag and calls nothing', async () => {
  for (const params of [{ error: 'access_denied', error_reason: 'user_denied' }, {}]) {
    const response = await callback({ ...params, state: await newState() });
    assert.equal(response.headers.get('location'), 'https://app.example.test/settings/connections?meta=error&reason=denied');
  }
  assert.equal(graphCalls.length, 0);
  assert.equal(await storedToken(), null);
});

test('the callback falls back to the API origin when FRONTEND_ORIGIN is unset', async () => {
  delete process.env.FRONTEND_ORIGIN;
  try {
    const response = await callback({ code: 'auth-code', state: await newState() });
    assert.equal(response.headers.get('location'), 'https://api.example.test/settings/connections?meta=connected');
  } finally { process.env.FRONTEND_ORIGIN = 'https://app.example.test'; }
});

test('pasting a system user token still works and clears any expiry', async () => {
  assert.ok((await storedToken())?.expiresAt);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/v26.0/me');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer EAA_system_user');
    return Response.json({ name: 'System User' });
  }) as typeof fetch;
  const result = await request('mutation { connectMeta(accessToken: "EAA_system_user") { connected name expiresAt } }', 'admin');
  assert.deepEqual(result.data.connectMeta, { connected: true, name: 'System User', expiresAt: null });
  const row = await storedToken();
  assert.equal(row?.token, 'EAA_system_user');
  assert.equal(row?.expiresAt, null);
});
