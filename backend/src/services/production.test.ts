import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';
import type { AddressInfo } from 'node:net';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
const databaseUrl = 'file:' + path.join(folder, 'production.db').replaceAll('\\', '/');
const env = { ...process.env, NODE_ENV: 'production', DATABASE_URL: databaseUrl,
  JWT_SECRET: 'production-test-only-not-a-real-secret', CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64') };
function initialize(overrides: Record<string, string> = {}) {
  return spawnSync(process.execPath, ['scripts/production-init.mjs'], { env: { ...env, ...overrides }, encoding: 'utf8' });
}
const initialized = initialize();
assert.equal(initialized.status, 0, initialized.stderr);
const migrated = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env, encoding: 'utf8' });
assert.equal(migrated.status, 0, migrated.stderr);
process.env.NODE_ENV = 'production';
process.env.DATABASE_URL = databaseUrl;
process.env.JWT_SECRET = env.JWT_SECRET;
const { prisma } = await import('../prisma.js');
const { typeDefs } = await import('../schema.js');
const { resolvers } = await import('../resolvers.js');
const { seedDemoEnvironment } = await import('./seed-data.js');
const { signAccessToken } = await import('../auth.js');
const { userIdFromAuthHeader } = await import('../context.js');
const { createShopifyOAuthServer } = await import('../shopify-oauth-server.js');
const server = new ApolloServer({ typeDefs, resolvers });
const { url } = await startStandaloneServer(server, {
  listen: { host: '127.0.0.1', port: 0 },
  context: async ({ req }) => ({ userId: userIdFromAuthHeader(req.headers.authorization) }),
});
after(async () => { await server.stop(); await prisma.$disconnect(); });

test('production startup rejects invalid secrets before creating a database', () => {
  const invalidUrl = 'file:' + path.join(folder, 'invalid-production.db').replaceAll('\\', '/');
  const invalidSettings: Record<string, string>[] = [{ JWT_SECRET: '' }, { JWT_SECRET: 'dev-secret' }, { CREDENTIAL_ENCRYPTION_KEY: '' }];
  for (const settings of invalidSettings) {
    assert.notEqual(initialize({ ...settings, DATABASE_URL: invalidUrl }).status, 0);
    assert.equal(existsSync(path.join(folder, 'invalid-production.db')), false);
  }
  assert.notEqual(initialize({ DATABASE_URL: 'file:relative.db' }).status, 0);
});

test('production startup refuses the MCP dev token bypass', () => {
  const databaseUrl = 'file:' + path.join(folder, 'mcp-dev-token.db').replaceAll('\\', '/');
  const result = initialize({ MCP_DEV_TOKEN: 'local-only-placeholder', DATABASE_URL: databaseUrl });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MCP_DEV_TOKEN is a local development bypass/);
  assert.doesNotMatch(result.stderr, /local-only-placeholder/);
  assert.equal(existsSync(path.join(folder, 'mcp-dev-token.db')), false);
});

test('production startup validates the public URLs', () => {
  const databaseUrl = 'file:' + path.join(folder, 'invalid-urls.db').replaceAll('\\', '/');
  const invalid: Record<string, string>[] = [
    { API_PUBLIC_URL: 'http://api.example.test' }, { API_PUBLIC_URL: 'https://api.example.test/app' }, { API_PUBLIC_URL: 'not a url' },
    { SHOPIFY_OAUTH_PUBLIC_URL: 'http://api.example.test' }, { FRONTEND_ORIGIN: 'https://app.example.test/settings' },
  ];
  const valid: Record<string, string>[] = [
    { API_PUBLIC_URL: 'https://api.example.test' }, { SHOPIFY_OAUTH_PUBLIC_URL: 'https://api.example.test/' },
    { API_PUBLIC_URL: 'https://api.example.test', FRONTEND_ORIGIN: 'https://app.example.test/' },
  ];
  for (const settings of invalid) assert.notEqual(initialize({ ...settings, DATABASE_URL: databaseUrl }).status, 0, JSON.stringify(settings));
  for (const settings of valid) assert.equal(initialize({ ...settings, DATABASE_URL: databaseUrl }).status, 0, JSON.stringify(settings));
});

test('production startup rejects malformed MCP sign-in keys and URLs', () => {
  const databaseUrl = 'file:' + path.join(folder, 'mcp-settings.db').replaceAll('\\', '/');
  const der = (key: KeyObject, type: 'pkcs8' | 'spki') => key.export({ format: 'der', type }).toString('base64');
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const small = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const invalid: Record<string, string>[] = [
    { MCP_OAUTH_SIGNING_KEY: 'not-a-key' }, { MCP_OAUTH_SIGNING_KEY: der(small.privateKey, 'pkcs8') },
    { MCP_OAUTH_SIGNING_KEY: der(ec.privateKey, 'pkcs8') }, { MCP_OAUTH_SIGNING_KEY: der(rsa.publicKey, 'spki') },
    { MCP_OAUTH_PREVIOUS_PUBLIC_KEY: der(small.publicKey, 'spki') },
    { MCP_ISSUER_URL: 'http://api.example.test' }, { MCP_ISSUER_URL: 'https://api.example.test/' },
    { MCP_PUBLIC_URL: 'http://api.example.test/mcp' },
  ];
  for (const settings of invalid) assert.notEqual(initialize({ ...settings, DATABASE_URL: databaseUrl }).status, 0, Object.keys(settings)[0]);
  const valid = initialize({
    DATABASE_URL: databaseUrl, MCP_OAUTH_SIGNING_KEY: der(rsa.privateKey, 'pkcs8'), MCP_OAUTH_PREVIOUS_PUBLIC_KEY: der(rsa.publicKey, 'spki'),
    MCP_ISSUER_URL: 'https://api.example.test', MCP_PUBLIC_URL: 'https://api.example.test/mcp',
  });
  assert.equal(valid.status, 0, valid.stderr);
  // OpenSSL 3.0 `genpkey -outform DER` writes PKCS1 for RSA; production must still start with it.
  const pkcs1 = initialize({
    DATABASE_URL: databaseUrl, MCP_OAUTH_SIGNING_KEY: rsa.privateKey.export({ format: 'der', type: 'pkcs1' }).toString('base64'),
    MCP_ISSUER_URL: 'https://api.example.test', MCP_PUBLIC_URL: 'https://api.example.test/mcp',
  });
  assert.equal(pkcs1.status, 0, pkcs1.stderr);
});

test('production blocks anonymous demo seeding on an empty database', async () => {
  assert.equal(await prisma.user.count(), 0);
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'mutation { seedDemoData }' }) });
  const result = await response.json() as { errors?: { extensions?: { code?: string } }[] };
  assert.equal(result.errors?.[0].extensions?.code, 'FORBIDDEN');
  assert.equal(await prisma.user.count(), 0);
});

test('production startup preserves existing data and enables persistent WAL', async () => {
  await prisma.dataset.create({ data: {
    id: 'persistent-data', name: 'Persist me', dataJson: '[]',
    user: { create: { id: 'persistent-user', email: 'persistent@example.test', passwordHash: 'x' } },
  } });
  const repeated = initialize();
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(await prisma.dataset.count({ where: { id: 'persistent-data' } }), 1);
  const db = createClient({ url: databaseUrl });
  try { assert.equal((await db.execute('PRAGMA journal_mode')).rows[0]?.journal_mode, 'wal'); }
  finally { db.close(); }
});

test('production rejects anonymous and admin demo-seed requests without creating demo identities', async () => {
  await prisma.user.create({ data: { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' } });
  for (const userId of [undefined, 'operator']) {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json',
        ...(userId ? { authorization: 'Bearer ' + signAccessToken(userId) } : {}) },
      body: JSON.stringify({ query: 'mutation { seedDemoData }' }),
    });
    const result = await response.json() as { errors?: { extensions?: { code?: string } }[] };
    assert.equal(result.errors?.[0].extensions?.code, 'FORBIDDEN');
  }
  await assert.rejects(seedDemoEnvironment(), /Demo seeding is disabled/);
  assert.equal(await prisma.user.count({ where: { email: { in: ['admin@example.com', 'user@example.com'] } } }), 0);
  assert.equal(await prisma.client.count(), 0);
});

test('demo seeding fails closed for missing or mistyped deployment mode and anonymous calls', async () => {
  const previousMode = process.env.NODE_ENV, previousFlag = process.env.ALLOW_DEMO_SEED;
  try {
    for (const mode of [undefined, 'prod', 'production']) {
      if (mode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = mode;
      delete process.env.ALLOW_DEMO_SEED;
      await assert.rejects(seedDemoEnvironment(), /Demo seeding is disabled/);
      const result = await server.executeOperation({ query: 'mutation { seedDemoData }' }, { contextValue: { userId: 'operator' } });
      assert.equal(result.body.kind, 'single');
      if (result.body.kind === 'single') assert.equal(result.body.singleResult.errors?.[0].extensions?.code, 'FORBIDDEN');
    }
    process.env.NODE_ENV = 'development';
    process.env.ALLOW_DEMO_SEED = 'true';
    const result = await server.executeOperation({ query: 'mutation { seedDemoData }' }, { contextValue: { userId: null } });
    assert.equal(result.body.kind, 'single');
    if (result.body.kind === 'single') assert.equal(result.body.singleResult.errors?.[0].extensions?.code, 'UNAUTHENTICATED');
    process.env.NODE_ENV = 'production';
    await assert.rejects(seedDemoEnvironment(), /Demo seeding is disabled/);
  } finally {
    if (previousMode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) delete process.env.ALLOW_DEMO_SEED; else process.env.ALLOW_DEMO_SEED = previousFlag;
  }
  assert.equal(await prisma.user.count({ where: { email: 'admin@example.com' } }), 0);
});

test('production healthcheck verifies GraphQL and the migrated database', async () => {
  function check(overrides: Record<string, string> = {}) {
    return new Promise<void>((resolve, reject) => {
      // Keep the parent event loop serving GraphQL while the child probes it.
      const child = spawn(process.execPath, ['scripts/production-healthcheck.mjs'], {
        env: { ...env, PORT: new URL(url).port, API_PUBLIC_URL: '', SHOPIFY_OAUTH_PUBLIC_URL: '', ...overrides },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', data => { stderr += data; });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve() : reject(new Error(stderr)));
    });
  }
  await check();
  await assert.rejects(check({ PORT: '1' }));
  // With a public URL the OAuth callback server must be up too, under either variable name.
  await assert.rejects(check({ API_PUBLIC_URL: 'https://api.example.test', SHOPIFY_OAUTH_PORT: '1' }));
  await assert.rejects(check({ SHOPIFY_OAUTH_PUBLIC_URL: 'https://api.example.test', SHOPIFY_OAUTH_PORT: '1' }));
  await assert.rejects(check({ DATABASE_URL: 'file:' + path.join(folder!, 'unmigrated.db').replaceAll('\\', '/') }));
});

test('OAuth health routes are available without credentials', async () => {
  const oauth = createShopifyOAuthServer();
  await new Promise<void>(resolve => oauth.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${(oauth.address() as AddressInfo).port}`;
    for (const provider of ['shopify', 'meta']) {
      const response = await fetch(`${base}/${provider}/health`);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'ok');
    }
    assert.equal((await fetch(`${base}/other/health`)).status, 404);
  } finally { await new Promise<void>((resolve, reject) => oauth.close(error => error ? reject(error) : resolve())); }
});

test('production backup captures committed WAL data and refuses to overwrite an existing backup', async () => {
  const destination = path.join(folder!, 'backups', 'snapshot.db');
  const backup = () => spawnSync(process.execPath, ['scripts/production-backup.mjs', destination], { env, encoding: 'utf8' });
  const result = backup();
  assert.equal(result.status, 0, result.stderr);
  const snapshot = createClient({ url: 'file:' + destination.replaceAll('\\', '/') });
  try { assert.equal((await snapshot.execute("SELECT name FROM Dataset WHERE id='persistent-data'")).rows[0]?.name, 'Persist me'); }
  finally { snapshot.close(); }
  assert.notEqual(backup().status, 0);
});
