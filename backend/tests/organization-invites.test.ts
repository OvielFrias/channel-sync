import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Invite links, owner-only OWNER grants, and one-organization-at-a-time client reads.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'organization-invites.db').replaceAll('\\', '/');
const sql = createClient({ url: process.env.DATABASE_URL });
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

const ORG = 'org-move-fwd';
await prisma.organization.create({ data: { id: 'org-b', name: 'Other agency' } });
await prisma.user.createMany({ data: [
  { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
  { id: 'admin', email: 'admin@example.test', passwordHash: 'x' },
  { id: 'analyst', email: 'analyst@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
  { id: 'multi', email: 'multi@example.test', passwordHash: 'x' },
  { id: 'existing', email: 'Existing@Example.test', passwordHash: 'x' },
  { id: 'late', email: 'late@example.test', passwordHash: 'x' },
  { id: 'solo', email: 'solo@example.test', passwordHash: 'x' },
  { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner', organizationId: ORG, role: 'OWNER' },
  { userId: 'admin', organizationId: ORG, role: 'ADMIN' },
  { userId: 'analyst', organizationId: ORG, role: 'ANALYST' },
  { userId: 'multi', organizationId: ORG, role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
  { userId: 'multi', organizationId: 'org-b', role: 'ADMIN' },
] });
await prisma.client.createMany({ data: [
  { id: 'a1', organizationId: ORG, name: 'A1', reportingTimezone: 'UTC' },
  { id: 'a2', organizationId: ORG, name: 'A2', reportingTimezone: 'UTC' },
  { id: 'b1', organizationId: 'org-b', name: 'B1', reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.createMany({ data: [
  { userId: 'analyst', clientId: 'a1' }, { userId: 'multi', clientId: 'a2' },
] });

type Result = { data?: Record<string, any> | null; errors?: { message: string; extensions?: { code?: string } }[] };
async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}): Promise<Result> {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult));
}
const code = (result: Result) => result.errors?.[0]?.extensions?.code;
function ok(result: Result) { assert.equal(result.errors, undefined, JSON.stringify(result.errors)); return result.data!; }

const INVITE = `mutation($email: String!, $role: OrganizationRole!, $org: ID) {
  createOrganizationInvite(email: $email, role: $role, organizationId: $org) { token invite { id email role expiresAt } } }`;
const PREVIEW = 'query($token: String!) { invitation(token: $token) { organizationName email role accountExists } }';
const SIGNUP = 'mutation($token: String!, $password: String!) { signupWithInvite(token: $token, password: $password) { accessToken user { id email role } } }';
const ACCEPT = 'mutation($token: String!) { acceptOrganizationInvite(token: $token) { id myRole } }';
const PASSWORD = 'invitee-password-1';

async function invite(by: string, email: string, role: string, org?: string) {
  return ok(await request(INVITE, by, { email, role, org })).createOrganizationInvite as {
    token: string; invite: { id: string; email: string; role: string; expiresAt: string };
  };
}
const role = async (userId: string, organizationId = ORG) => (await prisma.organizationMembership.findUnique({
  where: { userId_organizationId: { userId, organizationId } },
}))?.role;

test('an invite link creates the account and membership while plain signup stays closed', async () => {
  const saved = { node: process.env.NODE_ENV, allow: process.env.ALLOW_PUBLIC_SIGNUP };
  process.env.NODE_ENV = 'production';
  delete process.env.ALLOW_PUBLIC_SIGNUP;
  try {
    const closed = await request('mutation($p: String!) { signup(email:"stranger@example.test",password:$p) { accessToken } }', null, { p: PASSWORD });
    assert.equal(code(closed), 'FORBIDDEN');

    const created = await invite('admin', ' New.Person@Example.test ', 'ANALYST');
    assert.equal(created.invite.email, 'new.person@example.test');
    // Only a hash of the token is stored.
    const row = await prisma.organizationInvite.findUniqueOrThrow({ where: { id: created.invite.id } });
    assert.equal(row.tokenHash, createHash('sha256').update(created.token).digest('hex'));
    assert.ok(!Object.values(row).includes(created.token));
    assert.deepEqual(ok(await request(PREVIEW, null, { token: created.token })).invitation, {
      organizationName: 'Move Fwd', email: 'new.person@example.test', role: 'ANALYST', accountExists: false,
    });

    const joined = ok(await request(SIGNUP, null, { token: created.token, password: PASSWORD })).signupWithInvite;
    assert.ok(joined.accessToken);
    assert.deepEqual({ email: joined.user.email, role: joined.user.role }, { email: 'new.person@example.test', role: 'USER' });
    assert.equal(await role(joined.user.id), 'ANALYST');
    assert.deepEqual(ok(await request('{ clients { id } }', joined.user.id)).clients, []);

    // Single use: the spent link neither signs up nor accepts again.
    assert.equal(code(await request(SIGNUP, null, { token: created.token, password: PASSWORD })), 'BAD_USER_INPUT');
    assert.equal(code(await request(ACCEPT, joined.user.id, { token: created.token })), 'BAD_USER_INPUT');
    assert.equal(ok(await request(PREVIEW, null, { token: created.token })).invitation, null);
    assert.equal(await prisma.organizationInvite.count({ where: { id: created.invite.id } }), 0);
  } finally {
    if (saved.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.node;
    if (saved.allow === undefined) delete process.env.ALLOW_PUBLIC_SIGNUP; else process.env.ALLOW_PUBLIC_SIGNUP = saved.allow;
  }
});

test('signupWithInvite rejects short passwords without spending the invite', async () => {
  const created = await invite('admin', 'short-password@example.test', 'ANALYST');
  assert.ok((await request(SIGNUP, null, { token: created.token, password: 'short' })).errors?.length);
  assert.equal(await prisma.user.count({ where: { email: 'short-password@example.test' } }), 0);
  assert.equal(await prisma.organizationInvite.count({ where: { id: created.invite.id } }), 1);
});

test('invites expire after seven days', async () => {
  const before = Date.now();
  const created = await invite('owner', 'late-comer@example.test', 'ANALYST');
  const expiresAt = Date.parse(created.invite.expiresAt);
  assert.ok(Math.abs(expiresAt - (before + 7 * 86_400_000)) < 60_000);
  await prisma.organizationInvite.update({ where: { id: created.invite.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal(ok(await request(PREVIEW, null, { token: created.token })).invitation, null);
  assert.equal(code(await request(SIGNUP, null, { token: created.token, password: PASSWORD })), 'BAD_USER_INPUT');
  assert.equal(await prisma.user.count({ where: { email: 'late-comer@example.test' } }), 0);
  const listed = ok(await request('{ organizationInvites { email } }', 'owner')).organizationInvites as { email: string }[];
  assert.ok(!listed.some(item => item.email === 'late-comer@example.test'));
});

test('an existing account accepts only when its email matches, case-insensitively', async () => {
  const created = await invite('owner', 'existing@example.test', 'ADMIN');
  assert.equal(ok(await request(PREVIEW, null, { token: created.token })).invitation.accountExists, true);
  // An existing account cannot be taken over through the signup path.
  assert.equal(code(await request(SIGNUP, null, { token: created.token, password: PASSWORD })), 'BAD_USER_INPUT');
  assert.equal(code(await request(ACCEPT, 'analyst', { token: created.token })), 'FORBIDDEN');
  assert.equal(code(await request(ACCEPT, null, { token: created.token })), 'UNAUTHENTICATED');
  assert.equal(await role('analyst'), 'ANALYST');
  assert.equal(await role('existing'), undefined);
  assert.deepEqual(ok(await request(ACCEPT, 'existing', { token: created.token })).acceptOrganizationInvite, { id: ORG, myRole: 'ADMIN' });
  assert.equal(await role('existing'), 'ADMIN');
  assert.equal(await prisma.organizationInvite.count({ where: { id: created.invite.id } }), 0);
});

test('accepting keeps the assignment cleanup and last-owner guard', async () => {
  // A member added directly after the invite was sent: accepting ADMIN clears client assignments.
  const created = await invite('owner', 'late@example.test', 'ADMIN');
  ok(await request('mutation { setOrganizationMember(email:"late@example.test",role:ANALYST) { role } }', 'owner'));
  ok(await request('mutation { setClientMembership(clientId:"a1",userId:"late",assigned:true) }', 'owner'));
  ok(await request(ACCEPT, 'late', { token: created.token }));
  assert.equal(await role('late'), 'ADMIN');
  assert.equal(await prisma.clientMembership.count({ where: { userId: 'late' } }), 0);

  // The only OWNER cannot accept a lower role and leave the organization ownerless.
  const org = ok(await request('mutation { createOrganization(name:"Solo") { id } }', 'owner-b')).createOrganization.id as string;
  const pending = await invite('owner-b', 'solo@example.test', 'ANALYST', org);
  ok(await request('mutation($o: ID!) { setOrganizationMember(organizationId:$o,email:"solo@example.test",role:OWNER) { role } }', 'owner-b', { o: org }));
  ok(await request('mutation($o: ID!) { removeOrganizationMember(organizationId:$o,userId:"owner-b") }', 'solo', { o: org }));
  const blocked = await request(ACCEPT, 'solo', { token: pending.token });
  assert.equal(code(blocked), 'BAD_USER_INPUT');
  assert.match(blocked.errors![0].message, /at least one owner/);
  assert.equal(await role('solo', org), 'OWNER');
  assert.equal(await prisma.organizationInvite.count({ where: { id: pending.invite.id } }), 1);
});

test('an ADMIN cannot invite or promote anyone to OWNER', async () => {
  const invited = await request(INVITE, 'admin', { email: 'would-be-owner@example.test', role: 'OWNER' });
  assert.equal(code(invited), 'FORBIDDEN');
  assert.equal(await prisma.organizationInvite.count({ where: { email: 'would-be-owner@example.test' } }), 0);
  const promoted = await request('mutation { setOrganizationMember(email:"analyst@example.test",role:OWNER) { role } }', 'admin');
  assert.equal(code(promoted), 'FORBIDDEN');
  assert.equal(await role('analyst'), 'ANALYST');
  const self = await request('mutation { setOrganizationMember(email:"admin@example.test",role:OWNER) { role } }', 'admin');
  assert.equal(code(self), 'FORBIDDEN');
  assert.equal(await role('admin'), 'ADMIN');
  // An OWNER may do both.
  assert.equal((await invite('owner', 'co-owner@example.test', 'OWNER')).invite.role, 'OWNER');
});

test('owners and admins list, replace and revoke pending invites; nobody else can', async () => {
  const first = await invite('admin', 'pending@example.test', 'ANALYST');
  const second = await invite('owner', 'Pending@example.test', 'ADMIN');
  // Inviting the same email again replaces the earlier link.
  assert.equal(second.invite.id, first.invite.id);
  assert.equal(ok(await request(PREVIEW, null, { token: first.token })).invitation, null);
  const listed = ok(await request('{ organizationInvites { id email role } }', 'admin')).organizationInvites as { email: string; role: string }[];
  assert.deepEqual(listed.filter(item => item.email === 'pending@example.test').map(item => item.role), ['ADMIN']);

  for (const [query, user] of [
    ['{ organizationInvites { id } }', 'analyst'],
    ['{ organizationInvites(organizationId:"org-move-fwd") { id } }', 'owner-b'],
    ['{ organizationInvites(organizationId:"org-move-fwd") { id } }', 'operator'],
    [`mutation { revokeOrganizationInvite(id:"${second.invite.id}") }`, 'analyst'],
    [`mutation { revokeOrganizationInvite(id:"${second.invite.id}") }`, 'owner-b'],
    ['mutation { createOrganizationInvite(email:"x@example.test",role:ANALYST) { token } }', 'analyst'],
    ['mutation { createOrganizationInvite(email:"x@example.test",role:ANALYST,organizationId:"org-move-fwd") { token } }', 'owner-b'],
  ]) assert.equal(code(await request(query, user)), 'FORBIDDEN', query + ' as ' + user);
  assert.equal(code(await request('mutation { revokeOrganizationInvite(id:"missing") }', 'admin')), 'FORBIDDEN');

  for (const email of ['not-an-email', 'ANALYST@example.test']) {
    assert.equal(code(await request(INVITE, 'admin', { email, role: 'ANALYST' })), 'BAD_USER_INPUT', email);
  }

  assert.equal(ok(await request(`mutation { revokeOrganizationInvite(id:"${second.invite.id}") }`, 'admin')).revokeOrganizationInvite, true);
  assert.equal(ok(await request(PREVIEW, null, { token: second.token })).invitation, null);
  assert.equal(code(await request(SIGNUP, null, { token: second.token, password: PASSWORD })), 'BAD_USER_INPUT');
});

test('a non-member cannot query another organization\'s clients', async () => {
  for (const user of ['owner-b', 'operator']) {
    for (const query of [
      '{ clients(organizationId:"org-move-fwd") { id } }',
      '{ clientsOverview(organizationId:"org-move-fwd",from:"2026-10-01",to:"2026-10-07") { clientId } }',
      '{ allIntegrations(organizationId:"org-move-fwd") { id } }',
      '{ organizationMembers(organizationId:"org-move-fwd") { userId } }',
    ]) assert.equal(code(await request(query, user)), 'FORBIDDEN', query + ' as ' + user);
  }
  assert.equal(code(await request('{ clients(organizationId:"org-move-fwd") { id } }', null)), 'UNAUTHENTICATED');
});

test('clients and clientsOverview cover exactly the selected organization', async () => {
  const clients = async (user: string, org?: string) =>
    ok(await request('query($o: ID) { clients(organizationId: $o) { id organizationId } }', user, { o: org })).clients;
  const overview = async (user: string, org?: string) =>
    (ok(await request('query($o: ID) { clientsOverview(organizationId: $o, from:"2026-10-01", to:"2026-10-07") { clientId } }', user, { o: org }))
      .clientsOverview as { clientId: string }[]).map(row => row.clientId);

  // A member of two organizations sees one at a time, with its role in each applied.
  assert.deepEqual(await clients('multi', ORG), [{ id: 'a2', organizationId: ORG }]);
  assert.deepEqual(await clients('multi', 'org-b'), [{ id: 'b1', organizationId: 'org-b' }]);
  assert.deepEqual(await overview('multi', ORG), ['a2']);
  assert.deepEqual(await overview('multi', 'org-b'), ['b1']);
  assert.deepEqual((ok(await request('{ allIntegrations(organizationId:"org-b") { id } }', 'multi'))).allIntegrations, []);
  // There is no combined view: omitting the organization is ambiguous for them.
  for (const query of ['{ clients { id } }', '{ clientsOverview(from:"2026-10-01",to:"2026-10-07") { clientId } }', '{ allIntegrations { id } }']) {
    assert.equal(code(await request(query, 'multi')), 'BAD_USER_INPUT', query);
  }
  // A single-organization member may still omit it.
  assert.deepEqual((await clients('owner')).map((row: { id: string }) => row.id), ['a1', 'a2']);
  assert.deepEqual(await overview('analyst'), ['a1']);
  assert.deepEqual(await overview('analyst', ORG), ['a1']);
  // Paging stays inside the organization.
  assert.deepEqual(ok(await request('{ clients(organizationId:"org-b",after:"a1") { id } }', 'multi')).clients, [{ id: 'b1' }]);
});
