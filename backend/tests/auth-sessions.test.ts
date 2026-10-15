import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'auth-sessions.db').replaceAll('\\', '/');
const { hashToken, verifyAccessToken } = await import('../src/auth.js');
const legacyExpiresAt = new Date(Date.now() + 86400_000);
const sql = createClient({ url: process.env.DATABASE_URL });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  if (migration === '20261015000000_refresh_sessions') {
    await sql.execute("INSERT INTO User(id,email,passwordHash) VALUES ('legacy-sessions','legacy-sessions@example.test','x')");
    for (const id of ['legacy-first', 'legacy-second']) {
      await sql.execute({
        sql: 'INSERT INTO RefreshToken(id,tokenHash,userId,expiresAt) VALUES (?,?,?,?)',
        args: [id, hashToken(id), 'legacy-sessions', id === 'legacy-first'
          ? legacyExpiresAt.getTime() : legacyExpiresAt.toISOString().replace('Z', '+00:00')],
      });
    }
  }
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
assert.equal((await sql.execute('PRAGMA foreign_key_check')).rows.length, 0);
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const server = new ApolloServer({ typeDefs, resolvers });
const { url } = await startStandaloneServer(server, {
  listen: { host: '127.0.0.1', port: 0 },
  context: async ({ req }) => ({ userId: userIdFromAuthHeader(req.headers.authorization) }),
});
after(async () => { await server.stop(); await prisma.$disconnect(); });

type Session = { accessToken: string; refreshToken: string; user: { id: string; role: string } };
type Result = {
  data?: { signup?: Session; login?: Session; refresh?: Session; logout?: boolean; me?: { id: string } };
  errors?: { message: string; extensions?: { code?: string } }[];
};
async function request(query: string, variables: Record<string, unknown> = {}, accessToken?: string): Promise<Result> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify({ query, variables }),
  });
  return await response.json() as Result;
}
const fields = 'accessToken refreshToken user { id role }';
const refresh = (token: string) => request(`mutation($token:String!){refresh(refreshToken:$token){${fields}}}`, { token });
const logout = (token?: string | null) => request('mutation($token:String){logout(refreshToken:$token)}', { token });
function noErrors(result: Result) { assert.equal(result.errors, undefined); }
function unauthenticated(result: Result) {
  assert.equal(result.errors?.length, 1);
  assert.equal(result.errors[0].extensions?.code, 'UNAUTHENTICATED');
  assert.equal(result.errors[0].message, 'Invalid refresh token');
}
let nextUser = 0;
async function session() {
  const result = await request(`mutation($email:String!){signup(email:$email,password:"test-password"){${fields}}}`, {
    email: `session-${++nextUser}@example.test`,
  });
  noErrors(result);
  assert.ok(result.data?.signup);
  return result.data.signup;
}

test('migration preserves existing tokens as separate sessions and supports rotated-token logout', async () => {
  for (const id of ['legacy-first', 'legacy-second']) {
    const row = await prisma.refreshToken.findUniqueOrThrow({ where: { id } });
    assert.equal(row.sessionId, id);
    assert.equal(row.usedAt, null);
    assert.equal(row.userId, 'legacy-sessions');
    assert.equal(row.tokenHash, hashToken(id));
    assert.equal(row.expiresAt.getTime(), legacyExpiresAt.getTime());
  }
  const first = await refresh('legacy-first');
  const second = await refresh('legacy-second');
  noErrors(first);
  noErrors(second);
  noErrors(await logout('legacy-first'));
  unauthenticated(await refresh(first.data!.refresh!.refreshToken));
  noErrors(await refresh(second.data!.refresh!.refreshToken));
});

test('refresh rotates a hashed token, preserves identity, and rejects immediate reuse without revoking the session', async () => {
  const original = await session();
  const stored = await prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: hashToken(original.refreshToken) } });
  assert.notEqual(stored.tokenHash, original.refreshToken);
  const result = await refresh(original.refreshToken);
  noErrors(result);
  const rotated = result.data!.refresh!;
  assert.notEqual(rotated.refreshToken, original.refreshToken);
  assert.deepEqual(rotated.user, original.user);
  assert.equal(verifyAccessToken(rotated.accessToken), original.user.id);
  const consumed = await prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: stored.tokenHash } });
  assert.ok(consumed.usedAt);
  const successor = await prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: hashToken(rotated.refreshToken) } });
  assert.equal(successor.sessionId, stored.sessionId);
  unauthenticated(await refresh(original.refreshToken));
  noErrors(await refresh(rotated.refreshToken));
});

test('logout revokes only the presented session and is safe to repeat', async () => {
  const original = await session();
  const secondLogin = await request(`mutation($email:String!){login(email:$email,password:"test-password"){${fields}}}`, {
    email: `session-${nextUser}@example.test`,
  });
  noErrors(secondLogin);
  const otherUser = await session();
  const result = await logout(original.refreshToken);
  noErrors(result);
  assert.equal(result.data?.logout, true);
  unauthenticated(await refresh(original.refreshToken));
  assert.equal((await logout(original.refreshToken)).data?.logout, true);
  noErrors(await refresh(secondLogin.data!.login!.refreshToken));
  noErrors(await refresh(otherUser.refreshToken));
  // Access JWTs remain short-lived; logout revokes renewal, not issued JWTs.
  const me = await request('query { me { id } }', {}, original.accessToken);
  noErrors(me);
  assert.equal(me.data?.me?.id, original.user.id);
});

test('expired and malformed tokens have the same unauthenticated contract', async () => {
  const original = await session();
  await prisma.refreshToken.update({
    where: { tokenHash: hashToken(original.refreshToken) }, data: { expiresAt: new Date(0) },
  });
  for (const token of [original.refreshToken, '', 'malformed-token', '0'.repeat(96)]) {
    unauthenticated(await refresh(token));
  }
  assert.equal((await logout(original.refreshToken)).data?.logout, true);
  assert.equal(await prisma.refreshToken.count({ where: { userId: original.user.id } }), 0);
});

test('logout without a usable token succeeds without changing other sessions', async () => {
  const original = await session();
  const before = await prisma.refreshToken.count();
  for (const token of [undefined, null, '', 'unknown-token']) {
    const result = await logout(token);
    noErrors(result);
    assert.equal(result.data?.logout, true);
  }
  assert.equal(await prisma.refreshToken.count(), before);
  noErrors(await refresh(original.refreshToken));
});

test('concurrent refresh requests consume the original token exactly once', async () => {
  const original = await session();
  const results = await Promise.all([refresh(original.refreshToken), refresh(original.refreshToken)]);
  const successes = results.filter(result => !result.errors);
  assert.equal(successes.length, 1);
  unauthenticated(results.find(result => result.errors)!);
  assert.equal(await prisma.refreshToken.count({ where: { userId: original.user.id, usedAt: null } }), 1);
  noErrors(await refresh(successes[0].data!.refresh!.refreshToken));
});

test('failed token issuance rolls back consumption of the refresh token', async () => {
  const original = await session();
  const ttl = process.env.JWT_ACCESS_TTL;
  try {
    process.env.JWT_ACCESS_TTL = 'invalid-duration';
    const result = await refresh(original.refreshToken);
    assert.equal(result.errors?.length, 1);
  } finally {
    if (ttl === undefined) delete process.env.JWT_ACCESS_TTL;
    else process.env.JWT_ACCESS_TTL = ttl;
  }
  assert.equal(await prisma.refreshToken.count({ where: { userId: original.user.id } }), 1);
  noErrors(await refresh(original.refreshToken));
});

test('logout racing refresh revokes the session in either ordering', async () => {
  const original = await session();
  for (const refreshFirst of [true, false]) {
    const result = await request(`mutation($email:String!){login(email:$email,password:"test-password"){${fields}}}`, {
      email: `session-${nextUser}@example.test`,
    });
    noErrors(result);
    const token = result.data!.login!.refreshToken;
    const row = await prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } });
    const [renewal, revocation] = refreshFirst
      ? await Promise.all([refresh(token), logout(token)])
      : (await Promise.all([logout(token), refresh(token)])).reverse();
    noErrors(revocation);
    assert.equal(revocation.data?.logout, true);
    assert.equal(await prisma.refreshToken.count({ where: { sessionId: row.sessionId } }), 0);
    if (renewal.data?.refresh) unauthenticated(await refresh(renewal.data.refresh.refreshToken));
    else unauthenticated(renewal);
    unauthenticated(await refresh(token));
  }
  // A different login for the same user survives both races.
  noErrors(await refresh(original.refreshToken));
});

test('failure after inserting a successor rolls back the user, successor, and consumption marker', async () => {
  const original = await session();
  // Inject a downstream user lookup failure after the successor was inserted.
  // The trigger's deletion and the successor must both roll back with rotation.
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fail_session_issue AFTER INSERT ON RefreshToken
    WHEN EXISTS (SELECT 1 FROM RefreshToken WHERE sessionId = NEW.sessionId AND usedAt IS NOT NULL)
    BEGIN DELETE FROM User WHERE id = NEW.userId; END`);
  try {
    const result = await refresh(original.refreshToken);
    assert.equal(result.errors?.length, 1);
    assert.equal(result.errors![0].extensions?.code, 'INTERNAL_SERVER_ERROR');
    assert.match(result.errors![0].message, /user\.findUniqueOrThrow/);
    assert.match(result.errors![0].message, /No record was found/);
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER fail_session_issue');
  }
  assert.ok(await prisma.user.findUnique({ where: { id: original.user.id } }));
  const rows = await prisma.refreshToken.findMany({ where: { userId: original.user.id } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tokenHash, hashToken(original.refreshToken));
  assert.equal(rows[0].usedAt, null);
  noErrors(await refresh(original.refreshToken));
});

test('logout with an older rotated token revokes only that login session', async () => {
  const original = await session();
  const otherLogin = await request(`mutation($email:String!){login(email:$email,password:"test-password"){${fields}}}`, {
    email: `session-${nextUser}@example.test`,
  });
  noErrors(otherLogin);
  const otherUser = await session();
  const firstRotation = await refresh(original.refreshToken);
  noErrors(firstRotation);
  const secondRotation = await refresh(firstRotation.data!.refresh!.refreshToken);
  noErrors(secondRotation);
  noErrors(await logout(original.refreshToken));
  unauthenticated(await refresh(secondRotation.data!.refresh!.refreshToken));
  unauthenticated(await refresh(firstRotation.data!.refresh!.refreshToken));
  noErrors(await refresh(otherLogin.data!.login!.refreshToken));
  noErrors(await refresh(otherUser.refreshToken));
});

test('late replay revokes the session without affecting other logins or users', async () => {
  const original = await session();
  const otherLogin = await request(`mutation($email:String!){login(email:$email,password:"test-password"){${fields}}}`, {
    email: `session-${nextUser}@example.test`,
  });
  noErrors(otherLogin);
  const otherUser = await session();
  const rotated = await refresh(original.refreshToken);
  noErrors(rotated);
  await prisma.refreshToken.update({
    where: { tokenHash: hashToken(original.refreshToken) }, data: { usedAt: new Date(Date.now() - 61_000) },
  });
  unauthenticated(await refresh(original.refreshToken));
  unauthenticated(await refresh(rotated.data!.refresh!.refreshToken));
  assert.equal(await prisma.refreshToken.count({ where: { userId: original.user.id, usedAt: { not: null } } }), 0);
  noErrors(await refresh(otherLogin.data!.login!.refreshToken));
  noErrors(await refresh(otherUser.refreshToken));
});

test('rotation prunes expired rows only within its own session', async () => {
  const original = await session();
  const otherUser = await session();
  const rotated = await refresh(original.refreshToken);
  noErrors(rotated);
  await prisma.refreshToken.update({
    where: { tokenHash: hashToken(original.refreshToken) }, data: { expiresAt: new Date(0) },
  });
  await prisma.refreshToken.update({
    where: { tokenHash: hashToken(otherUser.refreshToken) }, data: { expiresAt: new Date(0) },
  });
  noErrors(await refresh(rotated.data!.refresh!.refreshToken));
  assert.equal(await prisma.refreshToken.count({ where: { tokenHash: hashToken(original.refreshToken) } }), 0);
  assert.equal(await prisma.refreshToken.count({ where: { tokenHash: hashToken(otherUser.refreshToken) } }), 1);
});
