import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Klaviyo and Omnisend connections: who may connect, how the key is checked and stored, and removal.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'email-connections.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const setup = createClient({ url: process.env.DATABASE_URL });
for (const name of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await setup.executeMultiple(await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'));
}
setup.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const { decryptSecret } = await import('../src/services/secret-box.js');
const { KLAVIYO_REVISION } = await import('../src/services/email-platforms.js');

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); });

await prisma.organization.createMany({ data: [{ id: 'org-a', name: 'A' }, { id: 'org-b', name: 'B' }] });
await prisma.user.createMany({ data: [
  { id: 'owner-a', email: 'owner-a@example.test', passwordHash: 'x' },
  { id: 'admin-a', email: 'admin-a@example.test', passwordHash: 'x' },
  { id: 'analyst-a', email: 'analyst-a@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
  // A platform operator gets no client access from that role alone.
  { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'admin-a', organizationId: 'org-a', role: 'ADMIN' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'A', reportingTimezone: 'UTC' },
  { id: 'client-a2', organizationId: 'org-a', name: 'A2', reportingTimezone: 'UTC' },
  { id: 'client-b', organizationId: 'org-b', name: 'B', reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'client-a' } });

// Each key maps to one provider account; anything else is rejected the way the provider would.
const KLAVIYO_KEYS: Record<string, string> = { pk_test_alpha: 'KLV_A', pk_test_alpha_rotated: 'KLV_A', pk_test_beta: 'KLV_B' };
const OMNISEND_KEYS: Record<string, string> = { 'omni-test-key': 'brand-1' };
let requests: { url: string; headers: Headers }[] = [];
let klaviyoDown = false;
beforeEach(() => {
  requests = [];
  klaviyoDown = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    requests.push({ url: url.href, headers });
    if (url.href === 'https://a.klaviyo.com/api/accounts') {
      if (klaviyoDown) throw new TypeError('fetch failed');
      const key = headers.get('Authorization')?.replace('Klaviyo-API-Key ', '') ?? '';
      const id = KLAVIYO_KEYS[key];
      if (!id) return Response.json({ errors: [{ status: 401 }] }, { status: 401 });
      return Response.json({ data: [{ type: 'account', id, attributes: {
        timezone: 'America/Denver', preferred_currency: 'USD', contact_information: { organization_name: 'Brand ' + id },
      } }] });
    }
    if (url.href === 'https://api.omnisend.com/v5/brands/current') {
      const id = OMNISEND_KEYS[headers.get('X-API-KEY') ?? ''];
      if (!id) return Response.json({ error: 'Forbidden' }, { status: 403 });
      return Response.json({ brandID: id, name: 'Omni Brand', timezone: 'Not/AZone', currency: 'EUR', platform: 'shopify' });
    }
    throw new Error('Unexpected fetch ' + url);
  }) as typeof fetch;
});

async function request(query: string, userId: string, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}
const connect = (clientId: string, platform: string, apiKey: string, userId: string) => request(
  `mutation($c: ID!, $p: String!, $k: String!) { connectEmailPlatform(clientId: $c, platform: $p, apiKey: $k) {
    id platform sourceAccountId sourceTimezone connectionStatus accountName } }`,
  userId, { c: clientId, p: platform, k: apiKey });
const code = (result: { errors?: { extensions?: { code?: string } }[] }) => result.errors?.[0]?.extensions?.code;
const storedKey = async (platform: string, sourceAccountId: string) => {
  const row = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform, sourceAccountId } }, include: { emailCredential: true },
  });
  return row?.emailCredential;
};

test('an owner connects Klaviyo: the key is checked, stored encrypted, and never returned', async () => {
  const result = await connect('client-a', 'klaviyo', ' pk_test_alpha ', 'owner-a');
  assert.equal(result.errors, undefined);
  assert.deepEqual({ ...result.data.connectEmailPlatform, id: undefined }, {
    id: undefined, platform: 'klaviyo', sourceAccountId: 'KLV_A', sourceTimezone: 'America/Denver',
    connectionStatus: 'connected', accountName: 'Brand KLV_A',
  });
  assert.equal(JSON.stringify(result).includes('pk_test_alpha'), false);

  // The key goes only in the header, with a pinned API revision.
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.includes('pk_test'), false);
  assert.equal(requests[0].headers.get('Authorization'), 'Klaviyo-API-Key pk_test_alpha');
  assert.equal(requests[0].headers.get('revision'), KLAVIYO_REVISION);

  const credential = await storedKey('klaviyo', 'KLV_A');
  assert.ok(credential);
  assert.notEqual(credential.encryptedApiKey, 'pk_test_alpha');
  assert.equal(credential.encryptedApiKey.includes('pk_test'), false);
  assert.equal(decryptSecret(credential.encryptedApiKey), 'pk_test_alpha');
  const integration = await prisma.integration.findUniqueOrThrow({ where: { id: credential.integrationId } });
  assert.equal(integration.currency, 'USD');
  assert.equal(integration.credentialRef, credential.id);

  // The schema has no field that could carry the key back.
  assert.equal(/apiKey\s*:\s*String[^!]|encryptedApiKey/.test(typeDefs.loc?.source.body ?? String(typeDefs)), false);
});

test('an admin connects Omnisend with X-API-KEY; an unknown provider timezone falls back to UTC', async () => {
  const result = await connect('client-a', 'omnisend', 'omni-test-key', 'admin-a');
  assert.equal(result.errors, undefined);
  assert.equal(result.data.connectEmailPlatform.sourceAccountId, 'brand-1');
  assert.equal(result.data.connectEmailPlatform.sourceTimezone, 'UTC');
  assert.equal(result.data.connectEmailPlatform.accountName, 'Omni Brand');
  assert.equal(requests[0].headers.get('X-API-KEY'), 'omni-test-key');
  assert.equal(requests[0].url.includes('omni-test-key'), false);
  assert.equal(decryptSecret((await storedKey('omnisend', 'brand-1'))!.encryptedApiKey), 'omni-test-key');
});

test('analysts, other organizations and platform operators cannot connect, and no request goes out', async () => {
  for (const [clientId, userId] of [['client-a', 'analyst-a'], ['client-a', 'owner-b'], ['client-b', 'owner-a'], ['client-a', 'operator']]) {
    assert.equal(code(await connect(clientId, 'klaviyo', 'pk_test_beta', userId)), 'FORBIDDEN');
  }
  assert.deepEqual(requests, []);
  assert.equal(await prisma.integration.count({ where: { sourceAccountId: 'KLV_B' } }), 0);
});

test('rejected keys, wrong key formats and unknown platforms leave nothing behind', async () => {
  const before = await prisma.integration.count();
  const rejected = await connect('client-a', 'klaviyo', 'pk_test_unknown', 'owner-a');
  assert.match(rejected.errors[0].message, /Klaviyo rejected this API key/);
  assert.equal(JSON.stringify(rejected).includes('pk_test_unknown'), false);
  const omnisend = await connect('client-a', 'omnisend', 'omni-bad-key', 'owner-a');
  assert.match(omnisend.errors[0].message, /Omnisend rejected this API key/);
  assert.equal(JSON.stringify(omnisend).includes('omni-bad-key'), false);
  klaviyoDown = true;
  assert.match((await connect('client-a', 'klaviyo', 'pk_test_beta', 'owner-a')).errors[0].message, /Could not reach Klaviyo/);
  klaviyoDown = false;
  assert.equal(requests.length, 3);

  // A public site ID or a typo is refused before any request is made.
  requests = [];
  assert.match((await connect('client-a', 'klaviyo', 'AbC123', 'owner-a')).errors[0].message, /starts with pk_/);
  assert.equal(code(await connect('client-a', 'mailchimp', 'key', 'owner-a')), 'BAD_USER_INPUT');
  assert.equal(code(await connect('client-a', 'omnisend', '   ', 'owner-a')), 'BAD_USER_INPUT');
  assert.deepEqual(requests, []);
  assert.equal(await prisma.integration.count(), before);
});

test('an account bound to one client cannot be taken over; the same client can rotate its key', async () => {
  // Same Klaviyo account, another client in the same organization, then another organization.
  assert.equal(code(await connect('client-a2', 'klaviyo', 'pk_test_alpha', 'owner-a')), 'FORBIDDEN');
  assert.equal(code(await connect('client-b', 'klaviyo', 'pk_test_alpha', 'owner-b')), 'FORBIDDEN');
  assert.equal((await prisma.integration.findFirstOrThrow({ where: { sourceAccountId: 'KLV_A' } })).clientId, 'client-a');

  const rotated = await connect('client-a', 'klaviyo', 'pk_test_alpha_rotated', 'admin-a');
  assert.equal(rotated.errors, undefined);
  assert.equal(decryptSecret((await storedKey('klaviyo', 'KLV_A'))!.encryptedApiKey), 'pk_test_alpha_rotated');
  assert.equal(await prisma.integration.count({ where: { platform: 'klaviyo', sourceAccountId: 'KLV_A' } }), 1);
});

test('readers see the connection status and account name; deleting removes the stored key', async () => {
  const listed = await request('{ integrations(clientId:"client-a") { platform connectionStatus accountName } }', 'analyst-a');
  assert.deepEqual(
    listed.data.integrations.sort((x: { platform: string }, y: { platform: string }) => x.platform.localeCompare(y.platform)),
    [
      { platform: 'klaviyo', connectionStatus: 'connected', accountName: 'Brand KLV_A' },
      { platform: 'omnisend', connectionStatus: 'connected', accountName: 'Omni Brand' },
    ],
  );

  const klaviyo = await prisma.integration.findFirstOrThrow({ where: { platform: 'klaviyo', sourceAccountId: 'KLV_A' } });
  const removed = await request('mutation($id: ID!) { deleteIntegration(id: $id) }', 'owner-a', { id: klaviyo.id });
  assert.equal(removed.errors, undefined);
  assert.equal(await prisma.emailCredential.count({ where: { integrationId: klaviyo.id } }), 0);
  assert.equal(await prisma.integration.count({ where: { id: klaviyo.id } }), 0);
});

test('email connection rechecks authority after provider validation when membership changes', async (t) => {
  for (const scenario of [
    { change: 'removed', operation: 'create' },
    { change: 'demoted', operation: 'create' },
    { change: 'removed', operation: 'rotate' },
    { change: 'demoted', operation: 'rotate' },
  ] as const) {
    const { change, operation } = scenario;
    await t.test(change + ' before ' + operation, async () => {
      const identity = change + '-' + operation;
      const userId = 'revoked-email-owner-' + identity;
      await prisma.user.create({ data: {
        id: userId, email: userId + '@example.test', passwordHash: 'x',
      } });
      const membership = { userId, organizationId: 'org-a' };
      await prisma.organizationMembership.create({ data: { ...membership, role: 'OWNER' } });
      const accountId = 'KLV_REVOCATION_' + identity;
      const oldKey = 'pk_test_original_' + identity;
      const attemptedKey = 'pk_test_attempted_' + identity;
      KLAVIYO_KEYS[oldKey] = accountId;
      KLAVIYO_KEYS[attemptedKey] = accountId;
      // A foreign-account rejection must not mask a missing permission recheck.
      assert.equal(await storedKey('klaviyo', accountId), undefined);
      assert.equal(await prisma.integration.findUnique({
        where: { platform_sourceAccountId: { platform: 'klaviyo', sourceAccountId: accountId } },
      }), null);
      if (operation === 'rotate') {
        const setup = await connect('client-a', 'klaviyo', oldKey, userId);
        assert.equal(setup.errors, undefined);
        assert.equal(setup.data.connectEmailPlatform.sourceAccountId, accountId);
        assert.equal(decryptSecret((await storedKey('klaviyo', accountId))!.encryptedApiKey), oldKey);
      }
      requests = [];
      const snapshot = async () => ({
        integrations: await prisma.integration.findMany({ orderBy: { id: 'asc' } }),
        credentials: await prisma.emailCredential.findMany({ orderBy: { id: 'asc' } }),
      });
      const before = await snapshot();
      const providerFetch = globalThis.fetch;
      let authorityChanged = false;
      // The first check has already passed when the resolver reaches fetch.
      // Commit the membership change before allowing the provider response back.
      globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
        if (!authorityChanged) {
          if (change === 'removed') {
            await prisma.organizationMembership.delete({ where: { userId_organizationId: membership } });
          } else {
            await prisma.organizationMembership.update({
              where: { userId_organizationId: membership }, data: { role: 'ANALYST' },
            });
          }
          authorityChanged = true;
        }
        return providerFetch(...args);
      }) as typeof fetch;
      try {
        const result = await connect('client-a', 'klaviyo', attemptedKey, userId);
        assert.equal(authorityChanged, true);
        assert.equal(requests.length, 1);
        assert.equal(code(result), 'FORBIDDEN');
        assert.equal(result.data?.connectEmailPlatform ?? null, null);
        assert.deepEqual(await snapshot(), before);
        if (operation === 'rotate') {
          assert.equal(decryptSecret((await storedKey('klaviyo', accountId))!.encryptedApiKey), oldKey);
        }
      } finally {
        globalThis.fetch = providerFetch;
        delete KLAVIYO_KEYS[oldKey];
        delete KLAVIYO_KEYS[attemptedKey];
      }
    });
  }
});
