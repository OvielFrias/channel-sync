import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'alert-rules.db').replaceAll('\\', '/');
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

const server = new ApolloServer({ typeDefs, resolvers });
await server.start();
after(async () => { await server.stop(); await prisma.$disconnect(); });

before(async () => {
  await prisma.user.createMany({ data: [
    { id: 'admin', email: 'admin@example.test', passwordHash: 'x', role: 'ADMIN' },
    { id: 'member', email: 'member@example.test', passwordHash: 'x' },
  ] });
  await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
  await prisma.client.createMany({ data: [
    { id: 'client-a', organizationId: 'org', name: 'A', reportingTimezone: 'UTC' },
    { id: 'client-b', organizationId: 'org', name: 'B', reportingTimezone: 'UTC' },
  ] });
  await prisma.clientMembership.createMany({ data: [
    { userId: 'member', clientId: 'client-b' },
    { userId: 'member', clientId: 'client-a' },
  ] });
});

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}

const READ = '{ alertRules { roasDrop merFloor cpaCeiling stockDays } }';
const SAVE = `mutation($input: AlertRulesInput!) { updateAlertRules(input: $input) { roasDrop merFloor cpaCeiling stockDays } }`;
const DEFAULTS = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };
const CHANGED = { roasDrop: 30, merFloor: 2.5, cpaCeiling: 50, stockDays: 21 };

test('every signed-in user reads the defaults before anyone saves', async () => {
  const denied = await request(READ, null);
  assert.equal(denied.errors[0].extensions.code, 'UNAUTHENTICATED');
  for (const userId of ['member', 'admin']) {
    assert.deepEqual((await request(READ, userId)).data.alertRules, DEFAULTS);
  }
});

test('an admin saves one shared set of rules', async () => {
  const saved = await request(SAVE, 'admin', { input: CHANGED });
  assert.deepEqual(saved.data.updateAlertRules, CHANGED);
  assert.deepEqual(await request(READ, 'member'), { data: { alertRules: CHANGED } });

  const row = await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } });
  assert.deepEqual(
    { roasDrop: row.roasDrop, merFloor: row.merFloor, cpaCeiling: row.cpaCeiling, stockDays: row.stockDays },
    CHANGED,
  );
});

test('only an admin can change the rules', async () => {
  for (const [userId, code] of [[null, 'UNAUTHENTICATED'], ['member', 'FORBIDDEN']] as const) {
    const result = await request(SAVE, userId, { input: { ...CHANGED, roasDrop: 99 } });
    assert.equal(result.errors[0].extensions.code, code);
  }
  assert.deepEqual((await request(READ, 'admin')).data.alertRules, CHANGED);
});

test('out-of-range values are rejected without changing anything', async () => {
  const before = await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } });
  for (const input of [
    { ...CHANGED, roasDrop: 0 },
    { ...CHANGED, roasDrop: 101 },
    { ...CHANGED, merFloor: 0.05 },
    { ...CHANGED, merFloor: 21 },
    { ...CHANGED, cpaCeiling: 0 },
    { ...CHANGED, cpaCeiling: 100_001 },
    { ...CHANGED, stockDays: 0 },
    { ...CHANGED, stockDays: 366 },
  ]) {
    const result = await request(SAVE, 'admin', { input });
    assert.equal(result.errors[0].extensions.code, 'BAD_USER_INPUT');
    assert.match(result.errors[0].message, /must be between/);
  }
  assert.deepEqual(await prisma.appSetting.findUniqueOrThrow({ where: { id: 'instance' } }), before);

  const boundaries = { roasDrop: 1, merFloor: 0.1, cpaCeiling: 100_000, stockDays: 365 };
  assert.deepEqual((await request(SAVE, 'admin', { input: boundaries })).data.updateAlertRules, boundaries);
});

test('the user directory is admin-only and lists client assignments', async () => {
  const users = '{ users { id email role clientIds } }';
  for (const [userId, code] of [[null, 'UNAUTHENTICATED'], ['member', 'FORBIDDEN']] as const) {
    assert.equal((await request(users, userId)).errors[0].extensions.code, code);
  }

  const result = await request(users, 'admin');
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.data.users, [
    { id: 'admin', email: 'admin@example.test', role: 'ADMIN', clientIds: [] },
    { id: 'member', email: 'member@example.test', role: 'USER', clientIds: ['client-a', 'client-b'] },
  ]);
});
