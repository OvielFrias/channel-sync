import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';

// The signed-in session over HTTP, as the app uses it: login, a scoped read with the access token,
// renewal with the refresh token, and logout. auth-sessions.test.ts covers the token lifecycle in
// far more depth; this file proves the same flow end to end through the HTTP server the frontend
// talks to, including that the issued token carries the caller's organization scope.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'auth-http-flow.db').replaceAll('\\', '/');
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
const { hashPassword } = await import('../src/auth.js');
const { contextFromAuthHeader, userIdFromAuthHeader } = await import('../src/context.js');

const server = new ApolloServer({ typeDefs, resolvers });
const { url } = await startStandaloneServer(server, {
  listen: { host: '127.0.0.1', port: 0 },
  context: async ({ req }) => contextFromAuthHeader(req.headers.authorization),
});
after(async () => { await server.stop(); await prisma.$disconnect(); });

type Result = {
  data?: Record<string, any> | null;
  errors?: { message: string; extensions?: { code?: string } }[];
};
async function request(query: string, variables: Record<string, unknown> = {}, accessToken?: string): Promise<Result> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(accessToken ? { authorization: 'Bearer ' + accessToken } : {}) },
    body: JSON.stringify({ query, variables }),
  });
  return await response.json() as Result;
}

// Two clients in one organization; the analyst is assigned only the first.
await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
await prisma.client.createMany({ data: [
  { id: 'assigned', organizationId: 'org', name: 'Assigned', reportingTimezone: 'UTC' },
  { id: 'hidden', organizationId: 'org', name: 'Hidden', reportingTimezone: 'UTC' },
] });
const passwordHash = await hashPassword('correct-horse-battery');
await prisma.user.create({ data: { id: 'person', email: 'Person@Example.test', passwordHash } });
await prisma.organizationMembership.create({ data: { userId: 'person', organizationId: 'org', role: 'ANALYST' } });
await prisma.clientMembership.create({ data: { userId: 'person', clientId: 'assigned' } });

const SESSION = 'accessToken refreshToken user { id email role }';
const login = (password = 'correct-horse-battery') => request(
  `mutation($email: String!, $password: String!) { login(email: $email, password: $password) { ${SESSION} } }`,
  { email: 'Person@Example.test', password },
);

test('login returns a session that carries the caller\'s scope, and the same credentials fail once they are wrong', async () => {
  const ok = await login();
  assert.equal(ok.errors, undefined, JSON.stringify(ok.errors));
  const session = ok.data!.login as { accessToken: string; refreshToken: string; user: { id: string; email: string; role: string } };
  assert.equal(session.user.id, 'person');
  assert.equal(session.user.role, 'USER');
  assert.ok(session.accessToken && session.refreshToken);
  // The access token is not the refresh token, and the refresh token is never stored in the clear.
  assert.notEqual(session.accessToken, session.refreshToken);
  assert.equal(await prisma.refreshToken.count({ where: { tokenHash: session.refreshToken } }), 0);
  assert.equal(userIdFromAuthHeader('Bearer ' + session.accessToken), 'person');

  // The token is bound to the user's scope, not to a role claim in the token.
  const scoped = await request('{ me { id } clients { id } }', {}, session.accessToken);
  assert.equal(scoped.errors, undefined);
  assert.deepEqual(scoped.data!.me, { id: 'person' });
  assert.deepEqual(scoped.data!.clients, [{ id: 'assigned' }]);

  // A wrong password is a plain unauthenticated error against the same account.
  const wrong = await login('not-the-password');
  assert.equal(wrong.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
  assert.equal(wrong.errors?.[0]?.message, 'Invalid credentials');
  assert.equal(wrong.data, null);
});

test('the session survives a token refresh and ends at logout; the old refresh token stops working', async () => {
  const session = (await login()).data!.login as { accessToken: string; refreshToken: string };
  const renewed = await request(
    `mutation($token: String!) { refresh(refreshToken: $token) { ${SESSION} } }`, { token: session.refreshToken });
  assert.equal(renewed.errors, undefined);
  const rotated = renewed.data!.refresh as { accessToken: string; refreshToken: string; user: { id: string } };
  assert.equal(rotated.user.id, 'person');

  // The renewed access token reads the same scoped data.
  const read = await request('{ clients { id } }', {}, rotated.accessToken);
  assert.deepEqual(read.data!.clients, [{ id: 'assigned' }]);

  // Logging out with either token for the session ends renewal.
  const out = await request('mutation($token: String) { logout(refreshToken: $token) }', { token: session.refreshToken });
  assert.equal(out.data!.logout, true);
  const after = await request(`mutation($token: String!) { refresh(refreshToken: $token) { accessToken } }`, { token: rotated.refreshToken });
  assert.equal(after.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
  assert.equal(after.errors?.[0]?.message, 'Invalid refresh token');

  // Already-issued access tokens keep working until they expire; logout ends renewal, not the JWT.
  const stillReadable = await request('{ me { id } }', {}, rotated.accessToken);
  assert.equal(stillReadable.data!.me.id, 'person');
});

test('a token for a user who can no longer be found is rejected at the database, not trusted from the JWT', async () => {
  const session = (await login()).data!.login as { accessToken: string };
  await prisma.user.delete({ where: { id: 'person' } });
  try {
    const result = await request('{ clients { id } }', {}, session.accessToken);
    // A valid signature is not authority: the actor is looked up on every operation, so a token for
    // a deleted account reads nothing.
    assert.equal(result.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
    assert.deepEqual(result.data?.clients ?? null, null);
    // `me` is answered from the same lookup and reports no user.
    const me = await request('{ me { id } }', {}, session.accessToken);
    assert.equal(me.data?.me, null);
  } finally {
    await prisma.user.create({ data: { id: 'person', email: 'Person@Example.test', passwordHash } });
    await prisma.organizationMembership.create({ data: { userId: 'person', organizationId: 'org', role: 'ANALYST' } });
    await prisma.clientMembership.create({ data: { userId: 'person', clientId: 'assigned' } });
  }
});
