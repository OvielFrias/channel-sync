import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Own database file: node --test runs each test file in its own process.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'meta.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../prisma.js');
const { typeDefs } = await import('../schema.js');
const { resolvers } = await import('../resolvers.js');
const { signAccessToken } = await import('../auth.js');
const { userIdFromAuthHeader } = await import('../context.js');
const { decryptSecret } = await import('./secret-box.js');
const { addDays, storeDate } = await import('./shopify-daily.js');

const TOKEN = 'EAA_test_system_user_token';
const TZ = 'America/Denver';
const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await server.stop(); await prisma.$disconnect(); });

await prisma.user.createMany({ data: [
  { id: 'admin', email: 'admin@example.test', passwordHash: 'x', role: 'ADMIN' },
  { id: 'member', email: 'member@example.test', passwordHash: 'x' },
  { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'admin', organizationId: 'org-move-fwd', role: 'OWNER' },
  { userId: 'member', organizationId: 'org-move-fwd', role: 'ANALYST' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', name: 'A', reportingTimezone: 'UTC', organizationId: 'org-move-fwd' },
  { id: 'client-b', name: 'B', reportingTimezone: 'UTC', organizationId: 'org-move-fwd' },
] });
await prisma.clientMembership.create({ data: { userId: 'member', clientId: 'client-a' } });

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}

// Account days: the two before today are closed; today is still open and must never be stored.
const today = storeDate(Date.now(), TZ);
const day = (offset: number) => addDays(today, offset);
const insightRow = (date: string, spend = '100.50', extra: Record<string, unknown> = {}) => ({
  date_start: date, date_stop: date, account_currency: 'USD', spend, impressions: '1000', clicks: '50',
  inline_link_clicks: '40', reach: '800',
  actions: [
    { action_type: 'link_click', value: '40' }, { action_type: 'landing_page_view', value: '30' },
    { action_type: 'omni_view_content', value: '25' }, { action_type: 'omni_add_to_cart', value: '10' },
    { action_type: 'omni_initiated_checkout', value: '5' }, { action_type: 'omni_purchase', value: '3' },
    { action_type: 'purchase', value: '2' },
  ],
  action_values: [{ action_type: 'omni_purchase', value: '240.00' }],
  ...extra,
});

let pages: unknown[][] = [];
let graphError: string | null = null;
let requests: Array<{ url: string; auth: string | null }> = [];
beforeEach(() => {
  pages = [[insightRow(day(-2))], [insightRow(day(-1), '50', { actions: undefined, action_values: undefined }), insightRow(today, '999')]];
  graphError = null;
  requests = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url: url.toString(), auth: new Headers(init?.headers).get('Authorization') });
    if (url.hostname !== 'graph.facebook.com') throw new Error('Unexpected fetch ' + url);
    if (graphError) return Response.json({ error: { message: graphError } }, { status: 400 });
    if (url.pathname.endsWith('/me')) {
      if (init && new Headers(init.headers).get('Authorization') !== 'Bearer ' + TOKEN) {
        return Response.json({ error: { message: 'Invalid OAuth access token' } }, { status: 400 });
      }
      return Response.json({ name: 'ChannelSync Reader' });
    }
    if (url.pathname.endsWith('/me/adaccounts')) {
      // Two pages, to prove paging is followed.
      return url.searchParams.get('after')
        ? Response.json({ data: [{ id: 'act_456', name: 'Other Store', currency: 'EUR', timezone_name: 'Europe/Berlin' }], paging: {} })
        : Response.json({ data: [{ id: 'act_123', name: 'Test Store', currency: 'USD', timezone_name: TZ }],
          paging: { next: 'https://graph.facebook.com/v26.0/me/adaccounts?after=2' } });
    }
    if (url.pathname.endsWith('/act_123')) return Response.json({ currency: 'USD', timezone_name: TZ });
    const page = Number(url.searchParams.get('after') ?? 0);
    return Response.json({ data: pages[page] ?? [],
      paging: page + 1 < pages.length ? { next: `https://graph.facebook.com/v26.0/act_123/insights?after=${page + 1}` } : {} });
  }) as typeof fetch;
});

let integrationId = '';
const sync = (userId = 'admin', extra = '') =>
  request(`mutation { syncMetaInsights(integrationId: "${integrationId}", isMock: false${extra}) }`, userId);
const storedRows = () => prisma.metric.findMany({ where: { integrationId, isMock: false }, orderBy: [{ sourceKey: 'asc' }, { metricKey: 'asc' }] });
const connect = (token: string, userId = 'admin') =>
  request('mutation($token: String!) { connectMeta(accessToken: $token) { connected name } }', userId, { token });
const link = (clientId: string, adAccountId: string, userId = 'admin') => request(
  `mutation { linkMetaAdAccount(clientId: "${clientId}", adAccountId: "${adAccountId}") { id clientId sourceAccountId sourceTimezone } }`, userId);
const ACCOUNTS = 'query { metaAdAccounts { id name currency timezone linkedClientId } }';

test('before Meta is connected, nothing that needs the token works and the status says so', async () => {
  const { data } = await request('query { metaConnection { connected name } }', 'admin');
  assert.deepEqual(data.metaConnection, { connected: false, name: null });
  assert.match((await request(ACCOUNTS, 'admin')).errors[0].message, /Meta is not connected yet/);
  assert.equal(requests.length, 0);
});

test('connectMeta checks the token with Meta, stores it encrypted, and never returns it', async () => {
  assert.equal((await connect(TOKEN, 'member')).errors[0].extensions.code, 'FORBIDDEN');
  assert.match((await connect('EAA_wrong_token')).errors[0].message, /Meta request failed: Invalid OAuth access token/);
  assert.equal(await prisma.metaConnection.count(), 0);

  assert.deepEqual((await connect(TOKEN)).data.connectMeta, { connected: true, name: 'ChannelSync Reader' });
  const stored = await prisma.metaConnection.findUniqueOrThrow({ where: { organizationId: 'org-move-fwd' } });
  assert.notEqual(stored.encryptedAccessToken, TOKEN);
  assert.equal(decryptSecret(stored.encryptedAccessToken), TOKEN);
  const status = await request('query { metaConnection { connected name updatedAt } }', 'admin');
  assert.equal(status.data.metaConnection.connected, true);
  assert.doesNotMatch(JSON.stringify(status), /EAA_|encrypted/);
  assert.equal((await request('query { metaConnection { connected } }', 'member')).errors[0].extensions.code, 'FORBIDDEN');
});

test('admins list every readable ad account and link one to a client with Meta\'s timezone and currency', async () => {
  const listed = await request(ACCOUNTS, 'admin');
  assert.deepEqual(listed.data.metaAdAccounts.map((account: { id: string }) => account.id), ['act_123', 'act_456']);
  assert.equal(listed.data.metaAdAccounts[0].linkedClientId, null);
  assert.equal((await request(ACCOUNTS, 'member')).errors[0].extensions.code, 'FORBIDDEN');

  assert.equal((await link('client-a', 'act_123', 'member')).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await link('client-a', '123')).errors[0].extensions.code, 'BAD_USER_INPUT');
  const linked = (await link('client-a', 'act_123')).data.linkMetaAdAccount;
  assert.deepEqual({ ...linked, id: undefined }, { id: undefined, clientId: 'client-a', sourceAccountId: 'act_123', sourceTimezone: TZ });
  integrationId = linked.id;
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } })).currency, 'USD');
  // Linking the same account again is harmless; giving it to another client is not allowed.
  assert.equal((await link('client-a', 'act_123')).data.linkMetaAdAccount.id, integrationId);
  assert.match((await link('client-b', 'act_123')).errors[0].message, /already linked to another client/);
  assert.equal((await request(ACCOUNTS, 'admin')).data.metaAdAccounts[0].linkedClientId, 'client-a');
});

test('sync stores closed days only, follows paging, and leaves out values Meta did not report', async () => {
  const result = await sync();
  assert.equal(result.errors, undefined);
  const rows = await storedRows();
  assert.deepEqual([...new Set(rows.map(row => row.sourceKey))], ['day:' + day(-2), 'day:' + day(-1)]);
  // day -2 has all 11 metrics; day -1 had no actions, so only its 5 plain fields are stored.
  assert.equal(rows.filter(row => row.sourceKey === 'day:' + day(-2)).length, 11);
  assert.deepEqual(rows.filter(row => row.sourceKey === 'day:' + day(-1)).map(row => row.metricKey).sort(),
    ['ad_spend', 'clicks', 'impressions', 'link_clicks', 'reach']);
  assert.equal(result.data.syncMetaInsights, 16);

  const attributed = ['adds_to_cart', 'checkouts_initiated', 'content_views', 'conversion_value', 'conversions'];
  for (const row of rows) {
    assert.equal(row.attributionKey, attributed.includes(row.metricKey) ? 'purchase:7d-click:1d-view:impression-time' : 'none');
    assert.equal(row.currency, ['ad_spend', 'conversion_value'].includes(row.metricKey) ? 'USD' : '');
  }
  // omni_purchase, not the narrower pixel-only purchase action, and day bounds in the account timezone.
  assert.equal(rows.find(row => row.metricKey === 'conversions')!.valueScaled, 3_000_000n);
  const spend = rows.find(row => row.metricKey === 'ad_spend' && row.sourceKey === 'day:' + day(-2))!;
  assert.equal(storeDate(spend.periodStart.getTime(), TZ), day(-2));
  assert.equal(storeDate(spend.periodEnd!.getTime(), TZ), day(-1));

  assert.equal(requests.length, 2);
  for (const { url, auth } of requests) {
    assert.equal(auth, 'Bearer ' + TOKEN);
    assert.doesNotMatch(url, /EAA_/);
  }
  const first = new URL(requests[0].url);
  assert.equal(first.searchParams.get('level'), 'account');
  assert.equal(first.searchParams.get('time_increment'), '1');
  assert.equal(first.searchParams.get('use_unified_attribution_setting'), 'true');
  assert.deepEqual(JSON.parse(first.searchParams.get('time_range')!), { since: day(-30), until: day(-1) });
});

test('re-running the sync changes nothing, and a restated day overwrites its value', async () => {
  const before = await storedRows();
  await sync();
  const again = await storedRows();
  assert.deepEqual(again.map(row => [row.id, row.valueScaled]), before.map(row => [row.id, row.valueScaled]));

  pages = [[insightRow(day(-2), '120.25')]];
  await sync();
  const restated = (await storedRows()).find(row => row.metricKey === 'ad_spend' && row.sourceKey === 'day:' + day(-2))!;
  assert.equal(restated.valueScaled, 120_250_000n);
  assert.equal((await storedRows()).length, before.length);
});

test('a currency change or a Graph API error fails the whole sync with a clear message', async () => {
  const before = await storedRows();
  pages = [[insightRow(day(-3), '10', { account_currency: 'EUR' })]];
  assert.match((await sync()).errors[0].message, /Meta reported EUR but the integration is USD/);
  graphError = 'Error validating access token';
  assert.match((await sync()).errors[0].message, /Meta request failed: Error validating access token/);
  assert.equal((await storedRows()).length, before.length);
});

test('only organization managers sync; days is bounded', async () => {
  assert.equal((await sync('member')).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await sync('admin', ', days: 61')).errors[0].extensions.code, 'BAD_USER_INPUT');
});

test('users outside the organization cannot link its clients or sync their accounts', async () => {
  assert.equal((await link('client-a', 'act_456', 'outsider')).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await sync('outsider')).errors[0].extensions.code, 'FORBIDDEN');
});

// Since Meta connections are per organization, a self-signed-up owner may link through their own
// organization's connection only. Without one they link nothing, and another organization's token
// is never used for their client.
test('a self-signed-up user who owns an organization still cannot point another organization\'s token at their own client', async () => {
  const org = await request('mutation { createOrganization(name: "Stranger Co") { id } }', 'outsider');
  assert.equal(org.errors, undefined);
  const client = await request(`mutation { createClient(name: "Mine", reportingTimezone: "UTC", organizationId: "${org.data.createOrganization.id}") { id } }`, 'outsider');
  assert.equal(client.errors, undefined);
  const before = requests.length;
  assert.match((await link(client.data.createClient.id, 'act_456', 'outsider')).errors[0].message, /Meta is not connected yet/);
  assert.equal(requests.length, before); // refused before any token is ever used
  assert.equal(await prisma.integration.count({ where: { sourceAccountId: 'act_456' } }), 0);
});

test('metaDailyStats returns stored days with ratios calculated on read, to client members only', async () => {
  pages = [[insightRow(day(-2))]];
  await sync();
  const query = `query { metaDailyStats(integrationId: "${integrationId}", from: "${day(-2)}", to: "${day(-1)}") {
    day currency isPartial spend conversions conversionValue linkClicks roas cpa ctr cpc cpm frequency costPerAddToCart costPerCheckout } }`;
  const { data } = await request(query, 'member');
  const stats = data.metaDailyStats.find((row: { day: string }) => row.day === day(-2));
  assert.deepEqual(
    { ...stats, roas: stats.roas.toFixed(4), cpc: stats.cpc.toFixed(4), cpm: stats.cpm.toFixed(4) },
    { day: day(-2), currency: 'USD', isPartial: false, spend: '100.5', conversions: '3', conversionValue: '240', linkClicks: '40',
      roas: (240 / 100.5).toFixed(4), cpa: 33.5, ctr: 0.04, cpc: (100.5 / 40).toFixed(4), cpm: '100.5000', frequency: 1.25,
      costPerAddToCart: 10.05, costPerCheckout: 20.1 },
  );
  const yesterday = data.metaDailyStats.find((row: { day: string }) => row.day === day(-1));
  assert.equal(yesterday.cpa, null); // no purchases reported, so no CPA rather than a divide-by-zero
  assert.equal((await request(query, 'outsider')).errors[0].extensions.code, 'FORBIDDEN');
});

test('metaTodayInsights reads today live, writes nothing, and is cached for a few minutes', async () => {
  pages = [[insightRow(today, '75')]];
  const before = await prisma.metric.count();
  const query = `query { metaTodayInsights(integrationId: "${integrationId}") { day isPartial spend roas } }`;
  const first = await request(query, 'member');
  assert.deepEqual(first.data.metaTodayInsights, { day: today, isPartial: true, spend: '75', roas: 3.2 });
  assert.deepEqual(JSON.parse(new URL(requests[0].url).searchParams.get('time_range')!), { since: today, until: today });
  const second = await request(query, 'admin');
  assert.deepEqual(second.data, first.data);
  assert.equal(requests.length, 1);
  assert.equal(await prisma.metric.count(), before);
  assert.equal((await request(query, 'outsider')).errors[0].extensions.code, 'FORBIDDEN');
});

test('mock mode stays the default and imports the stub fixtures without calling Meta', async () => {
  const { data } = await request(`mutation { syncMetaInsights(integrationId: "${integrationId}") }`, 'admin');
  assert.equal(data.syncMetaInsights, 35);
  assert.equal(requests.length, 0);
  assert.equal(await prisma.metric.count({ where: { integrationId, isMock: true } }), 35);
});
