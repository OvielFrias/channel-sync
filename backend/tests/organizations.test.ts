import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'organizations.db').replaceAll('\\', '/');
const migration = '20261008000000_organizations';
const legacyRoot = path.join(folder, 'pre-organization');
const legacySchema = path.join(legacyRoot, 'prisma', 'schema.prisma');
await mkdir(path.join(legacyRoot, 'prisma', 'migrations'), { recursive: true });
await cp('prisma/schema.prisma', legacySchema);
await cp('prisma/migrations/migration_lock.toml', path.join(legacyRoot, 'prisma', 'migrations', 'migration_lock.toml'));
for (const name of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name) && name < migration).sort()) {
  await cp(`prisma/migrations/${name}`, path.join(legacyRoot, 'prisma', 'migrations', name), { recursive: true });
}
await writeFile(path.join(folder, 'organizations.db'), '');
function deploy(schema: string, cwd: string) {
  const result = spawnSync(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', schema], {
    cwd, env: { ...process.env }, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
}
deploy(legacySchema, legacyRoot);
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });

// Upgrade an actual pre-organization database with every existing ownership path.
await sql.executeMultiple(`
  INSERT INTO User (id,email,passwordHash,role) VALUES
    ('old-admin','owner@example.test','x','ADMIN'),
    ('analyst','analyst@example.test','x','USER'),
    ('unassigned','unassigned@example.test','x','USER');
  INSERT INTO Client (id,name,reportingTimezone,updatedAt) VALUES
    ('old-a','A','UTC',0), ('old-b','B','UTC',0);
  INSERT INTO ClientMembership (userId,clientId) VALUES ('analyst','old-a'),('old-admin','old-b');
  INSERT INTO Integration (id,clientId,platform,sourceAccountId,sourceTimezone,updatedAt) VALUES
    ('old-meta','old-a','meta_ads','old-account','UTC',0),
    ('old-shop','old-a','shopify','old-shop.myshopify.com','UTC',0);
  INSERT INTO Metric (id,integrationId,metricKey,granularity,periodStart,periodEnd,sourceKey,attributionKey,valueScaled,scale,unit,currency,isMock)
    VALUES ('old-metric','old-meta','ad_spend','day','1970-01-01T00:00:00.000Z','1970-01-02T00:00:00.000Z','day:1970-01-01','none',9007199254740993,6,'currency','USD',0);
  INSERT INTO ShopifyCredential (id,integrationId,clientId,encryptedClientSecret,encryptedAccessToken,updatedAt)
    VALUES ('old-secret','old-shop','old-a','encrypted-app','encrypted-token',0);
  INSERT INTO ClientNote (id,clientId,type,title,body,startDate,endDate,createdBy,updatedAt)
    VALUES ('old-note','old-a','PROMO','Old promo','Preserve me','1970-01-01T00:00:00.000Z','1970-01-02T00:00:00.000Z','analyst',0);
  INSERT INTO Dataset (id,userId,name,dataJson) VALUES ('old-data','analyst','Personal','[]');
  INSERT INTO AnalysisJob (id,userId,type,inputJson,outputJson) VALUES ('old-job','analyst','STATS','{}','{}');
  INSERT INTO RefreshToken (id,tokenHash,userId,expiresAt) VALUES ('old-token','hash','analyst',9999999999999);
`);
sql.close();
deploy(path.resolve('prisma/schema.prisma'), process.cwd());
const upgraded = createClient({ url: process.env.DATABASE_URL });
assert.equal((await upgraded.execute('PRAGMA foreign_key_check')).rows.length, 0);
upgraded.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const { seedDemoEnvironment } = await import('../src/services/seed-data.js');
const server = new ApolloServer({ typeDefs, resolvers });
const { url } = await startStandaloneServer(server, {
  listen: { host: '127.0.0.1', port: 0 },
  context: async ({ req }) => ({ userId: userIdFromAuthHeader(req.headers.authorization) }),
});
after(async () => { await server.stop(); await prisma.$disconnect(); });

await prisma.organization.create({ data: { id: 'org-b', name: 'Other agency' } });
await prisma.user.createMany({ data: [
  { id: 'org-admin', email: 'org-admin@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
  { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'org-admin', organizationId: 'org-move-fwd', role: 'ADMIN' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.create({ data: { id: 'foreign', organizationId: 'org-b', name: 'Foreign', reportingTimezone: 'UTC' } });
// Even a stale or incorrectly provisioned client assignment cannot cross orgs.
await prisma.clientMembership.create({ data: { userId: 'analyst', clientId: 'foreign' } });
await prisma.integration.create({ data: {
  id: 'foreign-meta', clientId: 'foreign', platform: 'meta_ads', sourceAccountId: 'foreign-account', sourceTimezone: 'UTC',
} });
await prisma.clientNote.create({ data: {
  id: 'foreign-note', clientId: 'foreign', type: 'PROMO', title: 'Private', body: 'Private',
  startDate: new Date(0), createdBy: 'owner-b',
} });

async function request(query: string, userId?: string, variables?: Record<string, unknown>) {
  const response = await fetch(url, {
    method: 'POST', headers: {
      'content-type': 'application/json',
      ...(userId ? { authorization: 'Bearer ' + signAccessToken(userId) } : {}),
    }, body: JSON.stringify({ query, variables }),
  });
  return await response.json() as {
    data?: {
      clients?: { id: string; organizationId: string }[];
      metrics?: { id: string; valueScaled: string }[];
      createClient?: { organizationId: string };
      organizations?: { id: string; name: string; myRole: string; memberCount: number; clientCount: number }[];
      organizationMembers?: { userId: string; email: string; role: string }[];
      createOrganization?: { id: string; name: string; myRole: string; memberCount: number; clientCount: number };
      setOrganizationMember?: { userId: string; email: string; role: string };
      removeOrganizationMember?: boolean;
    };
    errors?: { message?: string; extensions?: { code?: string } }[];
  };
}
function allowed(result: Awaited<ReturnType<typeof request>>) { assert.equal(result.errors, undefined); }
function denied(result: Awaited<ReturnType<typeof request>>) { assert.ok(result.errors?.length); }
const metrics = `query($id: ID!) { metrics(integrationId:$id,metricKey:"ad_spend",granularity:"day",
  attributionKey:"none",currency:"USD",from:"1970-01-01T00:00:00Z",to:"1970-01-02T00:00:00Z") { id valueScaled } }`;

test('organization migration preserves client trees, credentials, exact metrics and personal data', async () => {
  assert.equal((await prisma.organization.findUniqueOrThrow({ where: { id: 'org-move-fwd' } })).name, 'Move Fwd');
  assert.equal((await prisma.client.findUniqueOrThrow({ where: { id: 'old-a' } })).organizationId, 'org-move-fwd');
  assert.equal((await prisma.organizationMembership.findUniqueOrThrow({
    where: { userId_organizationId: { userId: 'old-admin', organizationId: 'org-move-fwd' } },
  })).role, 'OWNER');
  assert.equal((await prisma.organizationMembership.findUniqueOrThrow({
    where: { userId_organizationId: { userId: 'analyst', organizationId: 'org-move-fwd' } },
  })).role, 'ANALYST');
  assert.equal(await prisma.organizationMembership.count({ where: { userId: 'unassigned' } }), 0);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: 'old-admin' } })).role, 'ADMIN');
  assert.equal((await prisma.metric.findUniqueOrThrow({ where: { id: 'old-metric' } })).valueScaled, 9007199254740993n);
  assert.equal((await prisma.shopifyCredential.findUniqueOrThrow({ where: { id: 'old-secret' } })).encryptedAccessToken, 'encrypted-token');
  assert.equal((await prisma.clientNote.findUniqueOrThrow({ where: { id: 'old-note' } })).body, 'Preserve me');
  assert.equal(await prisma.clientMembership.count({ where: { clientId: { in: ['old-a', 'old-b'] } } }), 2);
  assert.equal(await prisma.dataset.count({ where: { id: 'old-data' } }), 1);
  assert.equal(await prisma.analysisJob.count({ where: { id: 'old-job' } }), 1);
  assert.equal(await prisma.refreshToken.count({ where: { id: 'old-token' } }), 1);
  await assert.rejects(prisma.organization.delete({ where: { id: 'org-move-fwd' } }));
});

test('HTTP analyst sees only assigned clients in its organization; platform role has no bypass', async () => {
  const result = await request('{ clients { id organizationId } }', 'analyst');
  allowed(result); assert.deepEqual(result.data?.clients, [{ id: 'old-a', organizationId: 'org-move-fwd' }]);
  for (const clientId of ['old-b', 'foreign']) {
    denied(await request(`{ integrations(clientId:"${clientId}") { id } }`, 'analyst'));
    denied(await request(`{ clientNotes(clientId:"${clientId}",from:"1970-01-01T00:00:00Z",to:"1970-01-02T00:00:00Z") { id } }`, 'analyst'));
  }
  const own = await request(metrics, 'analyst', { id: 'old-meta' });
  allowed(own); assert.deepEqual(own.data?.metrics, [{ id: 'old-metric', valueScaled: '9007199254740993' }]);
  denied(await request(metrics, 'analyst', { id: 'foreign-meta' }));
  for (const user of ['unassigned', 'operator']) {
    assert.deepEqual((await request('{ clients { id } }', user)).data?.clients, []);
    denied(await request(metrics, user, { id: 'old-meta' }));
  }
  denied(await request('{ clients { id } }'));
});

test('organization OWNER and ADMIN read all own clients but cannot read other organizations', async () => {
  for (const user of ['old-admin', 'org-admin']) {
    const result = await request('{ clients { id } }', user);
    allowed(result); assert.deepEqual(result.data?.clients, [{ id: 'old-a' }, { id: 'old-b' }]);
    denied(await request('{ integrations(clientId:"foreign") { id } }', user));
    denied(await request(metrics, user, { id: 'foreign-meta' }));
  }
  assert.deepEqual((await request('{ clients { id } }', 'owner-b')).data?.clients, [{ id: 'foreign' }]);
});

test('organization removal and demotion revoke reads and writes with the same JWT identity', async () => {
  const token = signAccessToken('analyst');
  const userId = userIdFromAuthHeader('Bearer ' + token)!;
  const key = { userId: 'analyst', organizationId: 'org-move-fwd' };
  await prisma.organizationMembership.delete({ where: { userId_organizationId: key } });
  try {
    denied(await request(metrics, userId, { id: 'old-meta' }));
    for (const query of [
      'mutation { createClientNote(clientId:"old-a",type:PROMO,title:"No",body:"No",startDate:"1970-01-01T00:00:00Z") { id } }',
      'mutation { updateClientNote(id:"old-note",type:PROMO,title:"No",body:"No",startDate:"1970-01-01T00:00:00Z") { id } }',
      'mutation { deleteClientNote(id:"old-note") }',
    ]) assert.equal((await request(query, userId)).errors?.[0].extensions?.code, 'FORBIDDEN');
    assert.equal((await prisma.clientNote.findUniqueOrThrow({ where: { id: 'old-note' } })).title, 'Old promo');
  }
  finally { await prisma.organizationMembership.create({ data: { ...key, role: 'ANALYST' } }); }
  const ownerKey = { userId: 'old-admin', organizationId: 'org-move-fwd' };
  await prisma.organizationMembership.update({ where: { userId_organizationId: ownerKey }, data: { role: 'ANALYST' } });
  try {
    denied(await request('mutation { updateClient(id:"old-a",name:"No",reportingTimezone:"UTC") { id } }', 'old-admin'));
    denied(await request(metrics, 'old-admin', { id: 'old-meta' }));
  } finally { await prisma.organizationMembership.update({ where: { userId_organizationId: ownerKey }, data: { role: 'OWNER' } }); }
});

test('organization managers control only own client resources and cannot assign foreign users', async () => {
  allowed(await request('mutation { updateClient(id:"old-a",name:"A updated",reportingTimezone:"UTC") { id } }', 'org-admin'));
  denied(await request('mutation { updateClient(id:"foreign",name:"No",reportingTimezone:"UTC") { id } }', 'old-admin'));
  denied(await request('mutation { createClient(name:"No",reportingTimezone:"UTC",organizationId:"org-b") { id } }', 'old-admin'));
  denied(await request('mutation { createClient(name:"No",reportingTimezone:"UTC",organizationId:"org-move-fwd") { id } }', 'operator'));
  denied(await request('mutation { setClientMembership(clientId:"old-a",userId:"owner-b",assigned:true) }', 'org-admin'));
  denied(await request('mutation { setClientMembership(clientId:"foreign",userId:"analyst",assigned:false) }', 'org-admin'));
  const createIntegration = 'mutation { createIntegration(clientId:"foreign",platform:"meta_ads",sourceAccountId:"no",sourceTimezone:"UTC") { id } }';
  denied(await request(createIntegration, 'org-admin'));
  denied(await request('mutation { setIntegrationEnabled(id:"foreign-meta",enabled:false) { id } }', 'old-admin'));
  denied(await request('mutation { deleteClientNote(id:"foreign-note") }', 'old-admin'));
  denied(await request('mutation { updateClientNote(id:"foreign-note",type:PROMO,title:"No",body:"No",startDate:"1970-01-01T00:00:00Z") { id } }', 'org-admin'));
  denied(await request('mutation { createClientNote(clientId:"foreign",type:PROMO,title:"No",body:"No",startDate:"1970-01-01T00:00:00Z") { id } }', 'analyst'));
  // These must fail authorization before reaching provider credentials/fetching.
  for (const mutation of ['syncShopifyOrders', 'syncShopifyDailyMetrics']) {
    const result = await request(`mutation { ${mutation}(integrationId:"old-shop") { metricsImported } }`, 'owner-b');
    assert.equal(result.errors?.[0].extensions?.code, 'FORBIDDEN');
  }
  const sync = await request('mutation { syncMetaInsights(integrationId:"foreign-meta",isMock:true) }', 'old-admin');
  assert.equal(sync.errors?.[0].extensions?.code, 'FORBIDDEN');
  allowed(await request('mutation { setIntegrationEnabled(id:"old-meta",enabled:true) { id } }', 'org-admin'));
});

test('client creation requires a managed organization and rejects ambiguous defaults', async () => {
  const single = await request('mutation { createClient(name:"Single",reportingTimezone:"UTC") { organizationId } }', 'org-admin');
  allowed(single); assert.equal(single.data?.createClient?.organizationId, 'org-move-fwd');
  await prisma.organizationMembership.create({ data: { userId: 'org-admin', organizationId: 'org-b', role: 'ADMIN' } });
  try {
    const ambiguous = await request('mutation { createClient(name:"Ambiguous",reportingTimezone:"UTC") { id } }', 'org-admin');
    assert.equal(ambiguous.errors?.[0].extensions?.code, 'BAD_USER_INPUT');
    const explicit = await request('mutation { createClient(name:"Explicit",reportingTimezone:"UTC",organizationId:"org-b") { organizationId } }', 'org-admin');
    allowed(explicit); assert.equal(explicit.data?.createClient?.organizationId, 'org-b');
  } finally { await prisma.organizationMembership.delete({ where: { userId_organizationId: { userId: 'org-admin', organizationId: 'org-b' } } }); }
});

test('cross-organization Shopify reads fail before accessing provider data', async () => {
  for (const user of ['owner-b', 'operator']) {
    for (const query of [
      '{ shopifyOrders(integrationId:"old-shop") { id } }',
      '{ shopifyDailyStats(integrationId:"old-shop",from:"2026-10-01",to:"2026-10-02") { day } }',
    ]) assert.equal((await request(query, user)).errors?.[0].extensions?.code, 'FORBIDDEN');
  }
});

test('org managers cannot claim accounts and operator collisions hide global account bindings', async () => {
  const claim = 'mutation($client: ID!, $account: String!) { createIntegration(clientId:$client,platform:"meta_ads",sourceAccountId:$account,sourceTimezone:"UTC") { id } }';
  for (const account of ['unclaimed-account', 'old-account']) {
    const result = await request(claim, 'owner-b', { client: 'foreign', account });
    assert.equal(result.errors?.[0].extensions?.code, 'FORBIDDEN');
    assert.equal(result.errors?.[0].message, 'Forbidden');
  }
  assert.equal(await prisma.integration.count({ where: { sourceAccountId: 'unclaimed-account' } }), 0);
  const collision = await request(claim, 'old-admin', { client: 'old-a', account: 'foreign-account' });
  assert.equal(collision.errors?.[0].extensions?.code, 'FORBIDDEN');
  assert.equal(collision.errors?.[0].message, 'Client or resource unavailable');
  assert.equal((await prisma.integration.findUniqueOrThrow({ where: { id: 'foreign-meta' } })).clientId, 'foreign');
  allowed(await request(claim, 'old-admin', { client: 'old-a', account: 'operator-approved' }));
});

test('platform-admin demo seeding is isolated from migrated real clients and idempotent', async () => {
  await prisma.client.create({ data: { id: 'foreign-demo-name', organizationId: 'org-b', name: 'Move Fwd Brand A', reportingTimezone: 'UTC' } });
  const realClients = await prisma.client.count({ where: { organizationId: 'org-move-fwd' } });
  allowed(await request('mutation { seedDemoData }', 'operator'));
  const clientCount = await prisma.client.count();
  const metricCount = await prisma.metric.count();
  await seedDemoEnvironment();
  assert.equal(await prisma.client.count(), clientCount);
  assert.equal(await prisma.metric.count(), metricCount);
  const seededUser = await prisma.user.findUniqueOrThrow({ where: { email: 'user@example.com' } });
  const result = await request('{ clients { organizationId } }', seededUser.id);
  allowed(result); assert.equal(result.data?.clients?.length, 2);
  assert.ok(result.data?.clients?.every(client => client.organizationId === 'org-channelsync-demo'));
  assert.equal(await prisma.client.count({ where: { organizationId: 'org-move-fwd' } }), realClients);
  const seededAdmin = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  assert.equal(await prisma.organizationMembership.count({ where: { userId: seededAdmin.id, organizationId: 'org-move-fwd' } }), 0);
  denied(await request(metrics, seededAdmin.id, { id: 'old-meta' }));
  assert.equal(await prisma.integration.count({ where: { clientId: 'foreign-demo-name' } }), 0);
});

test('demo seed refuses identities already attached to a real organization without resetting their password', async () => {
  const demo = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  await prisma.organizationMembership.create({ data: { userId: demo.id, organizationId: 'org-b', role: 'OWNER' } });
  const counts = { clients: await prisma.client.count(), metrics: await prisma.metric.count() };
  await assert.rejects(seedDemoEnvironment(), /Demo identities belong to another organization/);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: demo.id } })).passwordHash, demo.passwordHash);
  assert.equal(await prisma.client.count(), counts.clients);
  assert.equal(await prisma.metric.count(), counts.metrics);
  await prisma.organizationMembership.delete({ where: { userId_organizationId: { userId: demo.id, organizationId: 'org-b' } } });
  await prisma.organizationMembership.delete({ where: { userId_organizationId: { userId: demo.id, organizationId: 'org-channelsync-demo' } } });
  try {
    await assert.rejects(seedDemoEnvironment(), /Demo identities belong to another organization/);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: demo.id } })).passwordHash, demo.passwordHash);
  } finally {
    await prisma.organizationMembership.create({ data: { userId: demo.id, organizationId: 'org-channelsync-demo', role: 'OWNER' } });
  }
});

test('end-to-end: create an organization, add an analyst, create clients, assign one (#21)', async () => {
  await prisma.user.createMany({ data: [
    { id: 'new-owner', email: 'new-owner@example.test', passwordHash: 'x' },
    { id: 'new-analyst', email: 'new-analyst@example.test', passwordHash: 'x' },
    { id: 'new-coowner', email: 'new-coowner@example.test', passwordHash: 'x' },
  ] });

  // The creator of an organization becomes its OWNER, and it is selectable with counts.
  const created = await request(`mutation($name: String!) {
    createOrganization(name: $name) { id name myRole memberCount clientCount } }`, 'new-owner', { name: 'New Agency' });
  allowed(created);
  const organizationId = created.data!.createOrganization!.id;
  assert.equal(created.data!.createOrganization!.name, 'New Agency');
  assert.equal(created.data!.createOrganization!.myRole, 'OWNER');
  assert.equal(created.data!.createOrganization!.memberCount, 1);
  assert.equal(created.data!.createOrganization!.clientCount, 0);
  const selected = await request('{ organizations { id name myRole memberCount clientCount } }', 'new-owner');
  allowed(selected); assert.deepEqual(selected.data!.organizations, [
    { id: organizationId, name: 'New Agency', myRole: 'OWNER', memberCount: 1, clientCount: 0 },
  ]);
  // An organization manager who also manages a second organization must disambiguate.
  const addToOther = `mutation { setOrganizationMember(organizationId:"org-b",email:"new-owner@example.test",role:ADMIN) { role } }`;
  allowed(await request(addToOther, 'owner-b'));
  try {
    const ambiguous = await request('mutation { createClient(name:"Ambiguous",reportingTimezone:"UTC") { id } }', 'new-owner');
    assert.equal(ambiguous.errors?.[0].extensions?.code, 'BAD_USER_INPUT');
    const explicit = await request('mutation($o: ID!) { createClient(name:"In other org",reportingTimezone:"UTC",organizationId:$o) { organizationId } }',
      'new-owner', { o: 'org-b' });
    allowed(explicit); assert.equal(explicit.data!.createClient!.organizationId, 'org-b');
    const mine = await request('{ organizations { id myRole } }', 'new-owner');
    allowed(mine);
    assert.deepEqual(mine.data!.organizations, [{ id: 'org-b', myRole: 'ADMIN' }, { id: organizationId, myRole: 'OWNER' }]);
  } finally {
    await request('mutation { removeOrganizationMember(organizationId:"org-b",userId:"new-owner") }', 'owner-b');
  }

  // Add the analyst by email, then create two clients in the organization.
  const addedAnalyst = await request(`mutation($email: String!, $role: OrganizationRole!) {
    setOrganizationMember(email: $email, role: $role) { userId email role } }`, 'new-owner', { email: 'new-analyst@example.test', role: 'ANALYST' });
  allowed(addedAnalyst); assert.equal(addedAnalyst.data!.setOrganizationMember!.role, 'ANALYST');
  assert.equal(addedAnalyst.data!.setOrganizationMember!.email, 'new-analyst@example.test');
  const clientIds: string[] = [];
  for (const name of ['Client One', 'Client Two']) {
    const client = await request('mutation($name: String!) { createClient(name: $name, reportingTimezone: "UTC") { id organizationId } }',
      'new-owner', { name });
    allowed(client); assert.equal(client.data!.createClient!.organizationId, organizationId);
    clientIds.push(client.data!.createClient!.id);
  }
  const listed = await request('{ organizations { id memberCount clientCount } }', 'new-owner');
  allowed(listed); assert.equal(listed.data!.organizations!.find(org => org.id === organizationId)!.clientCount, 2);

  // Assign the analyst to exactly one of the two clients.
  allowed(await request(`mutation { setClientMembership(clientId:"${clientIds[0]}",userId:"new-analyst",assigned:true) }`, 'new-owner'));

  // Done when: the analyst sees exactly that one client.
  const seen = await request('{ clients { id organizationId } }', 'new-analyst');
  allowed(seen); assert.deepEqual(seen.data!.clients, [{ id: clientIds[0], organizationId }]);
  const members = await request('{ organizationMembers { userId email role } }', 'new-owner');
  allowed(members); assert.deepEqual(members.data!.organizationMembers, [
    { userId: 'new-owner', email: 'new-owner@example.test', role: 'OWNER' },
    { userId: 'new-analyst', email: 'new-analyst@example.test', role: 'ANALYST' },
  ]);

  // Last-owner protection: the only OWNER cannot be demoted or removed.
  for (const mutation of [
    'mutation { setOrganizationMember(email:"new-owner@example.test",role:ADMIN) { role } }',
    'mutation { removeOrganizationMember(userId:"new-owner") }',
  ]) {
    const blocked = await request(mutation, 'new-owner');
    assert.equal(blocked.errors?.[0].extensions?.code, 'BAD_USER_INPUT');
    assert.match(blocked.errors?.[0].message!, /at least one owner/);
  }

  // A second OWNER makes demotion possible; removing the last remaining OWNER is still blocked.
  allowed(await request('mutation { setOrganizationMember(email:"new-coowner@example.test",role:OWNER) { role } }', 'new-owner'));
  const demoted = await request('mutation { setOrganizationMember(email:"new-owner@example.test",role:ADMIN) { role } }', 'new-owner');
  allowed(demoted); assert.equal(demoted.data!.setOrganizationMember!.role, 'ADMIN');
  // The ADMIN may not remove the remaining OWNER, and that OWNER cannot remove itself.
  const adminBlocked = await request('mutation { removeOrganizationMember(userId:"new-coowner") }', 'new-owner');
  assert.equal(adminBlocked.errors?.[0].extensions?.code, 'FORBIDDEN');
  const stillBlocked = await request('mutation { removeOrganizationMember(userId:"new-coowner") }', 'new-coowner');
  assert.equal(stillBlocked.errors?.[0].extensions?.code, 'BAD_USER_INPUT');
  // The former OWNER keeps managing as ADMIN, but since org invites only an OWNER may grant
  // OWNER, so the remaining OWNER restores them.
  const selfPromoted = await request('mutation { setOrganizationMember(email:"new-owner@example.test",role:OWNER) { role } }', 'new-owner');
  assert.equal(selfPromoted.errors?.[0].extensions?.code, 'FORBIDDEN');
  allowed(await request('mutation { setOrganizationMember(email:"new-owner@example.test",role:OWNER) { role } }', 'new-coowner'));
  allowed(await request('mutation { removeOrganizationMember(userId:"new-coowner") }', 'new-owner'));
  assert.equal(await prisma.organizationMembership.count({ where: { organizationId } }), 2);
});

test('members leaving ANALYST lose client assignments that a later return does not restore', async () => {
  assert.equal(await prisma.clientMembership.count({ where: { userId: 'analyst', clientId: 'old-a' } }), 1);
  const orgClients = (await prisma.client.findMany({ where: { organizationId: 'org-move-fwd' }, orderBy: { id: 'asc' } }));
  // Demoting the analyst clears the obsolete assignment; an org ADMIN reads all own clients.
  const demoted = await request('mutation { setOrganizationMember(email:"analyst@example.test",role:ADMIN) { role } }', 'org-admin');
  allowed(demoted);
  assert.equal(await prisma.clientMembership.count({ where: { userId: 'analyst', clientId: 'old-a' } }), 0);
  assert.deepEqual((await request('{ clients { id } }', 'analyst')).data!.clients, orgClients.map(client => ({ id: client.id })));
  // Re-adding as ANALYST starts clean: no grants from the earlier tenure.
  const readded = await request('mutation { setOrganizationMember(email:"analyst@example.test",role:ANALYST) { role } }', 'org-admin');
  allowed(readded);
  assert.deepEqual((await request('{ clients { id } }', 'analyst')).data!.clients, []);
  // Removing the membership clears assignments as well.
  allowed(await request('mutation { setClientMembership(clientId:"old-a",userId:"analyst",assigned:true) }', 'org-admin'));
  assert.equal(await prisma.clientMembership.count({ where: { userId: 'analyst', clientId: 'old-a' } }), 1);
  allowed(await request('mutation { removeOrganizationMember(userId:"analyst") }', 'org-admin'));
  assert.equal(await prisma.clientMembership.count({ where: { userId: 'analyst', clientId: 'old-a' } }), 0);
  assert.equal(await prisma.organizationMembership.count({
    where: { userId: 'analyst', organizationId: 'org-move-fwd' },
  }), 0);
  // Restore the fixture for later tests.
  await prisma.organizationMembership.create({ data: { userId: 'analyst', organizationId: 'org-move-fwd', role: 'ANALYST' } });
  await prisma.clientMembership.create({ data: { userId: 'analyst', clientId: 'old-a' } });
});

test('organization management is limited to the selected organization\'s OWNERs and ADMINs', async () => {
  // The migrated organization has exactly one OWNER. An ADMIN may not demote or remove it at
  // all, and the OWNER itself cannot step down while it is the last one.
  for (const mutation of [
    'mutation { setOrganizationMember(email:"owner@example.test",role:ADMIN) { role } }',
    'mutation { removeOrganizationMember(userId:"old-admin") }',
  ]) {
    assert.equal((await request(mutation, 'org-admin')).errors?.[0].extensions?.code, 'FORBIDDEN');
    const blocked = await request(mutation, 'old-admin');
    assert.equal(blocked.errors?.[0].extensions?.code, 'BAD_USER_INPUT');
    assert.match(blocked.errors?.[0].message!, /at least one owner/);
  }
  assert.equal((await prisma.organizationMembership.findUniqueOrThrow({
    where: { userId_organizationId: { userId: 'old-admin', organizationId: 'org-move-fwd' } },
  })).role, 'OWNER');

  // An ANALYST of the organization cannot see or manage its members.
  for (const query of [
    '{ organizationMembers { userId } }',
    'mutation { setOrganizationMember(email:"unassigned@example.test",role:ANALYST) { role } }',
    'mutation { removeOrganizationMember(userId:"old-admin") }',
  ]) assert.equal((await request(query, 'analyst')).errors?.[0].extensions?.code, 'FORBIDDEN');

  // A platform ADMIN is an operator role: it grants no organization management.
  for (const query of [
    '{ organizationMembers { userId } }',
    'mutation { setOrganizationMember(organizationId:"org-move-fwd",email:"unassigned@example.test",role:ANALYST) { role } }',
    'mutation { removeOrganizationMember(organizationId:"org-move-fwd",userId:"old-admin") }',
  ]) assert.equal((await request(query, 'operator')).errors?.[0].extensions?.code, 'FORBIDDEN');

  // Managers of one organization cannot act on another, by id or by omission.
  for (const query of [
    'mutation { setOrganizationMember(organizationId:"org-move-fwd",email:"unassigned@example.test",role:ANALYST) { role } }',
    'mutation { removeOrganizationMember(organizationId:"org-move-fwd",userId:"analyst") }',
  ]) assert.equal((await request(query, 'owner-b')).errors?.[0].extensions?.code, 'FORBIDDEN');
  assert.equal(await prisma.organizationMembership.count({ where: { userId: 'unassigned' } }), 0);

  // Managing the own organization by omission stays unambiguous for a single-org manager.
  const added = await request('mutation { setOrganizationMember(email:"unassigned@example.test",role:ANALYST) { userId email role } }', 'org-admin');
  allowed(added); assert.equal(added.data!.setOrganizationMember!.userId, 'unassigned');
  const listed = await request('{ organizationMembers { userId email role } }', 'old-admin');
  allowed(listed);
  assert.deepEqual(listed.data!.organizationMembers, [
    { userId: 'old-admin', email: 'owner@example.test', role: 'OWNER' },
    { userId: 'org-admin', email: 'org-admin@example.test', role: 'ADMIN' },
    { userId: 'analyst', email: 'analyst@example.test', role: 'ANALYST' },
    { userId: 'unassigned', email: 'unassigned@example.test', role: 'ANALYST' },
  ]);
  // Removing a plain member keeps the last OWNER intact.
  allowed(await request('mutation { removeOrganizationMember(userId:"unassigned") }', 'org-admin'));
  assert.equal(await prisma.organizationMembership.count({ where: { userId: 'unassigned' } }), 0);
});

test('an ADMIN cannot demote or remove an OWNER even when other owners remain', async () => {
  allowed(await request('mutation { setOrganizationMember(email:"unassigned@example.test",role:OWNER) { role } }', 'old-admin'));
  try {
    for (const mutation of [
      'mutation { setOrganizationMember(email:"unassigned@example.test",role:ANALYST) { role } }',
      'mutation { setOrganizationMember(email:"unassigned@example.test",role:ADMIN) { role } }',
      'mutation { removeOrganizationMember(userId:"unassigned") }',
    ]) assert.equal((await request(mutation, 'org-admin')).errors?.[0].extensions?.code, 'FORBIDDEN');
    const roles = await prisma.organizationMembership.findMany({
      where: { organizationId: 'org-move-fwd', role: 'OWNER' }, select: { userId: true }, orderBy: { userId: 'asc' },
    });
    assert.deepEqual(roles.map(r => r.userId), ['old-admin', 'unassigned']);
    // An OWNER can still manage a co-owner.
    allowed(await request('mutation { setOrganizationMember(email:"unassigned@example.test",role:ADMIN) { role } }', 'old-admin'));
  } finally {
    await prisma.organizationMembership.deleteMany({ where: { userId: 'unassigned', organizationId: 'org-move-fwd' } });
  }
});

test('organization member mutations validate input and anonymous callers', async () => {
  for (const [query, variables] of [
    ['mutation($name: String!) { createOrganization(name: $name) { id } }', { name: '   ' }],
    ['mutation { setOrganizationMember(email:"missing@example.test",role:ANALYST) { role } }', undefined],
    ['mutation { removeOrganizationMember(userId:"new-analyst") }', undefined],
  ] as [string, Record<string, unknown> | undefined][]) {
    const result = await request(query, 'org-admin', variables);
    assert.equal(result.errors?.[0].extensions?.code, 'BAD_USER_INPUT');
  }
  assert.equal(await prisma.organizationMembership.count({ where: { userId: 'unassigned' } }), 0);
  // An unknown role is rejected by the enum in the schema, before a resolver runs.
  const badRole = await request('mutation { setOrganizationMember(email:"analyst@example.test",role:MEMBER) { role } }', 'org-admin');
  assert.equal(badRole.errors?.[0].extensions?.code, 'GRAPHQL_VALIDATION_FAILED');
  // Repeating the same membership role is a harmless no-op.
  allowed(await request('mutation { setOrganizationMember(email:"org-admin@example.test",role:ADMIN) { role } }', 'old-admin'));
  // Creating an organization is available to every signed-in user, including an ANALYST.
  const own = await request('mutation { createOrganization(name:"Analyst side project") { id myRole memberCount } }', 'analyst');
  allowed(own); assert.equal(own.data!.createOrganization!.myRole, 'OWNER');
  assert.equal(own.data!.createOrganization!.memberCount, 1);
  const mine = await request('{ organizations { id myRole } }', 'analyst');
  allowed(mine); assert.equal(mine.data!.organizations!.length, 2);
  // A user with no memberships sees no organizations and cannot manage one.
  const outsider = await request('{ organizations { id } }', 'unassigned');
  allowed(outsider); assert.deepEqual(outsider.data!.organizations, []);
  assert.equal((await request('{ organizationMembers { userId } }', 'unassigned')).errors?.[0].extensions?.code, 'FORBIDDEN');
  for (const query of [
    '{ organizations { id } }',
    '{ organizationMembers { userId } }',
    'mutation { createOrganization(name:"Anon agency") { id } }',
  ]) assert.equal((await request(query)).errors?.[0].extensions?.code, 'UNAUTHENTICATED');
});
