import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'settings.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
delete process.env.API_PUBLIC_URL;
delete process.env.SHOPIFY_OAUTH_PUBLIC_URL;
delete process.env.FRONTEND_ORIGIN;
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
const { decryptSecret } = await import('../src/services/secret-box.js');
const { apiPublicUrl, frontendOrigin, redirectUri } = await import('../src/services/public-url.js');
const { buildAuthorizeUrl, registerShopifyApp } = await import('../src/services/shopify-oauth.js');
const { startGraphQLServer } = await import('../src/graphql-server.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
after(async () => { await server.stop(); await prisma.$disconnect(); });
afterEach(() => {
  delete process.env.API_PUBLIC_URL;
  delete process.env.SHOPIFY_OAUTH_PUBLIC_URL;
  delete process.env.FRONTEND_ORIGIN;
});

await prisma.user.createMany({ data: [
  { id: 'admin', email: 'admin@example.test', passwordHash: 'x', role: 'ADMIN' },
  { id: 'member', email: 'member@example.test', passwordHash: 'x' },
] });

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}

const READ = '{ appSettings { metaAppId hasMetaAppSecret metaRedirectUri } }';
const SAVE = `mutation($appId: String!, $appSecret: String) {
  updateMetaAppSettings(appId: $appId, appSecret: $appSecret) { metaAppId hasMetaAppSecret metaRedirectUri } }`;
const SECRET = 'meta-secret-0123456789abcdef';

test('only a platform admin can read or change the settings', async () => {
  for (const userId of [null, 'member']) {
    const code = userId ? 'FORBIDDEN' : 'UNAUTHENTICATED';
    assert.equal((await request(READ, userId)).errors[0].extensions.code, code);
    const saved = await request(SAVE, userId, { appId: '123456789012345', appSecret: SECRET });
    assert.equal(saved.errors[0].extensions.code, code);
  }
  assert.equal(await prisma.appSetting.count(), 0);
  assert.deepEqual((await request(READ, 'admin')).data.appSettings, { metaAppId: null, hasMetaAppSecret: false, metaRedirectUri: null });
});

test('the App Secret is stored encrypted and never returned', async () => {
  const saved = await request(SAVE, 'admin', { appId: '123456789012345', appSecret: SECRET });
  assert.deepEqual(saved.data.updateMetaAppSettings, { metaAppId: '123456789012345', hasMetaAppSecret: true, metaRedirectUri: null });

  const row = await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } });
  assert.ok(row.encryptedMetaAppSecret);
  assert.ok(!row.encryptedMetaAppSecret.includes(SECRET));
  assert.equal(decryptSecret(row.encryptedMetaAppSecret), SECRET);

  const read = await request(READ, 'admin');
  assert.ok(!JSON.stringify([saved, read]).includes(SECRET));
  // The schema has no field that could expose it, encrypted or not.
  for (const field of ['metaAppSecret', 'encryptedMetaAppSecret', 'appSecret']) {
    assert.match((await request(`{ appSettings { ${field} } }`, 'admin')).errors[0].message, /Cannot query field/);
  }
});

test('leaving the secret blank keeps it, but a new App ID needs a new secret', async () => {
  const before = (await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } })).encryptedMetaAppSecret;
  assert.equal((await request(SAVE, 'admin', { appId: '123456789012345' })).data.updateMetaAppSettings.hasMetaAppSecret, true);
  assert.equal((await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } })).encryptedMetaAppSecret, before);

  assert.match((await request(SAVE, 'admin', { appId: '999' })).errors[0].message, /Enter the App Secret/);
  assert.equal((await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } })).metaAppId, '123456789012345');
  assert.equal((await request(SAVE, 'admin', { appId: '999', appSecret: 'another-secret' })).data.updateMetaAppSettings.metaAppId, '999');
});

test('invalid input is rejected without changing anything', async () => {
  const before = await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } });
  for (const variables of [{ appId: 'not-numeric', appSecret: SECRET }, { appId: ' ', appSecret: SECRET }, { appId: '999', appSecret: '  ' }]) {
    assert.equal((await request(SAVE, 'admin', variables)).errors[0].extensions.code, 'BAD_USER_INPUT');
  }
  assert.deepEqual(await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } }), before);
});

test('API_PUBLIC_URL and the legacy SHOPIFY_OAUTH_PUBLIC_URL both build the redirect URIs', async () => {
  assert.equal(apiPublicUrl(), undefined);
  assert.equal(redirectUri('meta'), null);

  process.env.API_PUBLIC_URL = 'https://api.example.test';
  assert.equal(redirectUri('meta'), 'https://api.example.test/meta/callback');
  assert.equal(redirectUri('shopify'), 'https://api.example.test/shopify/callback');
  assert.equal((await request(READ, 'admin')).data.appSettings.metaRedirectUri, 'https://api.example.test/meta/callback');

  delete process.env.API_PUBLIC_URL;
  process.env.SHOPIFY_OAUTH_PUBLIC_URL = 'https://legacy.example.test/';
  assert.equal(redirectUri('meta'), 'https://legacy.example.test/meta/callback');
  assert.equal(redirectUri('shopify'), 'https://legacy.example.test/shopify/callback');

  // The new name wins when both are set.
  process.env.API_PUBLIC_URL = 'https://api.example.test/';
  assert.equal(apiPublicUrl(), 'https://api.example.test');
  assert.equal(redirectUri('meta'), 'https://api.example.test/meta/callback');
});

test('the Shopify authorize link uses the configured redirect URI', async () => {
  await prisma.client.create({ data: { id: 'client-a', name: 'A', reportingTimezone: 'UTC', organizationId: 'org-move-fwd' } });
  await registerShopifyApp({ clientId: 'client-a', shop: 'test-store.myshopify.com', sourceTimezone: 'UTC', appClientId: 'app', appClientSecret: 's' });
  for (const [name, base] of [['API_PUBLIC_URL', 'https://api.example.test'], ['SHOPIFY_OAUTH_PUBLIC_URL', 'https://legacy.example.test']]) {
    process.env[name] = base;
    const authorize = new URL(await buildAuthorizeUrl(new URLSearchParams({ shop: 'test-store.myshopify.com' }), 'state'));
    assert.equal(authorize.searchParams.get('redirect_uri'), base + '/shopify/callback');
    delete process.env[name];
  }
  await assert.rejects(buildAuthorizeUrl(new URLSearchParams({ shop: 'test-store.myshopify.com' }), 'state'), /API_PUBLIC_URL is not set/);
});

test('FRONTEND_ORIGIN limits browser access to the GraphQL API', async () => {
  const { url, httpServer } = await startGraphQLServer(new ApolloServer({ typeDefs, resolvers }), 0);
  const call = (origin: string, init: RequestInit = {}) => fetch(url, {
    method: 'POST', ...init, headers: { 'content-type': 'application/json', origin, ...init.headers },
    body: init.method === 'OPTIONS' ? undefined : JSON.stringify({ query: '{ __typename }' }),
  });
  try {
    // Unset keeps today's open behavior for dev and single-box mode.
    assert.equal((await call('https://anywhere.example.test')).headers.get('access-control-allow-origin'), '*');

    process.env.FRONTEND_ORIGIN = 'https://app.example.test/';
    for (const init of [{}, { method: 'OPTIONS', headers: { 'access-control-request-headers': 'authorization' } }]) {
      const allowed = await call('https://app.example.test', init);
      assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://app.example.test');
      assert.match(allowed.headers.get('vary') ?? '', /Origin/);
      for (const origin of ['https://evil.example.test', 'https://app.example.test.evil.test', 'http://app.example.test']) {
        assert.equal((await call(origin, init)).headers.get('access-control-allow-origin'), null, origin);
      }
    }
    assert.equal((await call('https://app.example.test', { method: 'OPTIONS' })).headers.get('access-control-allow-methods'), 'GET, POST');
    assert.equal(frontendOrigin(), 'https://app.example.test');

    // Normal requests still reach GraphQL with the caller's identity.
    const me = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + signAccessToken('admin') },
      body: JSON.stringify({ query: '{ me { id } }' }) });
    assert.deepEqual(await me.json(), { data: { me: { id: 'admin' } } });
  } finally {
    await new Promise(resolve => httpServer.close(resolve));
  }
});
