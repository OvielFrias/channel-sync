import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Tenant separation across every stored surface the dashboard reads: clients, metrics, alerts
// (notifications and stock alerts), alert rules, and email rows. Two organizations are seeded with
// rows that share IDs and values, so a leak is visible as another organization's row appearing.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'tenant-isolation.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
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
after(async () => { await server.stop(); await prisma.$disconnect(); });

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  assert.equal(response.body.kind, 'single');
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult)) as {
    data?: Record<string, any> | null;
    errors?: { message: string; extensions?: { code?: string } }[];
  };
}
const noErrors = (result: Awaited<ReturnType<typeof request>>) => assert.equal(result.errors, undefined, JSON.stringify(result.errors));
const forbidden = (result: Awaited<ReturnType<typeof request>>) => {
  assert.equal(result.errors?.length, 1);
  assert.equal(result.errors![0]!.extensions?.code, 'FORBIDDEN');
  assert.equal(result.errors![0]!.message, 'Client or resource unavailable');
};

interface Tenant { key: string; organizationId: string; owner: string; admin: string; analyst: string; clientId: string; otherClientId: string }
const tenants: Tenant[] = [
  { key: 'a', organizationId: 'org-a', owner: 'owner-a', admin: 'admin-a', analyst: 'analyst-a',
    clientId: 'client-a', otherClientId: 'client-a2' },
  { key: 'b', organizationId: 'org-b', owner: 'owner-b', admin: 'admin-b', analyst: 'analyst-b',
    clientId: 'client-b', otherClientId: 'client-b2' },
];

for (const tenant of tenants) {
  await prisma.organization.create({ data: { id: tenant.organizationId, name: 'Agency ' + tenant.key.toUpperCase() } });
  await prisma.user.createMany({ data: [
    { id: tenant.owner, email: tenant.owner + '@example.test', passwordHash: 'x' },
    { id: tenant.admin, email: tenant.admin + '@example.test', passwordHash: 'x' },
    { id: tenant.analyst, email: tenant.analyst + '@example.test', passwordHash: 'x' },
  ] });
  await prisma.organizationMembership.createMany({ data: [
    { userId: tenant.owner, organizationId: tenant.organizationId, role: 'OWNER' },
    { userId: tenant.admin, organizationId: tenant.organizationId, role: 'ADMIN' },
    { userId: tenant.analyst, organizationId: tenant.organizationId, role: 'ANALYST' },
  ] });
  await prisma.client.createMany({ data: [
    { id: tenant.clientId, organizationId: tenant.organizationId, name: 'Client ' + tenant.key.toUpperCase(), reportingTimezone: 'UTC' },
    { id: tenant.otherClientId, organizationId: tenant.organizationId, name: 'Client ' + tenant.key.toUpperCase() + ' Two', reportingTimezone: 'UTC' },
  ] });
  await prisma.clientMembership.create({ data: { userId: tenant.analyst, clientId: tenant.clientId } });
  await prisma.integration.createMany({ data: [
    { id: 'meta-' + tenant.key, clientId: tenant.clientId, platform: 'meta_ads',
      sourceAccountId: 'act_' + tenant.key, sourceTimezone: 'UTC', currency: 'USD' },
    { id: 'shop-' + tenant.key, clientId: tenant.clientId, platform: 'shopify',
      sourceAccountId: tenant.key + '.myshopify.com', sourceTimezone: 'UTC', currency: 'USD' },
    { id: 'multi-' + tenant.key, clientId: tenant.otherClientId, platform: 'meta_ads',
      sourceAccountId: 'act_multi_' + tenant.key, sourceTimezone: 'UTC', currency: 'USD' },
  ] });
  await prisma.shopifyCredential.create({ data: {
    integrationId: 'shop-' + tenant.key, encryptedAccessToken: encryptSecret('token-' + tenant.key) } });

  // Identical metric values for the same days: only ownership distinguishes them.
  for (const day of ['2026-09-10', '2026-09-11']) {
    await prisma.metric.createMany({ data: [
      { integrationId: 'meta-' + tenant.key, metricKey: 'ad_spend', granularity: 'day', sourceKey: 'day:' + day,
        attributionKey: 'none', periodStart: new Date(day + 'T00:00:00Z'), periodEnd: new Date(day + 'T00:00:00Z'),
        valueScaled: 400_000000n, scale: 6, unit: 'money', currency: 'USD', isMock: false },
      { integrationId: 'shop-' + tenant.key, metricKey: 'net_sales', granularity: 'day', sourceKey: 'day:' + day,
        attributionKey: 'none', periodStart: new Date(day + 'T00:00:00Z'), periodEnd: new Date(day + 'T00:00:00Z'),
        valueScaled: 1_000_000000n, scale: 6, unit: 'money', currency: 'USD', isMock: false },
      { integrationId: 'multi-' + tenant.key, metricKey: 'ad_spend', granularity: 'day', sourceKey: 'day:' + day,
        attributionKey: 'none', periodStart: new Date(day + 'T00:00:00Z'), periodEnd: new Date(day + 'T00:00:00Z'),
        valueScaled: 999_000000n, scale: 6, unit: 'money', currency: 'USD', isMock: false },
    ] });
  }

  await prisma.notification.createMany({ data: [
    { id: 'alert-' + tenant.key, organizationId: tenant.organizationId, clientId: tenant.clientId,
      severity: 'CRITICAL', title: 'Runway short for ' + tenant.key, message: 'Stock runs out before reorder.',
      metricType: 'inventory', metricKey: 'stock_units', subjectKey: 'variant-' + tenant.key,
      sourceAt: new Date('2026-09-10T00:00:00Z'), dedupeKey: 'low_stock:variant' },
    { id: 'health-' + tenant.key, organizationId: tenant.organizationId, clientId: tenant.clientId,
      severity: 'WARNING', title: 'Below break-even for ' + tenant.key, message: 'Meta ROAS is below break-even ROAS.',
      metricType: 'business_health', metricKey: 'break_even_roas',
      sourceAt: new Date('2026-09-10T00:00:00Z'), dedupeKey: 'break_even_roas' },
  ] });
  await prisma.stockAlertRule.createMany({ data: [
    { clientId: tenant.clientId, type: 'STOCK_UNITS', productKey: '', thresholdUnits: tenant.key === 'a' ? 5 : 9 },
    { clientId: tenant.clientId, type: 'STOCK_UNITS', productKey: 'variant-' + tenant.key, thresholdUnits: 3 },
  ] });

  await prisma.integration.create({ data: { id: 'email-' + tenant.key, clientId: tenant.clientId,
    platform: 'klaviyo', sourceAccountId: 'KLV_' + tenant.key, sourceTimezone: 'UTC', currency: 'USD' } });
  await prisma.emailCredential.create({ data: {
    integrationId: 'email-' + tenant.key, encryptedApiKey: encryptSecret('pk_test_' + tenant.key), accountName: 'Brand ' + tenant.key } });
  await prisma.metric.create({ data: {
    integrationId: 'email-' + tenant.key, metricKey: 'email_revenue', granularity: 'day', sourceKey: 'day:2026-09-10',
    attributionKey: 'total', periodStart: new Date('2026-09-10T00:00:00Z'), periodEnd: new Date('2026-09-11T00:00:00Z'),
    valueScaled: 75_000000n, scale: 6, unit: 'money', currency: 'USD', isMock: false } });
  // The campaign's numbers are a window total, as the email sync stores them.
  await prisma.metric.createMany({ data: [
    { integrationId: 'email-' + tenant.key, metricKey: 'email_revenue', granularity: 'window', sourceKey: 'window:30d',
      attributionKey: 'campaign:C1', periodStart: new Date('2026-09-01T00:00:00Z'), periodEnd: new Date('2026-10-01T00:00:00Z'),
      valueScaled: 42_500000n, scale: 6, unit: 'money', currency: 'USD', isMock: false },
    { integrationId: 'email-' + tenant.key, metricKey: 'email_orders', granularity: 'window', sourceKey: 'window:30d',
      attributionKey: 'campaign:C1', periodStart: new Date('2026-09-01T00:00:00Z'), periodEnd: new Date('2026-10-01T00:00:00Z'),
      valueScaled: 2_000000n, scale: 6, unit: 'count', currency: '', isMock: false },
  ] });
  await prisma.emailActivity.create({ data: { id: 'send-' + tenant.key, integrationId: 'email-' + tenant.key,
    kind: 'campaign', sourceId: 'C1', name: 'Sale ' + tenant.key, sentAt: new Date('2026-09-10T15:00:00Z') } });
  await prisma.clientExpense.create({ data: { clientId: tenant.clientId, name: 'Retainer ' + tenant.key,
    type: 'FIXED_MONTHLY', amount: '500.00', startDate: '2026-09-01' } });
  await prisma.clientNote.create({ data: { clientId: tenant.clientId, type: 'PROMO', title: 'Promo ' + tenant.key,
    body: 'Secret promo plan for ' + tenant.key, startDate: new Date('2026-09-10T00:00:00Z'), createdBy: tenant.owner } });
}

const RANGE = { from: '2026-09-10', to: '2026-09-11' };

test('each organization reads only its own clients, metrics and overview totals', async () => {
  for (const tenant of tenants) {
    const other = tenants.find(candidate => candidate !== tenant)!;
    for (const userId of [tenant.owner, tenant.admin]) {
      const clients = await request('{ clients { id organizationId } }', userId);
      noErrors(clients);
      const ids = (clients.data!.clients as { id: string }[]).map(client => client.id);
      assert.deepEqual(ids, [tenant.clientId, tenant.otherClientId]);
      assert.ok(!ids.includes(other.clientId));

      const overview = await request('query($f: String!, $t: String!) { clientsOverview(from: $f, to: $t) { clientId totals { spend revenue } } }',
        userId, { f: RANGE.from, t: RANGE.to });
      noErrors(overview);
      const summaries = overview.data!.clientsOverview as { clientId: string; totals: { spend: number; revenue: number } }[];
      assert.deepEqual(summaries.map(row => row.clientId), [tenant.clientId, tenant.otherClientId]);
      // clientId carries both days of its Shopify and Meta values; otherClientId only the Meta spend.
      assert.deepEqual(summaries[0]!.totals, { spend: 800, revenue: 2000 });
      assert.deepEqual(summaries[1]!.totals, { spend: 1998, revenue: 0 });

      // The same client detail, on the other organization's client id, is refused.
      forbidden(await request('query($c: ID!, $f: String!, $t: String!) { clientOverview(clientId: $c, from: $f, to: $t) { clientId } }',
        userId, { c: other.clientId, f: RANGE.from, t: RANGE.to }));
      // And that client's own overview still returns its own numbers.
      const own = await request('query($c: ID!, $f: String!, $t: String!) { clientOverview(clientId: $c, from: $f, to: $t) { totals { spend revenue } } }',
        userId, { c: tenant.clientId, f: RANGE.from, t: RANGE.to });
      assert.deepEqual(own.data!.clientOverview.totals, { spend: 800, revenue: 2000 });
    }
  }
});

test('a stored metric and its daily stats are refused through another organization\'s integration id', async () => {
  const metricQuery = 'query($i: ID!) { metrics(integrationId: $i, metricKey: "ad_spend", granularity: "day", '
    + 'attributionKey: "none", currency: "USD", from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z") { sourceKey valueScaled } }';
  const dailyQuery = 'query($i: ID!) { metaDailyStats(integrationId: $i, from: "2026-09-10", to: "2026-09-11") { day spend } }';
  for (const tenant of tenants) {
    const other = tenants.find(candidate => candidate !== tenant)!;
    for (const [query, variables] of [[metricQuery, { i: 'meta-' + other.key }], [dailyQuery, { i: 'meta-' + other.key }]] as const) {
      for (const userId of [tenant.owner, tenant.admin, tenant.analyst]) {
        forbidden(await request(query, userId, variables));
      }
    }
    // Its own rows come back in full.
    const own = await request(metricQuery, tenant.owner, { i: 'meta-' + tenant.key });
    noErrors(own);
    assert.deepEqual(own.data!.metrics.map((row: { sourceKey: string; valueScaled: string }) => row.sourceKey), ['day:2026-09-10', 'day:2026-09-11']);
    const ownDaily = await request(dailyQuery, tenant.owner, { i: 'meta-' + tenant.key });
    noErrors(ownDaily);
    assert.deepEqual(ownDaily.data!.metaDailyStats.map((row: { spend: string }) => row.spend), ['400', '400']);
  }
});

test('notifications, unread counts and stock alerts never cross organizations', async () => {
  const list = `query { notifications(first: 50) { edges { node { id clientId title } } }
    unread: notificationUnreadCount }`;
  const stocks = 'query { stockAlerts { id clientId title } }';
  for (const tenant of tenants) {
    const other = tenants.find(candidate => candidate !== tenant)!;
    for (const userId of [tenant.owner, tenant.admin]) {
      const result = await request(list, userId);
      noErrors(result);
      assert.deepEqual((result.data!.notifications.edges as any[]).map(edge => edge.node.id).sort(),
        ['alert-' + tenant.key, 'health-' + tenant.key]);
      assert.equal(result.data!.unread, 2);

      const alerts = await request(stocks, userId);
      noErrors(alerts);
      assert.deepEqual((alerts.data!.stockAlerts as { id: string }[]).map(row => row.id), ['alert-' + tenant.key]);

      // Naming another organization's notification by id is refused and writes no receipt.
      for (const mutation of [
        'mutation($id: ID!) { markNotificationRead(id: $id, read: true) { id } }',
        'mutation($id: ID!) { dismissNotification(id: $id) { id } }',
      ]) {
        forbidden(await request(mutation, userId, { id: 'alert-' + other.key }));
      }
      assert.equal(await prisma.notificationReceipt.count({ where: { notificationId: 'alert-' + other.key, userId } }), 0);
    }
    // An analyst sees the assigned client's alerts only.
    const analyst = await request(list, tenant.analyst);
    noErrors(analyst);
    assert.deepEqual((analyst.data!.notifications.edges as any[]).map(edge => edge.node.clientId), [tenant.clientId, tenant.clientId]);
  }
});

test('alert rules and other client configuration are readable only inside their organization', async () => {
  for (const tenant of tenants) {
    const other = tenants.find(candidate => candidate !== tenant)!;
    const rules = await request('query($c: ID!) { stockAlertRules(clientId: $c) { productKey thresholdUnits } }', tenant.owner, { c: tenant.clientId });
    noErrors(rules);
    assert.deepEqual(rules.data!.stockAlertRules, [
      { productKey: '', thresholdUnits: tenant.key === 'a' ? 5 : 9 },
      { productKey: 'variant-' + tenant.key, thresholdUnits: 3 },
    ]);
    forbidden(await request('query($c: ID!) { stockAlertRules(clientId: $c) { id } }', tenant.owner, { c: other.clientId }));
    forbidden(await request('query($c: ID!) { clientExpenses(clientId: $c) { id } }', tenant.owner, { c: other.clientId }));
    forbidden(await request('query($c: ID!) { clientNotes(clientId: $c, from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z") { id title } }',
      tenant.owner, { c: other.clientId }));
    // Another organization's rule and note ids cannot be changed either.
    const foreignRule = await prisma.stockAlertRule.findFirstOrThrow({ where: { clientId: other.clientId, productKey: '' } });
    forbidden(await request('mutation($id: ID!) { deleteStockAlertRule(id: $id) }', tenant.owner, { id: foreignRule.id }));
    const foreignNote = await prisma.clientNote.findFirstOrThrow({ where: { clientId: other.clientId } });
    forbidden(await request('mutation($id: ID!) { deleteClientNote(id: $id) }', tenant.owner, { id: foreignNote.id }));
    assert.ok(await prisma.stockAlertRule.findUnique({ where: { id: foreignRule.id } }));
    assert.ok(await prisma.clientNote.findUnique({ where: { id: foreignNote.id } }));
  }
});

test('email performance and stored email rows are scoped to the organization', async () => {
  for (const tenant of tenants) {
    const other = tenants.find(candidate => candidate !== tenant)!;
    const performance = await request('query($c: ID!) { clientEmailPerformance(clientId: $c) { integrationId revenue campaigns { id name } } }',
      tenant.owner, { c: tenant.clientId });
    noErrors(performance);
    const [account] = performance.data!.clientEmailPerformance as { integrationId: string; revenue: string; campaigns: { id: string; name: string }[] }[];
    assert.equal(account!.integrationId, 'email-' + tenant.key);
    assert.equal(account!.revenue, '75');
    assert.deepEqual(account!.campaigns.map(campaign => campaign.name), ['Sale ' + tenant.key]);

    forbidden(await request('query($c: ID!) { clientEmailPerformance(clientId: $c) { integrationId } }', tenant.owner, { c: other.clientId }));
    // Another organization's email activity is not readable by its own id.
    const foreignActivity = await prisma.emailActivity.findFirstOrThrow({ where: { integrationId: 'email-' + other.key } });
    forbidden(await request('query($id: ID!) { emailActivityContent(activityId: $id) }', tenant.owner, { id: foreignActivity.id }));
    forbidden(await request('query($id: ID!) { emailActivityText(activityId: $id) { text } }', tenant.owner, { id: foreignActivity.id }));
    // Nor are the other organization's connected accounts listed.
    const integrations = await request('{ allIntegrations { id clientId } }', tenant.owner);
    noErrors(integrations);
    assert.ok((integrations.data!.allIntegrations as { clientId: string }[]).every(row => row.clientId.startsWith('client-' + tenant.key)));
  }
});

test('an organization-scoped argument cannot select another tenant\'s clients', async () => {
  for (const tenant of tenants) {
    const other = tenants.find(candidate => candidate !== tenant)!;
    // membership in the named organization is required, so a foreign id is refused outright.
    forbidden(await request('query($o: ID, $f: String!, $t: String!) { clientsOverview(organizationId: $o, from: $f, to: $t) { clientId } }',
      tenant.owner, { o: other.organizationId, f: RANGE.from, t: RANGE.to }));
    forbidden(await request('query($o: ID) { clients(organizationId: $o) { id } }', tenant.owner, { o: other.organizationId }));
    // Naming its own organization is the same set as omitting it.
    const named = await request('query($o: ID) { clients(organizationId: $o) { id } }', tenant.owner, { o: tenant.organizationId });
    noErrors(named);
    assert.deepEqual((named.data!.clients as { id: string }[]).map(client => client.id), [tenant.clientId, tenant.otherClientId]);
  }
});

test('another organization\'s alert ids in a batch read are ordinary empty results, not errors', async () => {
  const other = tenants[1]!;
  const tenant = tenants[0]!;
  // A filter naming a foreign client is answered with an empty page: the caller learns nothing,
  // including whether that client exists.
  const filtered = await request('query($c: ID) { notifications(first: 10, filter: { clientId: $c }) { edges { node { id } } } }',
    tenant.owner, { c: other.clientId });
  noErrors(filtered);
  assert.deepEqual(filtered.data!.notifications.edges, []);
  const markAll = await request('mutation($c: ID) { markAllNotificationsRead(filter: { clientId: $c }) }', tenant.owner, { c: other.clientId });
  noErrors(markAll);
  assert.equal(markAll.data!.markAllNotificationsRead, 0);
  assert.equal(await prisma.notificationReceipt.count({ where: { notificationId: { in: ['alert-b', 'health-b'] } } }), 0);
});
