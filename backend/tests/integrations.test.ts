import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'integrations.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const realFetch = globalThis.fetch;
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
const { decryptSecret, encryptSecret } = await import('../src/services/secret-box.js');
const { createShopifyOAuthServer } = await import('../src/shopify-oauth-server.js');
const { normalizeShopDomain, SHOPIFY_SCOPES } = await import('../src/services/shopify-oauth.js');
const { importMetrics } = await import('../src/services/metric-import.js');
const { metaDailyBatch } = await import('../src/services/meta-metric-mapping.js');
const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
after(async () => {
  await server.stop();
  await prisma.$disconnect();
});

async function request(query: string, userId: string | null = null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  assert.equal(response.body.kind, 'single');
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult)) as typeof response.body.singleResult;
}
function noErrors(result: Awaited<ReturnType<typeof request>>) { assert.equal(result.errors, undefined); }
function denied(result: Awaited<ReturnType<typeof request>>) { assert.ok(result.errors?.length); }

await prisma.user.createMany({ data: [
  { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' },
  { id: 'operator-a', email: 'operator-a@example.test', passwordHash: 'x', role: 'ADMIN' },
  { id: 'owner-a', email: 'owner-a@example.test', passwordHash: 'x' },
  { id: 'analyst-a', email: 'analyst-a@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
] });
await prisma.organization.createMany({ data: [{ id: 'org-a', name: 'A' }, { id: 'org-b', name: 'B' }] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'operator-a', organizationId: 'org-a', role: 'ADMIN' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'A', reportingTimezone: 'UTC' },
  { id: 'client-b', organizationId: 'org-b', name: 'B', reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'client-a' } });
await prisma.integration.createMany({ data: [
  { id: 'disabled-shop', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'disabled.myshopify.com', sourceTimezone: 'UTC', enabled: false },
  { id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act_a', sourceTimezone: 'UTC' },
  { id: 'missing-shop', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'missing.myshopify.com', sourceTimezone: 'UTC' },
  { id: 'other-a', clientId: 'client-a', platform: 'google_ads', sourceAccountId: 'other', sourceTimezone: 'UTC' },
  { id: 'shop-awaiting', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'awaiting.myshopify.com', sourceTimezone: 'UTC' },
  { id: 'shop-connected', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'connected.myshopify.com', sourceTimezone: 'UTC' },
  { id: 'meta-b', clientId: 'client-b', platform: 'meta_ads', sourceAccountId: 'act_b', sourceTimezone: 'UTC' },
  { id: 'shop-b', clientId: 'client-b', platform: 'shopify', sourceAccountId: 'b.myshopify.com', sourceTimezone: 'UTC' },
] });
await prisma.shopifyCredential.createMany({ data: [
  { id: 'cred-disabled', integrationId: 'disabled-shop', clientId: 'app-disabled',
    encryptedClientSecret: 'secret', encryptedAccessToken: 'token-disabled' },
  { id: 'cred-awaiting', integrationId: 'shop-awaiting', clientId: 'app-awaiting',
    encryptedClientSecret: 'secret' },
  { id: 'cred-connected', integrationId: 'shop-connected', clientId: 'app-connected',
    encryptedClientSecret: 'secret', encryptedAccessToken: 'token-connected' },
] });

const integrationFields = 'id platform enabled connectionStatus installUrl';

test('connection status reports disabled first and Shopify registration state', async () => {
  const result = await request(`{ integrations(clientId:"client-a") { ${integrationFields} } }`, 'operator-a');
  noErrors(result);
  const rows = result.data?.integrations as { id: string; connectionStatus: string }[];
  const status = Object.fromEntries(rows.map(row => [row.id, row.connectionStatus]));
  assert.equal(status['disabled-shop'], 'disabled');
  assert.equal(status['missing-shop'], 'not_registered');
  assert.equal(status['shop-awaiting'], 'awaiting_install');
  assert.equal(status['shop-connected'], 'connected');
  assert.equal(status['other-a'], 'connected');
  assert.equal(status['meta-a'], 'not_registered');
});

test('meta status follows the client organization\'s connection', async () => {
  await prisma.metaConnection.create({ data: { organizationId: 'org-a', encryptedAccessToken: 'encrypted', name: 'Agency' } });
  const result = await request('{ integrations(clientId:"client-a") { id connectionStatus } }', 'operator-a');
  noErrors(result);
  const row = (result.data?.integrations as { id: string; connectionStatus: string }[])
    .find(integration => integration.id === 'meta-a');
  assert.equal(row?.connectionStatus, 'connected');
});

test('install links are admin-only, registered, enabled and need a public URL', async () => {
  const previous = process.env.SHOPIFY_OAUTH_PUBLIC_URL;
  process.env.SHOPIFY_OAUTH_PUBLIC_URL = 'https://oauth.example.test';
  try {
    const admin = await request(`{ integrations(clientId:"client-a") { ${integrationFields} } }`, 'operator-a');
    noErrors(admin);
    const urls = Object.fromEntries((admin.data?.integrations as { id: string; installUrl: string | null }[])
      .map(row => [row.id, row.installUrl]));
    assert.equal(urls['shop-awaiting'], 'https://oauth.example.test/shopify/install?shop=awaiting.myshopify.com');
    assert.equal(urls['shop-connected'], 'https://oauth.example.test/shopify/install?shop=connected.myshopify.com');
    assert.equal(urls['missing-shop'], null);
    assert.equal(urls['disabled-shop'], null);
    assert.equal(urls['meta-a'], null);
    assert.ok(!JSON.stringify(admin).includes('token-connected'));
    assert.ok(!JSON.stringify(admin).includes('app-connected'));

    const owner = await request(`{ integrations(clientId:"client-a") { ${integrationFields} } }`, 'owner-a');
    noErrors(owner);
    assert.ok((owner.data?.integrations as { installUrl: string | null }[])
      .every(row => row.installUrl === null));
  } finally {
    if (previous === undefined) delete process.env.SHOPIFY_OAUTH_PUBLIC_URL;
    else process.env.SHOPIFY_OAUTH_PUBLIC_URL = previous;
  }
  const withoutPublicUrl = await request(`{ integrations(clientId:"client-a") { ${integrationFields} } }`, 'operator-a');
  noErrors(withoutPublicUrl);
  const urls = Object.fromEntries((withoutPublicUrl.data?.integrations as { id: string; installUrl: string | null }[])
    .map(row => [row.id, row.installUrl]));
  assert.equal(urls['shop-connected'], null);
});

test('allIntegrations lists only visible clients in stable order', async () => {
  const rows = async (user: string) => {
    const result = await request('{ allIntegrations { id clientId connectionStatus } }', user);
    noErrors(result);
    return result.data?.allIntegrations as { id: string; clientId: string; connectionStatus: string }[];
  };
  const clientA = ['disabled-shop', 'meta-a', 'missing-shop', 'other-a', 'shop-awaiting', 'shop-connected'];
  for (const user of ['owner-a', 'analyst-a']) {
    const visible = await rows(user);
    assert.deepEqual(visible.map(row => row.id), clientA);
    assert.ok(visible.every(row => row.clientId === 'client-a'));
  }
  assert.deepEqual((await rows('owner-b')).map(row => row.id), ['meta-b', 'shop-b']);
  assert.deepEqual(await rows('operator'), []);
  denied(await request('{ allIntegrations { id } }'));
  denied(await request('{ integrations(clientId:"client-b") { id } }', 'analyst-a'));
});

test('integration mutations resolve the new fields', async () => {
  const created = await request(`mutation {
    createIntegration(clientId:"client-a", platform:"shopify", sourceAccountId:"new.myshopify.com", sourceTimezone:"UTC") {
      ${integrationFields}
    }
  }`, 'operator-a');
  noErrors(created);
  assert.equal((created.data?.createIntegration as { connectionStatus: string }).connectionStatus, 'not_registered');
  assert.equal((created.data?.createIntegration as { installUrl: string | null }).installUrl, null);

  const disabled = await request(`mutation {
    setIntegrationEnabled(id:"shop-connected", enabled:false) { ${integrationFields} }
  }`, 'operator-a');
  noErrors(disabled);
  assert.equal((disabled.data?.setIntegrationEnabled as { connectionStatus: string }).connectionStatus, 'disabled');

  const enabled = await request(`mutation {
    setIntegrationEnabled(id:"shop-connected", enabled:true) { ${integrationFields} }
  }`, 'operator-a');
  noErrors(enabled);
  assert.equal((enabled.data?.setIntegrationEnabled as { connectionStatus: string }).connectionStatus, 'connected');
});

const connectMutation = `mutation Connect($clientId: ID!, $shop: String!, $sourceTimezone: String!,
  $appClientId: String, $appClientSecret: String) {
  connectShopifyStore(clientId: $clientId, shop: $shop, sourceTimezone: $sourceTimezone,
    appClientId: $appClientId, appClientSecret: $appClientSecret) {
    ${integrationFields} clientId sourceAccountId sourceTimezone
  }
}`;

function connectStore(user: string, variables: Record<string, unknown>) {
  return request(connectMutation, user, variables);
}

async function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>) {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { await run(); } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function setPlatformApp(clientId = 'platform-client-id', secret = 'platform-client-secret') {
  return { SHOPIFY_APP_CLIENT_ID: clientId, SHOPIFY_APP_CLIENT_SECRET: secret };
}

function clearPlatformApp() {
  return { SHOPIFY_APP_CLIENT_ID: undefined, SHOPIFY_APP_CLIENT_SECRET: undefined };
}

async function withOAuthServer(run: (base: string) => Promise<void>) {
  const oauth = createShopifyOAuthServer();
  await new Promise<void>(resolve => oauth.listen(0, '127.0.0.1', resolve));
  const { port } = oauth.address() as AddressInfo;
  try { await run(`http://127.0.0.1:${port}`); }
  finally { await new Promise<void>(resolve => oauth.close(() => resolve())); }
}

function cookieState(response: Response): string {
  const match = /shopify_oauth_state=([^;]+)/.exec(response.headers.get('set-cookie') ?? '');
  assert.ok(match, 'install response sets the state cookie');
  return match[1];
}

function signedCallback(params: Record<string, string>, secret: string): URLSearchParams {
  const query = new URLSearchParams(params);
  const message = [...query].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`).join('&');
  query.set('hmac', createHmac('sha256', secret).update(message).digest('hex'));
  return query;
}

function webhook(
  base: string, shop: string, topic: string, body: string,
  secret = 'platform-client-secret', hmac?: string, webhookId: string | null = randomUUID(),
) {
  return realFetch(`${base}/shopify/webhooks`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-shopify-shop-domain': shop,
      'x-shopify-topic': topic,
      'x-shopify-hmac-sha256': hmac ?? createHmac('sha256', secret).update(body).digest('base64'),
      ...(webhookId === null ? {} : { 'x-shopify-webhook-id': webhookId }),
    },
    body,
  });
}

test('shop domains normalize before validation', () => {
  assert.equal(normalizeShopDomain(' HTTPS://My-Brand.Myshopify.com/admin/ '), 'my-brand.myshopify.com');
  assert.equal(normalizeShopDomain('my-brand.myshopify.com/'), 'my-brand.myshopify.com');
  assert.equal(normalizeShopDomain('my-brand?utm=1'), 'my-brand.myshopify.com');
  assert.equal(normalizeShopDomain('https://my-brand.myshopify.com/path?x=1'), 'my-brand.myshopify.com');
  assert.equal(normalizeShopDomain('   '), '');
});

test('non-admins cannot read setup or connect stores', async () => {
  await withEnv({ ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    denied(await request('{ shopifySetup { platformAppConfigured } }', 'owner-a'));
    const result = await connectStore('owner-a', {
      clientId: 'client-a', shop: 'owner-store', sourceTimezone: 'UTC',
    });
    denied(result);
    assert.equal(result.errors?.[0]?.extensions?.code, 'FORBIDDEN');
  });
});

test('connectShopifyStore validates app credentials and the platform fallback', async () => {
  await withEnv({ ...clearPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    const missingApp = await connectStore('operator-a', {
      clientId: 'client-a', shop: 'missing-app', sourceTimezone: 'UTC',
    });
    assert.equal(missingApp.errors?.[0]?.message,
      "No platform Shopify app is configured. Enter the store's custom app client ID and secret.");

    const onlyId = await connectStore('operator-a', {
      clientId: 'client-a', shop: 'one-field', sourceTimezone: 'UTC', appClientId: 'client-only',
    });
    assert.equal(onlyId.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
    const onlySecret = await connectStore('operator-a', {
      clientId: 'client-a', shop: 'one-field', sourceTimezone: 'UTC', appClientSecret: 'secret-only',
    });
    assert.equal(onlySecret.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
    const invalidShop = await connectStore('operator-a', {
      clientId: 'client-a', shop: 'not a shop', sourceTimezone: 'UTC',
      appClientId: 'custom-client', appClientSecret: 'custom-secret',
    });
    assert.equal(invalidShop.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

    const secret = 'shpss_custom_secret_do_not_return';
    const created = await connectStore('operator-a', {
      clientId: 'client-a', shop: ' HTTPS://Custom-Store.myshopify.com/admin ', sourceTimezone: 'America/Denver',
      appClientId: 'custom-app-client', appClientSecret: secret,
    });
    noErrors(created);
    const integration = created.data?.connectShopifyStore as {
      id: string; sourceAccountId: string; sourceTimezone: string; connectionStatus: string; installUrl: string;
    };
    assert.equal(integration.sourceAccountId, 'custom-store.myshopify.com');
    assert.equal(integration.sourceTimezone, 'America/Denver');
    assert.equal(integration.connectionStatus, 'awaiting_install');
    assert.equal(integration.installUrl, 'https://oauth.example.test/shopify/install?shop=custom-store.myshopify.com');
    assert.ok(!JSON.stringify(created).includes(secret));

    const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
    assert.equal(credential.clientId, 'custom-app-client');
    assert.ok(credential.encryptedClientSecret);
    assert.notEqual(credential.encryptedClientSecret, secret);
    assert.equal(decryptSecret(credential.encryptedClientSecret!), secret);

    // Re-registering rotates the credentials and clears the old install token.
    await prisma.shopifyCredential.update({
      where: { integrationId: integration.id },
      data: { encryptedAccessToken: encryptSecret('old-token'), grantedScopes: SHOPIFY_SCOPES },
    });
    noErrors(await connectStore('operator-a', {
      clientId: 'client-a', shop: 'custom-store.myshopify.com', sourceTimezone: 'America/Denver',
      appClientId: 'rotated-client', appClientSecret: 'rotated-secret',
    }));
    const rotated = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
    assert.equal(rotated.clientId, 'rotated-client');
    assert.equal(rotated.encryptedAccessToken, null);
    assert.equal(rotated.grantedScopes, null);
  });
});

test('reconnecting the same platform app keeps a connected store token', async () => {
  await withEnv({ ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    const shop = 'reconnect-platform.myshopify.com';
    noErrors(await connectStore('operator-a', { clientId: 'client-a', shop, sourceTimezone: 'UTC' }));
    const integration = await prisma.integration.findUniqueOrThrow({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    });
    await prisma.shopifyCredential.update({
      where: { integrationId: integration.id },
      data: { encryptedAccessToken: encryptSecret('platform-keep-token'), grantedScopes: SHOPIFY_SCOPES },
    });

    const reconnected = await connectStore('operator-a', { clientId: 'client-a', shop, sourceTimezone: 'UTC' });
    noErrors(reconnected);
    assert.equal((reconnected.data?.connectShopifyStore as { connectionStatus: string }).connectionStatus, 'connected');
    let credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
    assert.equal(decryptSecret(credential.encryptedAccessToken!), 'platform-keep-token');
    assert.equal(credential.grantedScopes, SHOPIFY_SCOPES);

    // Switching the store to a custom app is a real identity change and needs a reinstall.
    noErrors(await connectStore('operator-a', {
      clientId: 'client-a', shop, sourceTimezone: 'UTC',
      appClientId: 'platform-to-custom-client', appClientSecret: 'platform-to-custom-secret',
    }));
    credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
    assert.equal(credential.clientId, 'platform-to-custom-client');
    assert.equal(credential.encryptedAccessToken, null);
    assert.equal(credential.grantedScopes, null);
  });
});

test('reconnecting unchanged custom credentials keeps the token until the secret changes', async () => {
  await withEnv({ ...clearPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    const shop = 'reconnect-custom.myshopify.com';
    const secret = 'custom-secret-kept';
    noErrors(await connectStore('operator-a', {
      clientId: 'client-a', shop, sourceTimezone: 'UTC', appClientId: 'custom-reconnect-client', appClientSecret: secret,
    }));
    const integration = await prisma.integration.findUniqueOrThrow({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    });
    await prisma.shopifyCredential.update({
      where: { integrationId: integration.id },
      data: { encryptedAccessToken: encryptSecret('custom-keep-token'), grantedScopes: SHOPIFY_SCOPES },
    });

    // Same client ID and secret: the store stays connected and the secret is re-encrypted.
    noErrors(await connectStore('operator-a', {
      clientId: 'client-a', shop, sourceTimezone: 'UTC', appClientId: 'custom-reconnect-client', appClientSecret: secret,
    }));
    let credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
    assert.equal(decryptSecret(credential.encryptedAccessToken!), 'custom-keep-token');
    assert.equal(credential.grantedScopes, SHOPIFY_SCOPES);
    assert.equal(decryptSecret(credential.encryptedClientSecret!), secret);

    // A rotated secret belongs to a different app identity, so the install is invalidated.
    noErrors(await connectStore('operator-a', {
      clientId: 'client-a', shop, sourceTimezone: 'UTC',
      appClientId: 'custom-reconnect-client', appClientSecret: 'custom-secret-rotated',
    }));
    credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
    assert.equal(credential.clientId, 'custom-reconnect-client');
    assert.equal(credential.encryptedAccessToken, null);
    assert.equal(credential.grantedScopes, null);
    assert.equal(decryptSecret(credential.encryptedClientSecret!), 'custom-secret-rotated');
  });
});

test('platform app credentials fall back to env and never return a secret', async () => {
  await withEnv({ ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    const created = await connectStore('operator-a', {
      clientId: 'client-a', shop: 'Platform-Store.myshopify.com/', sourceTimezone: 'UTC',
    });
    noErrors(created);
    const integration = created.data?.connectShopifyStore as {
      id: string; sourceAccountId: string; connectionStatus: string; installUrl: string;
    };
    assert.equal(integration.sourceAccountId, 'platform-store.myshopify.com');
    assert.equal(integration.connectionStatus, 'awaiting_install');
    assert.equal(integration.installUrl, 'https://oauth.example.test/shopify/install?shop=platform-store.myshopify.com');

    const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
    assert.equal(credential.clientId, null);
    assert.equal(credential.encryptedClientSecret, null);
    assert.ok(!JSON.stringify(created).includes('platform-client-secret'));

    await withOAuthServer(async base => {
      const install = await realFetch(`${base}/shopify/install?shop=platform-store.myshopify.com`, { redirect: 'manual' });
      assert.equal(install.status, 302);
      const authorize = new URL(install.headers.get('location') ?? '');
      assert.equal(authorize.searchParams.get('client_id'), 'platform-client-id');
      assert.equal(authorize.searchParams.get('redirect_uri'), 'https://oauth.example.test/shopify/callback');
    });
  });
});

test('a store owned by another client cannot be taken over', async () => {
  await withEnv({ ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    const result = await connectStore('operator-a', { clientId: 'client-a', shop: 'b.myshopify.com', sourceTimezone: 'UTC' });
    denied(result);
    assert.equal(result.errors?.[0]?.extensions?.code, 'FORBIDDEN');
  });
});

test('shopifySetup is admin-only and exposes copy/paste URLs', async () => {
  denied(await request('{ shopifySetup { platformAppConfigured } }', 'owner-a'));
  await withEnv({ ...clearPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: undefined }, async () => {
    const result = await request('{ shopifySetup { platformAppConfigured oauthPublicUrl appUrl redirectUrl webhookUrl } }', 'operator-a');
    noErrors(result);
    assert.deepEqual(result.data?.shopifySetup, {
      platformAppConfigured: false, oauthPublicUrl: null, appUrl: null, redirectUrl: null, webhookUrl: null,
    });
  });
  await withEnv({ ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test/' }, async () => {
    const result = await request('{ shopifySetup { platformAppConfigured oauthPublicUrl appUrl redirectUrl webhookUrl } }', 'operator-a');
    noErrors(result);
    assert.deepEqual(result.data?.shopifySetup, {
      platformAppConfigured: true,
      oauthPublicUrl: 'https://oauth.example.test',
      appUrl: 'https://oauth.example.test/shopify/install',
      redirectUrl: 'https://oauth.example.test/shopify/callback',
      webhookUrl: 'https://oauth.example.test/shopify/webhooks',
    });
  });
});

test('OAuth callback redirects to the admin UI with success and error reasons', async () => {
  const shop = 'callback-store.myshopify.com';
  await withEnv({
    ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test',
    FRONTEND_ORIGIN: 'https://admin.example.test', FRONTEND_PUBLIC_URL: undefined,
  }, async () => {
    noErrors(await connectStore('operator-a', { clientId: 'client-a', shop, sourceTimezone: 'UTC' }));
    await withOAuthServer(async base => {
      const install = await realFetch(`${base}/shopify/install?shop=${shop}`, { redirect: 'manual' });
      const state = cookieState(install);
      const withState = { headers: { cookie: `shopify_oauth_state=${state}` } };

      const invalidState = await realFetch(`${base}/shopify/callback?shop=${shop}&state=wrong&hmac=x`, { redirect: 'manual' });
      assert.equal(invalidState.status, 302);
      assert.equal(invalidState.headers.get('location'), 'https://admin.example.test/settings/connections?shopify=error&reason=invalid_state');

      const notRegistered = await realFetch(`${base}/shopify/callback?${signedCallback({ shop: 'unknown-store.myshopify.com', code: 'x', state }, 'platform-client-secret')}`, { redirect: 'manual', ...withState });
      assert.equal(notRegistered.headers.get('location'), 'https://admin.example.test/settings/connections?shopify=error&reason=not_registered');

      const badSignature = await realFetch(`${base}/shopify/callback?${signedCallback({ shop, code: 'x', state }, 'wrong-secret')}`, { redirect: 'manual', ...withState });
      assert.equal(badSignature.headers.get('location'), 'https://admin.example.test/settings/connections?shopify=error&reason=invalid_signature');

      globalThis.fetch = async () => new Response(JSON.stringify({ access_token: 'shpat_x', scope: 'read_orders' }),
        { status: 200, headers: { 'content-type': 'application/json' } });
      try {
        const missingScopes = await realFetch(`${base}/shopify/callback?${signedCallback({ shop, code: 'x', state }, 'platform-client-secret')}`, { redirect: 'manual', ...withState });
        assert.equal(missingScopes.headers.get('location'), 'https://admin.example.test/settings/connections?shopify=error&reason=missing_scopes');

        globalThis.fetch = async () => new Response(JSON.stringify({ access_token: 'shpat_live', scope: SHOPIFY_SCOPES }),
          { status: 200, headers: { 'content-type': 'application/json' } });
        const connected = await realFetch(`${base}/shopify/callback?${signedCallback({ shop, code: 'x', state }, 'platform-client-secret')}`, { redirect: 'manual', ...withState });
        assert.equal(connected.status, 302);
        assert.equal(connected.headers.get('location'),
          'https://admin.example.test/settings/connections?shopify=connected&shop=callback-store.myshopify.com');
      } finally {
        globalThis.fetch = realFetch;
      }

      const integration = await prisma.integration.findUniqueOrThrow({
        where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
      });
      const credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
      assert.equal(decryptSecret(credential.encryptedAccessToken!), 'shpat_live');
      assert.equal(credential.grantedScopes, SHOPIFY_SCOPES);
    });
  });
});

test('OAuth callback keeps plain-text responses without a frontend URL', async () => {
  await withEnv({
    ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test',
    FRONTEND_ORIGIN: undefined, FRONTEND_PUBLIC_URL: undefined,
  }, async () => {
    await withOAuthServer(async base => {
      const invalid = await realFetch(`${base}/shopify/callback?shop=callback-store.myshopify.com&state=wrong`, { redirect: 'manual' });
      assert.equal(invalid.status, 403);
      assert.match(await invalid.text(), /Invalid or expired install state/);
      const unknown = await realFetch(`${base}/shopify/callback?shop=unknown-again.myshopify.com&state=abc`, {
        redirect: 'manual', headers: { cookie: 'shopify_oauth_state=abc' },
      });
      assert.equal(unknown.status, 404);
      assert.match(await unknown.text(), /isn't registered yet/);
    });
  });
});

test('connecting a store of another organization is refused before Shopify is asked about it', async () => {
  const shop = 'pending-erasure.myshopify.com';
  await withEnv({ ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    noErrors(await connectStore('operator-a', { clientId: 'client-a', shop, sourceTimezone: 'UTC' }));
    const integration = await prisma.integration.findUniqueOrThrow({ where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } } });
    await prisma.shopifyCredential.update({ where: { integrationId: integration.id }, data: { encryptedAccessToken: encryptSecret('token'), erasurePendingAt: new Date() } });
    let shopifyCalls = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('.myshopify.com/')) { shopifyCalls++; return new Response('', { status: 503 }); }
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      // Another organization's owner, and a non-manager, are refused without a call to the store.
      for (const [user, clientId] of [['owner-b', 'client-b'], ['owner-a', 'client-a']]) {
        const result = await connectStore(user, { clientId, shop, sourceTimezone: 'UTC' });
        assert.equal(result.errors?.[0]?.extensions?.code, 'FORBIDDEN', user);
      }
      assert.equal(shopifyCalls, 0);
      // Saving the same app (here, the platform app again) does not replace the token: no call, nothing changes.
      noErrors(await connectStore('operator-a', { clientId: 'client-a', shop, sourceTimezone: 'Europe/Paris' }));
      assert.equal(shopifyCalls, 0);
      const kept = await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } });
      assert.ok(kept.encryptedAccessToken);
      assert.ok(kept.erasurePendingAt);
      // The store's own manager changing the app reaches the check; Shopify does not answer, so nothing changes.
      const unconfirmed = await connectStore('operator-a', { clientId: 'client-a', shop, sourceTimezone: 'UTC', appClientId: 'new-app', appClientSecret: 'shpss_new' });
      assert.match(unconfirmed.errors?.[0]?.message ?? '', /could not confirm/);
      assert.equal(shopifyCalls, 1);
      assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } })).erasurePendingAt);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test('webhooks verify HMAC and apply uninstall and compliance topics', async () => {
  const shop = 'webhook-store.myshopify.com';
  await withEnv({ ...setPlatformApp(), SHOPIFY_OAUTH_PUBLIC_URL: 'https://oauth.example.test' }, async () => {
    noErrors(await connectStore('operator-a', { clientId: 'client-a', shop, sourceTimezone: 'UTC' }));
    const integration = await prisma.integration.findUniqueOrThrow({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    });
    const credentialId = (await prisma.shopifyCredential.findUniqueOrThrow({ where: { integrationId: integration.id } })).id;
    const setToken = () => prisma.shopifyCredential.update({
      where: { id: credentialId },
      data: { encryptedAccessToken: encryptSecret('token'), grantedScopes: SHOPIFY_SCOPES },
    });

    // An uninstall clears the token only once Shopify rejects it; this store's Shopify answers 401.
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).includes('.myshopify.com/') ? new Response('', { status: 401 }) : realFetch(input, init)) as typeof fetch;
    after(() => { globalThis.fetch = realFetch; });
    await withOAuthServer(async base => {
      const invalid = await webhook(base, shop, 'app/uninstalled', '{}', 'platform-client-secret', 'bad-signature');
      assert.equal(invalid.status, 401);

      const unknown = await webhook(base, 'unknown-hook.myshopify.com', 'app/uninstalled', '{}', 'platform-client-secret', 'bad-signature');
      assert.equal(unknown.status, 200);
      // Privacy webhooks for stores never connected here are still verified with the platform secret.
      const forged = await webhook(base, 'unknown-hook.myshopify.com', 'shop/redact', '{}', 'platform-client-secret', 'bad-signature');
      assert.equal(forged.status, 401);
      const genuine = await webhook(base, 'unknown-hook.myshopify.com', 'shop/redact', '{}', 'platform-client-secret');
      assert.equal(genuine.status, 200);

      await setToken();
      assert.equal((await webhook(base, shop, 'customers/data_request', '{"customer":{}}')).status, 200);
      assert.equal((await webhook(base, shop, 'customers/redact', '{"customer":{}}')).status, 200);
      let credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { id: credentialId } });
      assert.ok(credential.encryptedAccessToken, 'customer redaction does not remove credentials');

      await prisma.metric.create({ data: {
        integrationId: integration.id, metricKey: 'orders', granularity: 'day', sourceKey: 'day:2026-10-01',
        attributionKey: 'none', periodStart: new Date('2026-10-01T00:00:00Z'), periodEnd: new Date('2026-10-02T00:00:00Z'),
        valueScaled: 3n, scale: 0, unit: 'count', isMock: false, currency: '',
      } });
      await prisma.integration.update({ where: { id: integration.id }, data: { enabled: false } });
      const customerPayload = (domain: string) => JSON.stringify({ shop_domain: domain, customer: { id: 456 }, orders_to_redact: [] });
      const wrongShop = 'other-store.myshopify.com';
      assert.equal((await webhook(base, shop, 'customers/redact', customerPayload(wrongShop))).status, 200);
      assert.equal((await webhook(base, shop, 'customers/redact', customerPayload(shop), 'platform-client-secret', 'bad-signature')).status, 401);
      assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId: integration.id } }), 0);
      assert.equal((await webhook(base, shop, 'customers/redact', customerPayload(shop))).status, 200);
      assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId: integration.id } }), 1);

      assert.equal((await webhook(base, shop, 'shop/redact', JSON.stringify({ shop_domain: wrongShop }))).status, 200);
      // A signed customer request re-sent under the shop/redact topic header is not a shop erasure.
      assert.equal((await webhook(base, shop, 'shop/redact', customerPayload(shop))).status, 200);
      assert.equal(await prisma.metric.count({ where: { integrationId: integration.id } }), 1);
      for (const webhookId of [null, '  ', 'x'.repeat(129), 'not valid']) {
        const refused = await webhook(base, shop, 'customers/redact', customerPayload(shop), undefined, undefined, webhookId);
        assert.equal(refused.status, 400);
      }
      // A signed erasure without Shopify's delivery id is refused, not acknowledged, and changes nothing.
      for (const webhookId of [null, '  ']) {
        const refused = await webhook(base, shop, 'shop/redact', JSON.stringify({ shop_domain: shop }), undefined, undefined, webhookId);
        assert.equal(refused.status, 400);
        assert.equal(await prisma.metric.count({ where: { integrationId: integration.id } }), 1);
        assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { id: credentialId } })).encryptedAccessToken);
      }
      assert.equal((await webhook(base, shop, 'shop/redact', JSON.stringify({ shop_domain: shop }))).status, 200);
      // The store still has a token, so the erasure waits for Shopify to confirm it revoked (401 here).
      assert.equal(await prisma.metric.count({ where: { integrationId: integration.id } }), 1);
      const { reconcileUninstalls } = await import('../src/services/shopify-oauth.js');
      await reconcileUninstalls();
      credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { id: credentialId } });
      assert.equal(credential.encryptedAccessToken, null);
      assert.equal(credential.grantedScopes, null);
      assert.equal(await prisma.metric.count({ where: { integrationId: integration.id } }), 0);
      assert.equal(await prisma.shopifyRedactedCustomer.count({ where: { integrationId: integration.id } }), 0);

      await prisma.integration.update({ where: { id: integration.id }, data: { enabled: true } });
      await setToken();
      assert.equal((await webhook(base, shop, 'some/unknown-topic', 'not JSON')).status, 200);
      assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { id: credentialId } })).encryptedAccessToken);
      // The uninstall must name this store in its signed body; a privacy body or another store's is ignored.
      for (const body of ['{}', JSON.stringify({ myshopify_domain: 'other-store.myshopify.com' }), JSON.stringify({ shop_domain: shop, myshopify_domain: shop })]) {
        assert.equal((await webhook(base, shop, 'app/uninstalled', body)).status, 200);
      }
      assert.ok((await prisma.shopifyCredential.findUniqueOrThrow({ where: { id: credentialId } })).encryptedAccessToken);
      assert.equal((await webhook(base, shop, 'app/uninstalled', JSON.stringify({ id: 1, myshopify_domain: shop }))).status, 200);
      // (This store has no recorded Shopify shop id, so its signed domain identifies it.) The delivery is
      // acknowledged first; the token is cleared once Shopify confirms it was revoked.
      await reconcileUninstalls();
      credential = await prisma.shopifyCredential.findUniqueOrThrow({ where: { id: credentialId } });
      assert.equal(credential.encryptedAccessToken, null);
      assert.equal(credential.grantedScopes, null);

      const tooLarge = await webhook(base, shop, 'app/uninstalled', 'x'.repeat(1024 * 1024 + 1));
      assert.equal(tooLarge.status, 413);
    });
  });
});

test('metaAdsInsights(integrationId) is client-scoped and returns stored days', async () => {
  const day = { date: '2026-09-24', periodStart: '2026-09-24T00:00:00Z', periodEnd: '2026-09-25T00:00:00Z',
    spend: '100.00', impressions: '1000', clicks: '50', conversions: '5', conversionValue: '250.00' };
  const context = { currency: 'USD', attributionKey: 'purchase:7d-click:1d-view:impression-time', isMock: false };
  await importMetrics(metaDailyBatch({ ...context, integrationId: 'meta-a', sourceAccountId: 'act_a' }, [day]));
  await importMetrics(metaDailyBatch({ ...context, integrationId: 'meta-b', sourceAccountId: 'act_b' }, [day]));

  const query = `{ metaAdsInsights(integrationId: "meta-a") {
    date spend impressions clicks conversions conversionValue roas cpa isMock
  } }`;
  const member = await request(query, 'analyst-a');
  noErrors(member);
  const rows = member.data?.metaAdsInsights as Array<Record<string, number | string | boolean>>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].date, '2026-09-24');
  assert.equal(rows[0].spend, 100);
  assert.equal(rows[0].conversions, 5);
  assert.equal(rows[0].roas, 2.5);
  assert.equal(rows[0].cpa, 20);
  assert.equal(rows[0].isMock, false);

  noErrors(await request(query, 'operator-a'));
  const foreign = await request(query, 'owner-b');
  denied(foreign);
  assert.equal(foreign.errors?.[0]?.extensions?.code, 'FORBIDDEN');
  denied(await request(query));

  // Without the arg the legacy fixture set stays, but only for viewers with a visible Meta account.
  const fixtures = await request('{ metaAdsInsights { date isMock } }', 'analyst-a');
  noErrors(fixtures);
  assert.equal((fixtures.data?.metaAdsInsights as unknown[]).length, 7);
  // A viewer with no Meta account gets an empty Overview/Trends dataset, not an authorization error.
  const none = await request('{ metaAdsInsights { date } }', 'operator');
  noErrors(none);
  assert.deepEqual(none.data?.metaAdsInsights, []);
});
