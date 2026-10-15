import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';

import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'test.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
await sql.executeMultiple(await readFile('prisma/migrations/20260909154158_init/migration.sql', 'utf8'));
const { hashPassword } = await import('../src/auth.js');
await sql.execute({
  sql: 'INSERT INTO User (id,email,passwordHash,createdAt) VALUES (?,?,?,?)',
  args: ['legacy', 'legacy@example.test', await hashPassword('test-password'), Date.now()],
});
await sql.execute("INSERT INTO Dataset (id,userId,name,dataJson,createdAt) VALUES ('legacy-data','legacy','old','[]',0)");
await sql.execute("INSERT INTO AnalysisJob (id,userId,type,inputJson,outputJson,createdAt) VALUES ('legacy-job','legacy','STATS','{}','{}',0)");
await sql.execute("INSERT INTO RefreshToken (id,tokenHash,userId,expiresAt,createdAt) VALUES ('legacy-token','old-hash','legacy',9999999999999,0)");
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name) && name !== '20260909154158_init').sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { importMetrics, scaledDecimal } = await import('../src/services/metric-import.js');
const { metaDailyBatch } = await import('../src/services/meta-metric-mapping.js');
const { bootstrapAdmin } = await import('../src/services/admin-bootstrap.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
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
  { id: 'admin', email: 'admin@example.test', passwordHash: 'not-login-fixture' },
  { id: 'viewer', email: 'viewer@example.test', passwordHash: 'not-login-fixture' },
  { id: 'other', email: 'other@example.test', passwordHash: 'not-login-fixture' },
] });
await bootstrapAdmin('admin', 'admin@example.test');
await prisma.organizationMembership.createMany({ data: [
  { userId: 'admin', organizationId: 'org-move-fwd', role: 'OWNER' },
  { userId: 'viewer', organizationId: 'org-move-fwd', role: 'ANALYST' },
  { userId: 'other', organizationId: 'org-move-fwd', role: 'ANALYST' },
] });

const clients = [
  { id: 'client-a', name: 'A', reportingTimezone: 'America/Denver' },
  { id: 'client-b', name: 'B', reportingTimezone: 'UTC' },
];
await prisma.client.createMany({ data: clients.map(client => ({ ...client, organizationId: 'org-move-fwd' })) });
await prisma.clientMembership.createMany({ data: [
  { userId: 'viewer', clientId: 'client-a' }, { userId: 'other', clientId: 'client-b' },
] });
await prisma.integration.createMany({ data: [
  { id: 'meta-a', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'account-a', sourceTimezone: 'UTC', credentialRef: 'PRIVATE_REFERENCE' },
  { id: 'meta-b', clientId: 'client-b', platform: 'meta_ads', sourceAccountId: 'account-b', sourceTimezone: 'UTC' },
  { id: 'shop-a', clientId: 'client-a', platform: 'shopify', sourceAccountId: 'shop-a', sourceTimezone: 'UTC' },
  { id: 'dst', clientId: 'client-a', platform: 'meta_ads', sourceAccountId: 'dst', sourceTimezone: 'America/Denver' },
] });

function daily(value = '123.45', day = '2026-09-29', isMock = false) {
  const next = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString();
  return metaDailyBatch({ integrationId: 'meta-a', sourceAccountId: 'account-a',
    currency: 'USD', attributionKey: 'purchase:7d-click:1d-view:impression-time', isMock }, [{
    date: day, periodStart: day + 'T00:00:00Z', periodEnd: next,
    spend: value, impressions: '100', clicks: '10', conversions: '2.5', conversionValue: '250',
  }]);
}

const metricQuery = 'query($id: ID!, $mock: Boolean, $after: ID, $limit: Int) { metrics(integrationId:$id, metricKey:"ad_spend", granularity:"day", attributionKey:"none", currency:"USD", from:"2026-09-01T00:00:00Z", to:"2026-10-01T00:00:00Z", isMock:$mock, after:$after, limit:$limit) { id valueScaled scale isMock sourceKey } }';

test('migration preserves old records and defaults users to USER', async () => {
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: 'legacy' } })).role, 'USER');
  assert.equal(await prisma.dataset.count({ where: { id: 'legacy-data' } }), 1);
  assert.equal(await prisma.analysisJob.count({ where: { id: 'legacy-job' } }), 1);
  assert.equal(await prisma.refreshToken.count({ where: { id: 'legacy-token' } }), 1);
  noErrors(await request('mutation { login(email:"legacy@example.test", password:"test-password") { user { role } accessToken } }'));
});

test('signup defaults to unassigned USER and rejects role injection', async () => {
  noErrors(await request('mutation { signup(email:"new@example.test",password:"test-password") { user { id role } } }'));
  const user = await prisma.user.findUniqueOrThrow({ where: { email: 'new@example.test' }, include: { memberships: true } });
  assert.equal(user.role, 'USER'); assert.equal(user.memberships.length, 0);
  denied(await request('mutation { signup(email:"bad@example.test",password:"test-password",role:ADMIN) { accessToken } }'));
});

test('production signup is closed once any account exists unless ALLOW_PUBLIC_SIGNUP=true', async () => {
  const saved = { node: process.env.NODE_ENV, allow: process.env.ALLOW_PUBLIC_SIGNUP };
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_PUBLIC_SIGNUP;
    const closed = await request('mutation { signup(email:"stranger@example.test",password:"test-password") { accessToken } }');
    assert.equal(closed.errors?.[0].extensions?.code, 'FORBIDDEN');
    assert.equal(await prisma.user.count({ where: { email: 'stranger@example.test' } }), 0);
    process.env.ALLOW_PUBLIC_SIGNUP = 'true';
    noErrors(await request('mutation { signup(email:"opted-in@example.test",password:"test-password") { accessToken } }'));
  } finally {
    if (saved.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.node;
    if (saved.allow === undefined) delete process.env.ALLOW_PUBLIC_SIGNUP; else process.env.ALLOW_PUBLIC_SIGNUP = saved.allow;
  }
});

test('anonymous, nonexistent users, and foreign clients cannot read client data', async () => {
  denied(await request('{ clients { id } }'));
  denied(await request('{ clients { id } }', 'deleted-user'));
  const own = await request('{ clients { id } }', 'viewer');
  noErrors(own); assert.deepEqual(own.data?.clients, [{ id: 'client-a' }]);
  denied(await request('{ integrations(clientId:"client-b") { id } }', 'viewer'));
  denied(await request(metricQuery, 'viewer', { id: 'meta-b' }));
});

test('organization owner reads its clients without assignments; pagination and limits apply', async () => {
  const result = await request('{ clients(limit:1) { id } }', 'admin');
  noErrors(result); assert.deepEqual(result.data?.clients, [{ id: 'client-a' }]);
  const next = await request('{ clients(after:"client-a") { id } }', 'admin');
  assert.deepEqual(next.data?.clients, [{ id: 'client-b' }]);
  denied(await request('{ clients(limit:0) { id } }', 'admin'));
});

test('only organization managers create/update clients and assign analysts', async () => {
  const create = 'mutation { createClient(name:"C", reportingTimezone:"UTC") { id name } }';
  denied(await request(create, 'viewer'));
  const created = await request(create, 'admin'); noErrors(created);
  denied(await request('mutation { updateClient(id:"client-a",name:"changed",reportingTimezone:"UTC") { id } }', 'viewer'));
  const assign = 'mutation { setClientMembership(clientId:"client-b",userId:"viewer",assigned:true) }';
  denied(await request(assign, 'viewer'));
  noErrors(await request(assign, 'admin'));
  noErrors(await request('{ integrations(clientId:"client-b") { id } }', 'viewer'));
  noErrors(await request('mutation { setClientMembership(clientId:"client-b",userId:"viewer",assigned:false) }', 'admin'));
  denied(await request('{ integrations(clientId:"client-b") { id } }', 'viewer'));
});

test('client notes support CRUD, overlap filtering, and client-scoped access', async () => {
  const create = `mutation {
    createClientNote(clientId:"client-a",type:PROMO,title:"Holiday offer",body:"20% off",
      startDate:"2026-09-29T00:00:00Z",endDate:"2026-10-03T00:00:00Z",url:"https://example.test/promo") {
      id clientId type title startDate endDate createdBy
    }
  }`;
  denied(await request(create, 'other'));
  const created = await request(create, 'viewer');
  noErrors(created);
  const noteId = (created.data?.createClientNote as { id: string }).id;
  const overlapping = await request(
    '{ clientNotes(clientId:"client-a",from:"2026-10-02T00:00:00Z",to:"2026-10-04T00:00:00Z") { id title } }',
    'viewer',
  );
  noErrors(overlapping);
  assert.deepEqual(overlapping.data?.clientNotes, [{ id: noteId, title: 'Holiday offer' }]);
  const outside = await request(
    '{ clientNotes(clientId:"client-a",from:"2026-10-04T00:00:00Z",to:"2026-10-05T00:00:00Z") { id } }',
    'viewer',
  );
  noErrors(outside);
  assert.deepEqual(outside.data?.clientNotes, []);
  noErrors(await request(`mutation {
    updateClientNote(id:"${noteId}",type:SITE_TEST,title:"Checkout test",body:"Variant B",
      startDate:"2026-09-30T00:00:00Z",status:"RUNNING") { type title status endDate }
  }`, 'viewer'));
  noErrors(await request(`mutation { deleteClientNote(id:"${noteId}") }`, 'viewer'));
  denied(await request(`mutation { deleteClientNote(id:"${noteId}") }`, 'other'));
});

test('integration management requires an organization manager and account ownership is unique', async () => {
  const create = 'mutation { createIntegration(clientId:"client-a",platform:"shopify",sourceAccountId:"new-shop",sourceTimezone:"UTC") { id enabled } }';
  denied(await request(create, 'viewer')); noErrors(await request(create, 'admin'));
  denied(await request('mutation { createIntegration(clientId:"client-b",platform:"meta_ads",sourceAccountId:"account-a",sourceTimezone:"UTC") { id } }', 'admin'));
  denied(await request('mutation { setIntegrationEnabled(id:"meta-a",enabled:false) { id } }', 'viewer'));
  denied(await request('mutation { createIntegration(clientId:"client-a",platform:"unknown",sourceAccountId:"x",sourceTimezone:"UTC") { id } }', 'admin'));
});

test('same JWT loses access after client unassignment or organization role demotion', async () => {
  const jwt = signAccessToken('viewer');
  const uid = userIdFromAuthHeader('Bearer ' + jwt);
  await prisma.clientMembership.delete({ where: { userId_clientId: { userId: 'viewer', clientId: 'client-a' } } });
  denied(await request('{ integrations(clientId:"client-a") { id } }', uid));
  await prisma.clientMembership.create({ data: { userId: 'viewer', clientId: 'client-a' } });
  await prisma.organizationMembership.update({
    where: { userId_organizationId: { userId: 'admin', organizationId: 'org-move-fwd' } }, data: { role: 'ANALYST' },
  });
  denied(await request('{ integrations(clientId:"client-b") { id } }', 'admin'));
  await prisma.organizationMembership.update({
    where: { userId_organizationId: { userId: 'admin', organizationId: 'org-move-fwd' } }, data: { role: 'OWNER' },
  });
});

test('bootstrap refuses incorrect identity and a second admin', async () => {
  await assert.rejects(bootstrapAdmin('viewer', 'viewer@example.test'), /already exists/);
  await prisma.user.update({ where: { id: 'admin' }, data: { role: 'USER' } });
  await assert.rejects(bootstrapAdmin('viewer', 'wrong@example.test'), /must match/);
  await bootstrapAdmin('admin', 'admin@example.test');
});

test('safe metadata excludes credentials; GraphQL has no metric writer or role setter', async () => {
  const result = await request('{ integrations(clientId:"client-a") { id platform enabled } }', 'admin');
  noErrors(result); assert.ok(!JSON.stringify(result).includes('PRIVATE_REFERENCE'));
  denied(await request('{ integrations(clientId:"client-a") { credentialRef } }', 'admin'));
  denied(await request('mutation { importMetrics { imported } }', 'admin'));
  denied(await request('mutation { setRole(userId:"viewer",role:ADMIN) }', 'viewer'));
});

test('daily imports retry safely, correct values, and preserve separate dates', async () => {
  await importMetrics(daily()); await importMetrics(daily());
  assert.equal(await prisma.metric.count({ where: { integrationId: 'meta-a' } }), 5);
  await importMetrics(daily('124.45')); await importMetrics(daily('200', '2026-09-30'));
  assert.equal(await prisma.metric.count({ where: { integrationId: 'meta-a' } }), 10);
  const result = await request(metricQuery, 'viewer', { id: 'meta-a', limit: 1 });
  noErrors(result);
  const rows = result.data?.metrics as { id: string; valueScaled: string }[];
  assert.equal(rows[0].valueScaled, '124450000');
  const next = await request(metricQuery, 'viewer', { id: 'meta-a', after: rows[0].id, limit: 1 });
  assert.equal((next.data?.metrics as { valueScaled: string }[])[0].valueScaled, '200000000');
});

test('real queries exclude mock rows and fractional conversions remain exact', async () => {
  await importMetrics(daily('999', '2026-09-29', true));
  const real = await request(metricQuery, 'viewer', { id: 'meta-a' });
  assert.equal((real.data?.metrics as unknown[]).length, 2);
  const mock = await request(metricQuery, 'viewer', { id: 'meta-a', mock: true });
  assert.equal((mock.data?.metrics as { valueScaled: string }[])[0].valueScaled, '999000000');
  const row = await prisma.metric.findFirstOrThrow({ where: { metricKey: 'conversions', isMock: false } });
  assert.equal(row.valueScaled, 2500000n);
});

test('attribution variants do not overwrite each other', async () => {
  const batch = daily();
  batch.observations = batch.observations.filter(row => row.metricKey === 'conversions');
  batch.observations[0].attributionKey = 'purchase:1d-click:click-time';
  await importMetrics(batch);
  assert.equal(await prisma.metric.count({ where: {
    integrationId: 'meta-a', metricKey: 'conversions', sourceKey: 'day:2026-09-29', isMock: false,
  } }), 2);
});

test('invalid batches roll back, and wrong/disabled accounts cannot import', async () => {
  const before = await prisma.metric.count();
  const bad = daily('1', '2026-09-28'); bad.observations[4].value = '-1';
  await assert.rejects(importMetrics(bad)); assert.equal(await prisma.metric.count(), before);
  const duplicate = daily(); duplicate.observations.push(duplicate.observations[0]);
  await assert.rejects(importMetrics(duplicate), /Duplicate/);
  const wrong = daily(); wrong.sourceAccountId = 'account-b';
  await assert.rejects(importMetrics(wrong), /mismatched/);
  await request('mutation { setIntegrationEnabled(id:"meta-a",enabled:false) { id } }', 'admin');
  await assert.rejects(importMetrics(daily()), /Disabled/);
  await request('mutation { setIntegrationEnabled(id:"meta-a",enabled:true) { id } }', 'admin');
  const wrongDay = daily(); wrongDay.observations[0].sourceKey = 'day:2026-09-30';
  await assert.rejects(importMetrics(wrongDay), /same source day/);
});

test('exact values above Number.MAX_SAFE_INTEGER round-trip through SQLite and GraphQL', async () => {
  const batch = daily('9007199254.740993', '2026-09-27');
  batch.observations = batch.observations.slice(0, 1);
  await importMetrics(batch);
  const row = await prisma.metric.findFirstOrThrow({ where: { sourceKey: 'day:2026-09-27' } });
  assert.equal(row.valueScaled, 9007199254740993n);
  const response = await request(metricQuery, 'viewer', { id: 'meta-a' });
  noErrors(response);
  assert.ok(JSON.stringify(response).includes('9007199254740993'));
  assert.throws(() => scaledDecimal('9223372036854.775808', 6), /64-bit/);
  assert.throws(() => scaledDecimal('1.1234567', 6), /precision/);
});

test('source-day validation accepts DST 23/25-hour days and rejects fixed wrong boundaries', async () => {
  for (const [date, start, end] of [
    ['2026-03-08', '2026-03-08T07:00:00Z', '2026-03-09T06:00:00Z'],
    ['2026-11-01', '2026-11-01T06:00:00Z', '2026-11-02T07:00:00Z'],
  ]) {
    const batch = daily();
    batch.integrationId = 'dst'; batch.sourceAccountId = 'dst'; batch.observations = batch.observations.slice(0, 1);
    Object.assign(batch.observations[0], { sourceKey: 'day:' + date, periodStart: start, periodEnd: end });
    await importMetrics(batch);
    batch.observations[0].periodEnd = new Date(Date.parse(start) + 86400000).toISOString();
    await assert.rejects(importMetrics(batch));
  }
});

test('refunds remain separate events; corrected dates update instead of duplicating', async () => {
  const batch = { integrationId: 'shop-a', platform: 'shopify' as const, sourceAccountId: 'shop-a', isMock: false,
    observations: ['refund:1', 'refund:2'].map(sourceKey => ({
      metricKey: 'refund_amount' as const, granularity: 'event' as const, sourceKey,
      periodStart: '2026-09-29T12:00:00Z', attributionKey: 'none', value: '10', currency: 'USD',
    })) };
  await importMetrics(batch);
  batch.observations[0].periodStart = '2026-09-30T12:00:00Z';
  await importMetrics(batch);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'shop-a' } }), 2);
  const row = await prisma.metric.findFirstOrThrow({ where: { sourceKey: 'refund:1' } });
  assert.equal(row.periodStart.toISOString(), '2026-09-30T12:00:00.000Z');
});

test('existing personal datasets/jobs remain owned and refresh still works', async () => {
  noErrors(await request('mutation { createDataset(name:"mine",dataJson:"[]") { id } }', 'viewer'));
  const admin = await request('{ datasets { id } jobs { id } }', 'admin');
  assert.deepEqual(admin.data?.datasets, []); assert.deepEqual(admin.data?.jobs, []);
  const login = await request('mutation { login(email:"legacy@example.test",password:"test-password") { refreshToken } }');
  const refreshToken = (login.data?.login as { refreshToken: string }).refreshToken;
  noErrors(await request('mutation($token:String!){refresh(refreshToken:$token){accessToken}}', null, { token: refreshToken }));
});


test('one series cannot mix event and daily grain; missing rows are not erased', async () => {
  const event = { integrationId: 'shop-a', platform: 'shopify' as const, sourceAccountId: 'shop-a', isMock: false,
    observations: [{ metricKey: 'order_revenue' as const, granularity: 'event' as const,
      sourceKey: 'order:1', periodStart: '2026-09-29T12:00:00Z', attributionKey: 'none', value: '15', currency: 'USD' }] };
  await importMetrics(event);
  await assert.rejects(importMetrics({ ...event, observations: [{
    ...event.observations[0], granularity: 'day', sourceKey: 'day:2026-09-29',
    periodStart: '2026-09-29T00:00:00Z', periodEnd: '2026-09-30T00:00:00Z',
  }] }), /different granularity/);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'shop-a', metricKey: 'order_revenue' } }), 1);
  const before = await prisma.metric.count({ where: { integrationId: 'meta-a' } });
  const subset = daily('0'); subset.observations = subset.observations.slice(0, 1);
  await importMetrics(subset);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'meta-a' } }), before);
});

test('normalization rejects derived/live metrics, missing currency and imprecise input', async () => {
  for (const metricKey of ['roas', 'inventory', 'followers']) {
    const batch = daily();
    (batch.observations[0] as { metricKey: string }).metricKey = metricKey;
    await assert.rejects(importMetrics(batch), /Unsupported metric/);
  }
  const noCurrency = daily(); delete noCurrency.observations[0].currency;
  await assert.rejects(importMetrics(noCurrency), /currency/);
  const floating = daily();
  (floating.observations[0] as unknown as { value: number }).value = 1.1;
  await assert.rejects(importMetrics(floating), /decimal strings/);
});

test('HTTP bearer-token path returns scoped data and rejects missing/invalid tokens', async () => {
  const { startStandaloneServer } = await import('@apollo/server/standalone');
  const httpServer = new ApolloServer({ typeDefs, resolvers });
  const { url } = await startStandaloneServer(httpServer, {
    listen: { host: '127.0.0.1', port: 0 },
    context: async ({ req }) => ({ userId: userIdFromAuthHeader(req.headers.authorization) }),
  });
  try {
    const send = async (token?: string) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify({ query: '{ clients { id } }' }),
      });
      return await response.json() as { data?: { clients: { id: string }[] }; errors?: unknown[] };
    };
    const token = signAccessToken('viewer');
    assert.deepEqual((await send(token)).data?.clients, [{ id: 'client-a' }]);
    assert.ok((await send()).errors?.length);
    assert.ok((await send('invalid')).errors?.length);
    await prisma.clientMembership.delete({ where: { userId_clientId: { userId: 'viewer', clientId: 'client-a' } } });
    assert.deepEqual((await send(token)).data?.clients, []);
    await prisma.clientMembership.create({ data: { userId: 'viewer', clientId: 'client-a' } });
  } finally {
    await httpServer.stop();
  }
});

test('PR9 Meta fixtures import through PR10 with scoped reads and mock isolation over HTTP', async () => {
  const { getMetaAdsInsights } = await import('../src/services/meta-ads.js');
  const days = await getMetaAdsInsights();
  const batch = metaDailyBatch({ integrationId: 'meta-a', sourceAccountId: 'account-a',
    currency: 'USD', attributionKey: 'purchase:7d-click:1d-view:impression-time', isMock: true },
  days.map(day => ({
    date: day.date, periodStart: day.date + 'T00:00:00Z',
    periodEnd: new Date(Date.parse(day.date + 'T00:00:00Z') + 86400000).toISOString(),
    // String conversion is safe for these synthetic fixtures only. Live Meta
    // decimal text and account timezone must come from the provider contract.
    spend: String(day.spend), impressions: String(day.impressions), clicks: String(day.clicks),
    conversions: String(day.conversions), conversionValue: String(day.conversionValue),
  })));
  await importMetrics(batch);
  await importMetrics(batch);
  const stored = await prisma.metric.findMany({ where: { integrationId: 'meta-a', isMock: true } });
  assert.equal(stored.length, days.length * 5);
  assert.ok(stored.every(row => !['roas', 'cpa'].includes(row.metricKey)));
  for (const day of days) {
    const row = stored.find(row => row.sourceKey === 'day:' + day.date && row.metricKey === 'ad_spend');
    assert.ok(row);
    assert.equal(row.valueScaled, scaledDecimal(String(day.spend), row.scale));
  }

  const { startStandaloneServer } = await import('@apollo/server/standalone');
  const httpServer = new ApolloServer({ typeDefs, resolvers });
  const { url } = await startStandaloneServer(httpServer, {
    listen: { host: '127.0.0.1', port: 0 },
    context: async ({ req }) => ({ userId: userIdFromAuthHeader(req.headers.authorization) }),
  });
  const query = `{
    metaAdsInsights { date spend roas cpa isMock }
    clients { id }
    mock: metrics(integrationId:"meta-a", metricKey:"ad_spend", granularity:"day",
      attributionKey:"none", currency:"USD", from:"2026-09-24T00:00:00Z", to:"2026-10-01T00:00:00Z", isMock:true) {
      sourceKey valueScaled scale isMock
    }
    real: metrics(integrationId:"meta-a", metricKey:"ad_spend", granularity:"day",
      attributionKey:"none", currency:"USD", from:"2026-09-24T00:00:00Z", to:"2026-10-01T00:00:00Z") { isMock }
  }`;
  async function send(userId?: string) {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json',
        ...(userId ? { authorization: 'Bearer ' + signAccessToken(userId) } : {}) },
      body: JSON.stringify({ query }),
    });
    return await response.json() as { errors?: unknown[]; data?: {
      metaAdsInsights: { date: string; spend: number; roas: number; cpa: number; isMock: boolean }[];
      clients: { id: string }[];
      mock: { sourceKey: string; valueScaled: string; scale: number; isMock: boolean }[];
      real: { isMock: boolean }[];
    } };
  }
  try {
    for (const user of ['viewer', 'admin']) {
      const result = await send(user);
      assert.equal(result.errors, undefined);
      assert.ok(result.data);
      assert.equal(result.data.metaAdsInsights.length, 7);
      assert.equal(result.data.mock.length, 7);
      assert.ok(result.data.mock.every(row => row.isMock));
      assert.ok(result.data.real.every(row => !row.isMock));
      for (const day of result.data.metaAdsInsights) {
        const row = result.data.mock.find(row => row.sourceKey === 'day:' + day.date);
        assert.ok(row);
        assert.equal(row.valueScaled, scaledDecimal(String(day.spend), row.scale).toString());
      }
      assert.equal(result.data.clients.length, user === 'viewer' ? 1 : 3);
    }
    assert.ok((await send('other')).errors?.length);
    assert.ok((await send()).errors?.length);
    await prisma.clientMembership.delete({ where: { userId_clientId: { userId: 'viewer', clientId: 'client-a' } } });
    try { assert.ok((await send('viewer')).errors?.length); }
    finally { await prisma.clientMembership.create({ data: { userId: 'viewer', clientId: 'client-a' } }); }
  } finally { await httpServer.stop(); }
});
