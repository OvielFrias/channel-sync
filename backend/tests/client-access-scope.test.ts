import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';

// Who may read which client, through every read path the dashboard uses. An analyst reads the
// clients assigned to them and nothing else: list queries leave the rest out, and naming an
// unassigned client by id is refused exactly like a client that does not exist. Owners and admins
// read the whole organization; nobody reads another organization's clients.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'client-access-scope.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
assert.equal((await sql.execute('PRAGMA foreign_key_check')).rows.length, 0);
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');

const server = new ApolloServer({ typeDefs, resolvers });
const { url } = await startStandaloneServer(server, {
  listen: { host: '127.0.0.1', port: 0 },
  context: async ({ req }) => ({ userId: userIdFromAuthHeader(req.headers.authorization) }),
});
after(async () => { await server.stop(); await prisma.$disconnect(); });

type Result = {
  data?: Record<string, any> | null;
  errors?: { message: string; extensions?: { code?: string } }[];
};
async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}): Promise<Result> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(userId ? { authorization: 'Bearer ' + signAccessToken(userId) } : {}) },
    body: JSON.stringify({ query, variables }),
  });
  return await response.json() as Result;
}
const forbidden = (result: Result) => {
  assert.equal(result.errors?.length, 1, JSON.stringify(result));
  assert.equal(result.errors![0]!.extensions?.code, 'FORBIDDEN');
  // A client the caller may not read is indistinguishable from one that does not exist.
  assert.equal(result.errors![0]!.message, 'Client or resource unavailable');
};

// org-a has three clients; org-b has one. analyst-a is assigned client-a only.
await prisma.user.createMany({ data: [
  { id: 'owner-a', email: 'owner-a@example.test', passwordHash: 'x' },
  { id: 'admin-a', email: 'admin-a@example.test', passwordHash: 'x' },
  { id: 'analyst-a', email: 'analyst-a@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
] });
await prisma.organization.createMany({ data: [{ id: 'org-a', name: 'Agency A' }, { id: 'org-b', name: 'Agency B' }] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'admin-a', organizationId: 'org-a', role: 'ADMIN' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'Alpha', reportingTimezone: 'UTC' },
  { id: 'client-a2', organizationId: 'org-a', name: 'Alpha Two', reportingTimezone: 'UTC' },
  { id: 'client-a3', organizationId: 'org-a', name: 'Alpha Three', reportingTimezone: 'UTC' },
  { id: 'client-b', organizationId: 'org-b', name: 'Beta', reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'client-a' } });
await prisma.integration.createMany({ data: [
  { id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'act_a', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'a.myshopify.com', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'meta-a2', clientId: 'client-a2', platform: 'meta_ads', sourceAccountId: 'act_a2', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'meta-a3', clientId: 'client-a3', platform: 'meta_ads', sourceAccountId: 'act_a3', sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'meta-b', clientId: 'client-b', platform: 'meta_ads', sourceAccountId: 'act_b', sourceTimezone: 'UTC', currency: 'USD' },
] });

// Every client has spend for the same day, so a leak would show up as a visible number.
for (const [integrationId, currency] of [['meta-a', 'USD'], ['meta-a2', 'USD'], ['meta-a3', 'USD'], ['meta-b', 'USD']] as const) {
  await prisma.metric.create({ data: {
    integrationId, metricKey: 'ad_spend', granularity: 'day', sourceKey: 'day:2026-09-10',
    attributionKey: 'none', periodStart: new Date('2026-09-10T00:00:00Z'), periodEnd: new Date('2026-09-11T00:00:00Z'),
    valueScaled: 250_000000n, scale: 6, unit: 'money', currency, isMock: false,
  } });
}
await prisma.notification.createMany({ data: ['client-a', 'client-a2', 'client-a3', 'client-b'].map(clientId => ({
  id: 'n-' + clientId, organizationId: clientId === 'client-b' ? 'org-b' : 'org-a', clientId,
  severity: 'WARNING' as const, title: 'Spend up on ' + clientId, message: 'Daily ad spend is above the plan.',
  metricType: 'ad_spend', metricKey: 'spend', sourceAt: new Date('2026-09-10T00:00:00Z'), dedupeKey: 'spend:2026-09-10',
})) });
await prisma.notificationReceipt.createMany({ data: [
  { notificationId: 'n-client-a', userId: 'owner-a', readAt: new Date('2026-09-11T00:00:00Z') },
] });
await prisma.stockAlertRule.createMany({ data: ['client-a', 'client-a2', 'client-a3', 'client-b'].map(clientId => ({
  clientId, type: 'STOCK_UNITS' as const, thresholdUnits: 5,
})) });
await prisma.clientExpense.createMany({ data: ['client-a', 'client-a2', 'client-a3', 'client-b'].map(clientId => ({
  clientId, name: 'Retainer', type: 'FIXED_MONTHLY' as const, amount: '100.00', startDate: '2026-01-01',
})) });

const RANGE = { from: '2026-09-10', to: '2026-09-10' };
const clientIds = (result: Result, field: string) => (result.data?.[field] as { id?: string; clientId?: string }[] | undefined)
  ?.map(row => row.id ?? row.clientId);

test('an analyst lists only assigned clients; the owner and an admin list the whole organization', async () => {
  const list = 'query { clients { id } }';
  assert.deepEqual(clientIds(await request(list, 'analyst-a'), 'clients'), ['client-a']);
  assert.deepEqual(clientIds(await request(list, 'owner-a'), 'clients'), ['client-a', 'client-a2', 'client-a3']);
  assert.deepEqual(clientIds(await request(list, 'admin-a'), 'clients'), ['client-a', 'client-a2', 'client-a3']);
  // Another organization's owner sees their own client and nothing from org-a.
  assert.deepEqual(clientIds(await request(list, 'owner-b'), 'clients'), ['client-b']);
  assert.deepEqual(clientIds(await request(list, null), 'clients'), undefined);
});

test('an analyst querying an unassigned client by id is refused on every per-client read', async () => {
  // client-a2 is in the analyst's own organization but not assigned to them.
  const unassigned = await request(
    'query($c: ID!) { clientOverview(clientId: $c, from: "2026-09-10", to: "2026-09-10") { clientId totals { spend } } }',
    'analyst-a', { c: 'client-a2' },
  );
  forbidden(unassigned);
  assert.equal(unassigned.data, null);

  const reads: [string, Record<string, unknown>][] = [
    ['query($c: ID!) { integrations(clientId: $c) { id } }', { c: 'client-a2' }],
    ['query($c: ID!) { clientNotes(clientId: $c, from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z") { id } }', { c: 'client-a2' }],
    ['query($c: ID!) { stockAlertRules(clientId: $c) { id } }', { c: 'client-a2' }],
    ['query($c: ID!) { clientExpenses(clientId: $c) { id } }', { c: 'client-a2' }],
    ['query($c: ID!) { clientProductSettings(clientId: $c) { id } }', { c: 'client-a2' }],
    ['query($c: ID!) { clientBusinessDefaults(clientId: $c) { clientId } }', { c: 'client-a2' }],
    ['query($c: ID!) { clientEmailPerformance(clientId: $c) { integrationId } }', { c: 'client-a2' }],
    ['query($c: ID!) { clientBusinessHealth(clientId: $c, from: "2026-09-01", to: "2026-09-10") { clientId } }', { c: 'client-a2' }],
    // A stored metric reached through the unassigned integration is refused the same way.
    ['query($i: ID!) { metrics(integrationId: $i, metricKey: "ad_spend", granularity: "day", attributionKey: "none", '
      + 'currency: "USD", from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z") { id valueScaled } }', { i: 'meta-a2' }],
    ['query($i: ID!) { metaDailyStats(integrationId: $i, from: "2026-09-01", to: "2026-09-10") { day spend } }', { i: 'meta-a2' }],
    ['query($i: ID!) { metaAdsInsights(integrationId: $i) { date spend } }', { i: 'meta-a2' }],
  ];
  for (const [query, variables] of reads) {
    const result = await request(query, 'analyst-a', variables);
    forbidden(result);
    // Nothing from the unassigned client comes back. A non-null field makes the whole data null;
    // a nullable one is answered null, never with a value for a client that does exist.
    const values = Object.values(result.data ?? {});
    assert.ok(values.every(value => value == null), query + ' leaked ' + JSON.stringify(result.data));
  }

  // The same reads work for the client the analyst is assigned to.
  assert.equal((await request(reads[0][0], 'analyst-a', { c: 'client-a' })).errors, undefined);
  assert.equal((await request(reads[8][0], 'analyst-a', { i: 'meta-a' })).errors, undefined);
});

test('list queries never include a client the caller cannot read', async () => {
  const allIntegrations = 'query { allIntegrations { id clientId } }';
  const expected: Record<string, string[]> = {
    'analyst-a': ['meta-a', 'shop-a'],
    'owner-a': ['meta-a', 'shop-a', 'meta-a2', 'meta-a3'],
    'admin-a': ['meta-a', 'shop-a', 'meta-a2', 'meta-a3'],
    'owner-b': ['meta-b'],
  };
  for (const [userId, ids] of Object.entries(expected)) {
    const result = await request(allIntegrations, userId);
    assert.equal(result.errors, undefined, userId);
    assert.deepEqual((result.data!.allIntegrations as { id: string }[]).map(row => row.id), ids, userId);
  }

  const overview = 'query($f: String!, $t: String!) { clientsOverview(from: $f, to: $t) { clientId totals { spend } } }';
  const clientsFor: Record<string, string[]> = {
    'analyst-a': ['client-a'],
    'owner-a': ['client-a', 'client-a2', 'client-a3'],
    'admin-a': ['client-a', 'client-a2', 'client-a3'],
    'owner-b': ['client-b'],
  };
  for (const [userId, ids] of Object.entries(clientsFor)) {
    const result = await request(overview, userId, { f: RANGE.from, t: RANGE.to });
    assert.equal(result.errors, undefined, userId);
    assert.deepEqual(clientIds(result, 'clientsOverview'), ids, userId);
    // The dashboard shows the same spend for the same day for every client it lists.
    assert.ok((result.data!.clientsOverview as { totals: { spend: number } }[]).every(row => row.totals.spend === 250), userId);
  }

  // Client-scoped alert and rule lists follow the same scope.
  const alerts = await request('{ notifications { edges { node { clientId } } } alert: stockAlerts { clientId } }', 'analyst-a');
  assert.equal(alerts.errors, undefined);
  assert.deepEqual(alerts.data!.notifications.edges.map((edge: any) => edge.node.clientId), ['client-a']);
  assert.deepEqual(alerts.data!.alert, []);
  for (const userId of ['owner-a', 'admin-a']) {
    const result = await request('{ notifications { edges { node { clientId } } } }', userId);
    assert.deepEqual((result.data!.notifications.edges as any[]).map(edge => edge.node.clientId),
      ['client-a3', 'client-a2', 'client-a'], userId);
  }
});

test('a client-scoped filter cannot widen access to another organization\'s notifications', async () => {
  // owner-a asks for client-b's notifications by id: an ordinary empty page, not a leak.
  const result = await request('query($c: ID) { notifications(filter: { clientId: $c }) { edges { node { id } } } notificationUnreadCount(filter: { clientId: $c }) }',
    'owner-a', { c: 'client-b' });
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data!.notifications.edges, []);
  assert.equal(result.data!.notificationUnreadCount, 0);

  // Marking the foreign notification read is refused, and leaves owner-b's receipt alone.
  const mark = await request('mutation($id: ID!) { markNotificationRead(id: $id, read: true) { id } }', 'owner-a', { id: 'n-client-b' });
  forbidden(mark);
  assert.equal(await prisma.notificationReceipt.count({ where: { notificationId: 'n-client-b' } }), 0);

  // owner-b reads their own.
  const own = await request('query($c: ID) { notifications(filter: { clientId: $c }) { edges { node { id } } } }', 'owner-b', { c: 'client-b' });
  assert.deepEqual(own.data!.notifications.edges.map((edge: any) => edge.node.id), ['n-client-b']);
});

test('every client-scoped mutation refuses an unassigned or foreign client without writing', async () => {
  const before = {
    notes: await prisma.clientNote.count(),
    expenses: await prisma.clientExpense.count(),
    rules: await prisma.stockAlertRule.count(),
    memberships: await prisma.clientMembership.count(),
  };
  const mutations: [string, Record<string, unknown>][] = [
    ['mutation($c: ID!) { createClientNote(clientId: $c, type: PROMO, title: "Promo", body: "Body", startDate: "2026-09-10T00:00:00Z") { id } }', { c: 'client-a2' }],
    ['mutation($c: ID!) { upsertStockAlertRule(clientId: $c, input: { thresholdUnits: 9 }) { id } }', { c: 'client-a2' }],
    ['mutation($c: ID!) { addClientExpense(clientId: $c, input: { name: "Fee", type: FIXED_MONTHLY, amount: "10.00", startDate: "2026-09-01" }) { id } }', { c: 'client-a2' }],
    ['mutation($c: ID!) { setClientMembership(clientId: $c, userId: "analyst-a", assigned: true) }', { c: 'client-a2' }],
    ['mutation($c: ID!) { setBusinessHealthAlertRule(clientId: $c, type: STOCK_RUNWAY, enabled: false) { type } }', { c: 'client-a2' }],
    ['mutation($i: ID!) { setIntegrationEnabled(id: $i, enabled: false) { id } }', { i: 'meta-a2' }],
    ['mutation($i: ID!) { deleteIntegration(id: $i) }', { i: 'meta-a2' }],
    ['mutation($i: ID!) { syncShopifyDailyMetrics(integrationId: $i, days: 7) { daysSynced } }', { i: 'shop-a2' }],
  ];
  for (const [mutation, variables] of mutations) {
    const result = await request(mutation, 'analyst-a', variables);
    assert.ok(result.errors?.length, mutation);
    assert.equal(result.errors![0]!.extensions?.code, 'FORBIDDEN', mutation);
  }
  // A foreign owner gets the same refusal for a client in this organization.
  forbidden(await request(mutations[0][0], 'owner-b', { c: 'client-a' }));
  forbidden(await request(mutations[1][0], 'owner-b', { c: 'client-a' }));
  assert.equal(await prisma.clientNote.count(), before.notes);
  assert.equal(await prisma.clientExpense.count(), before.expenses);
  assert.equal(await prisma.stockAlertRule.count(), before.rules);
  assert.equal(await prisma.clientMembership.count(), before.memberships);
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: 'meta-a2' } })).enabled, true);
});

test('assigning the client grants reads immediately, and unassigning takes them back on the same JWT', async () => {
  const overview = 'query($c: ID!) { clientOverview(clientId: $c, from: "2026-09-10", to: "2026-09-10") { clientId totals { spend } } }';
  forbidden(await request(overview, 'analyst-a', { c: 'client-a3' }));
  const assign = await request('mutation { setClientMembership(clientId: "client-a3", userId: "analyst-a", assigned: true) }', 'owner-a');
  assert.equal(assign.errors, undefined);
  assert.equal((await request(overview, 'analyst-a', { c: 'client-a3' })).data?.clientOverview.clientId, 'client-a3');
  assert.deepEqual(clientIds(await request('{ clients { id } }', 'analyst-a'), 'clients'), ['client-a', 'client-a3']);
  noErrors(await request('mutation { setClientMembership(clientId: "client-a3", userId: "analyst-a", assigned: false) }', 'owner-a'));
  forbidden(await request(overview, 'analyst-a', { c: 'client-a3' }));
  assert.deepEqual(clientIds(await request('{ clients { id } }', 'analyst-a'), 'clients'), ['client-a']);
});

function noErrors(result: Result) { assert.equal(result.errors, undefined); }
