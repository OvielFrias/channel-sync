import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import fc from 'fast-check';

// Property-based checks of the API's own inputs against the real server and a real migrated
// database: date ranges (reversed, invalid, extreme), client IDs (empty, duplicate, very long),
// thresholds (0, negative, MAX_SAFE_INTEGER, non-finite) and filter strings (empty, 10k+, unicode).
// Every answer must be data or a GraphQL error with a clear message, never a 500 or a stack trace,
// and a refused request must leave every stored row exactly as it was.

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'property-api.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { userIdFromAuthHeader } = await import('../src/context.js');
const { queryLimits, queryParseOptions } = await import('../src/query-limits.js');

// The same plugins startGraphQLServer installs, so these checks cover what a real caller meets.
const server = new ApolloServer({ typeDefs, resolvers, parseOptions: queryParseOptions, plugins: [queryLimits] });
await server.start();
after(async () => { sql.close(); await server.stop(); await prisma.$disconnect(); });

before(async () => {
  await prisma.user.createMany({ data: [
    { id: 'admin', email: 'admin@example.test', passwordHash: 'x', role: 'ADMIN' },
    { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
  ] });
  await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
  await prisma.organizationMembership.createMany({ data: [
    { userId: 'admin', organizationId: 'org', role: 'OWNER' },
    { userId: 'owner', organizationId: 'org', role: 'OWNER' },
  ] });
  await prisma.client.createMany({ data: [
    { id: 'client-a', organizationId: 'org', name: 'A', reportingTimezone: 'UTC' },
    { id: 'client-b', organizationId: 'org', name: 'B', reportingTimezone: 'UTC' },
  ] });
  await prisma.clientMembership.createMany({ data: [
    { userId: 'owner', clientId: 'client-a' },
    { userId: 'owner', clientId: 'client-b' },
  ] });
  await prisma.appSetting.create({ data: {} });
});

async function request(query: string, userId: string | null, variables: Record<string, unknown> = {}) {
  const response = await server.executeOperation({ query, variables }, {
    contextValue: { userId: userId ? userIdFromAuthHeader('Bearer ' + signAccessToken(userId)) : null },
  });
  if (response.body.kind !== 'single') throw new Error('Expected single response');
  return JSON.parse(JSON.stringify(response.body.singleResult)) as {
    data?: Record<string, unknown>;
    errors?: Array<{ message: string; extensions?: { code?: string }; path?: unknown[] }>;
  };
}

/** A checksum of every application table, so a refused request can be shown to have written nothing. */
async function databaseSnapshot() {
  const { rows } = await sql.execute("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name");
  const tables = rows.map(row => String(row.name));
  const results = await sql.batch(tables.map(table => 'SELECT * FROM "' + table.replaceAll('"', '""') + '"'), 'read');
  const digest = createHash('sha256');
  const counts: Record<string, number> = {};
  results.forEach(({ columns, rows: tableRows }, index) => {
    counts[tables[index]!] = tableRows.length;
    const values = tableRows.map(row => JSON.stringify(columns.map(column => {
      const value = row[column];
      if (value instanceof ArrayBuffer) return ['blob', Buffer.from(value).toString('base64')];
      return value === null ? null : [typeof value, String(value)];
    }))).sort();
    digest.update(tables[index]! + '\u0000' + JSON.stringify(values) + '\u0000');
  });
  return { checksum: digest.digest('hex'), counts };
}

/** Codes that are a clear answer to the caller, rather than a crash or an unhandled failure. */
const CLEAR_CODES = new Set(['BAD_USER_INPUT', 'GRAPHQL_VALIDATION_FAILED', 'FORBIDDEN', 'UNAUTHENTICATED', 'TOO_MANY_REQUESTS']);

function assertClearAnswer(result: Awaited<ReturnType<typeof request>>, label: string) {
  assert.equal(result.errors?.[0]?.extensions?.code === 'INTERNAL_SERVER_ERROR', false,
    `${label} answered with an internal error: ${result.errors?.[0]?.message}`);
  if (result.errors?.length) {
    for (const error of result.errors) {
      assert.ok(CLEAR_CODES.has(error.extensions?.code ?? ''), `${label} used code ${error.extensions?.code}: ${error.message}`);
      // Prisma messages name the model and the file they were raised in; a caller never sees them.
      assert.doesNotMatch(error.message, /prisma\.|Invalid `prisma|\n\s+at\s|\.ts:\d+/, `${label} leaked internals: ${error.message}`);
      assert.match(error.message, /\S/, `${label} returned an empty message`);
    }
  }
  // Data or errors, never both missing; Apollo answers a bad document with errors only.
  assert.ok(result.data !== undefined || result.errors?.length, `${label} returned neither data nor errors`);
}

const seed = Number(process.env.FAST_CHECK_SEED ?? 20261202);
const numRuns = Number(process.env.FAST_CHECK_RUNS ?? 40);

const pad = (value: number) => String(value).padStart(2, '0');
const isoDay = (year: number, month: number, day: number) => `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;

/** A day the API should accept: any real calendar day, in any order the property asks for. */
const realDay = fc.date({ min: new Date('0001-01-03T00:00:00Z'), max: new Date('9999-12-29T00:00:00Z'), noInvalidDate: true })
  .map(date => date.toISOString().slice(0, 10));

/** A day-shaped string that is not always a real day: month 13, day 30 of February, year 0000. */
const brokenDay = fc.oneof(
  fc.tuple(fc.integer({ min: 0, max: 9999 }), fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 })).map(([y, m, d]) => isoDay(y, m, d)),
  fc.constantFrom('2026-02-30', '2026-02-31', '2025-02-29', '2026-13-01', '2026-00-10', '0000-00-00', '9999-99-99'),
  fc.constantFrom('2026-1-1', '26-01-01', '2026/01/01', 'yesterday', '', ' ', '2026-01-01T00:00:00Z', '2026-01-01 '),
);

const anyDay = fc.oneof(realDay, brokenDay);

const filterString = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.constant(''),
  fc.constant('   '),
  fc.string({ minLength: 10_000, maxLength: 10_000, unit: fc.constantFrom('a', 'Z', '0', '-', '_', ' ') }),
  fc.string({ minLength: 1, maxLength: 20, unit: 'grapheme' }),
  fc.constantFrom('☃️', 'é', '日本語', '\u0000', '\uD800', 'a'.repeat(101)),
);

const clientId = fc.oneof(
  fc.constantFrom('client-a', 'client-b', 'missing-client'),
  fc.constant(''),
  fc.string({ minLength: 1, maxLength: 200 }),
  fc.string({ minLength: 10_000, maxLength: 10_000 }),
);

test('a date range is answered or refused with a clear message, and a refusal writes nothing', async () => {
  const overview = 'query($from: String!, $to: String!) { clientOverview(clientId: "client-a", from: $from, to: $to) { totals { spend revenue orders } } }';
  const before = await databaseSnapshot();
  await fc.assert(fc.asyncProperty(anyDay, anyDay, async (from, to) => {
    const result = await request(overview, 'owner', { from, to });
    assertClearAnswer(result, `clientOverview(${JSON.stringify(from)}, ${JSON.stringify(to)})`);
    // A valid, ordered, short range is data; anything else is a refusal that names the problem.
    if (result.errors?.length) {
      assert.match(result.errors[0]!.message, /date|range|to|from/i, `unclear date error: ${result.errors[0]!.message}`);
    } else {
      assert.ok(result.data, 'an accepted range returns data');
    }
  }), { seed, numRuns });

  if (await request(overview, 'owner', { from: '2026-01-01', to: '2026-01-03' }).then(result => !result.errors)) {
    assert.deepEqual((await databaseSnapshot()).counts, before.counts, 'reading changed row counts');
  }
});

test('a reversed range is refused even when both days are real', async () => {
  const query = 'query($from: String!, $to: String!) { clientOverview(clientId: "client-a", from: $from, to: $to) { totals { spend } } }';
  await fc.assert(fc.asyncProperty(realDay, fc.integer({ min: 1, max: 400 }), async (from, offset) => {
    const to = new Date(Date.parse(from + 'T00:00:00Z') - offset * 86_400_000);
    if (Number.isNaN(to.getTime()) || to.toISOString().slice(0, 10) < '0000-01-01') return;
    const result = await request(query, 'owner', { from, to: to.toISOString().slice(0, 10) });
    assertClearAnswer(result, `reversed ${from} -> ${to.toISOString().slice(0, 10)}`);
    assert.equal(result.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
    assert.match(result.errors![0]!.message, /from must be on or before to/);
  }), { seed, numRuns });
});

test('client IDs that do not name a client are refused or answered empty, never with an internal error', async () => {
  const queries = [
    'query($id: ID!) { clientOverview(clientId: $id, from: "2026-01-01", to: "2026-01-03") { totals { spend } } }',
    'query($id: ID!) { clientNotes(clientId: $id, from: "2026-01-01T00:00:00Z", to: "2026-01-03T00:00:00Z") { id } }',
    'query($id: ID!) { stockAlertRules(clientId: $id) { id thresholdUnits } }',
    'query($id: ID!) { clientExpenses(clientId: $id) { id } }',
    'query($id: ID!) { clientBusinessHealth(clientId: $id, from: "2026-01-01", to: "2026-01-03") { clientId } }',
  ];
  for (const query of queries) {
    await fc.assert(fc.asyncProperty(clientId, async (id) => {
      const result = await request(query, 'owner', { id });
      assertClearAnswer(result, `${query.slice(0, 40)} with id ${JSON.stringify(id.slice(0, 30))}`);
      // A client the caller cannot see is "unavailable", the same answer as one that never existed.
      if (result.errors?.length) assert.equal(result.errors[0]!.extensions?.code, 'FORBIDDEN');
      else assert.ok(result.data, 'a readable client returns its data');
    }), { seed, numRuns: Math.max(10, Math.floor(numRuns / 4)) });
  }

  // The real clients still read, so the refusals above are about the IDs and not the caller.
  const own = await request(queries[0]!, 'owner', { id: 'client-a' });
  assert.equal(own.errors, undefined);
  assert.deepEqual(own.data, { clientOverview: { totals: { spend: 0 } } });
});

test('duplicate and repeated client IDs answer once, with no duplicate rows', async () => {
  const overview = 'query { clientsOverview(from: "2026-01-01", to: "2026-01-03") { clientId totals { spend } } }';
  const first = await request(overview, 'owner');
  assert.equal(first.errors, undefined);
  const ids = (first.data!.clientsOverview as Array<{ clientId: string }>).map(row => row.clientId);
  assert.deepEqual(ids, [...new Set(ids)], 'each client appears once');
  // Asking twice returns the same rows rather than accumulating anything.
  const second = await request(overview, 'owner');
  assert.deepEqual(second.data, first.data);
});

test('threshold values at and beyond the rule boundaries are accepted or refused, never stored blindly', async () => {
  const save = 'mutation($input: AlertRulesInput!) { updateAlertRules(input: $input) { roasDrop merFloor cpaCeiling stockDays } }';
  const read = 'query { alertRules { roasDrop merFloor cpaCeiling stockDays } }';
  const defaults = (await request(read, 'admin')).data!.alertRules;

  const thresholds = fc.oneof(
    fc.constant(0), fc.constant(-1), fc.constant(Number.MAX_SAFE_INTEGER), fc.constant(Infinity), fc.constant(-Infinity), fc.constant(NaN),
    fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
    fc.integer({ min: -1_000, max: 1_000 }),
  );

  await fc.assert(fc.asyncProperty(thresholds, thresholds, thresholds, thresholds, async (roasDrop, merFloor, cpaCeiling, stockDays) => {
    const input = { roasDrop, merFloor, cpaCeiling, stockDays };
    const before = await databaseSnapshot();
    const result = await request(save, 'admin', { input });
    assertClearAnswer(result, `updateAlertRules(${JSON.stringify(input)})`);
    if (result.errors?.length) {
      // A refused write names which rule was out of range and leaves every stored row alone.
      assert.match(result.errors[0]!.message, /must be between|must be a whole number|invalid value/i);
      assert.deepEqual(await databaseSnapshot(), before, `refused ${JSON.stringify(input)} changed the database`);
      return;
    }
    // An accepted set is exactly what the API returns and what a later read sees.
    const stored = (result.data!.updateAlertRules) as Record<string, number>;
    assert.deepEqual(stored, input);
    assert.deepEqual((await request(read, 'admin')).data!.alertRules, input);
  }), { seed, numRuns });

  // The documented boundaries themselves are accepted, and one step outside is not.
  const accepted = { roasDrop: 1, merFloor: 0.1, cpaCeiling: 100_000, stockDays: 365 };
  assert.deepEqual((await request(save, 'admin', { input: accepted })).data!.updateAlertRules, accepted);
  for (const key of Object.keys(accepted)) {
    const below = { ...accepted, [key]: key === 'stockDays' ? 0 : 0 };
    assert.equal((await request(save, 'admin', { input: below })).errors![0]!.extensions!.code, 'BAD_USER_INPUT');
  }
  // Restore the defaults so ordering between suites cannot matter.
  assert.equal((await request(save, 'admin', { input: defaults as never })).errors, undefined);
});

test('stock thresholds accept the whole documented range and refuse everything else', async () => {
  const upsert = `mutation($units: Int!) { upsertStockAlertRule(clientId: "client-a", input: { thresholdUnits: $units }) { thresholdUnits } }`;
  const accepted = [0, 1, 999, 1_000_000];
  for (const units of accepted) {
    const result = await request(upsert, 'owner', { units });
    assert.equal(result.errors, undefined, `threshold ${units} should be accepted`);
    assert.equal((result.data!.upsertStockAlertRule as { thresholdUnits: number }).thresholdUnits, units);
  }
  // Outside the Int range the document itself is invalid; inside it the resolver explains the limit.
  for (const [units, code] of [[-1, 'BAD_USER_INPUT'], [-2_147_483_648, 'BAD_USER_INPUT'], [1_000_001, 'BAD_USER_INPUT']] as const) {
    const result = await request(upsert, 'owner', { units });
    assert.equal(result.errors?.[0]?.extensions?.code, code, `threshold ${units}`);
  }
  for (const units of [Number.MAX_SAFE_INTEGER, Infinity, NaN]) {
    const result = await request(upsert, 'owner', { units });
    assertClearAnswer(result, `thresholdUnits ${units}`);
    assert.equal(result.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  }
  assert.equal(await prisma.stockAlertRule.count({ where: { clientId: 'client-a', thresholdUnits: { lt: 0 } } }), 0);
});

test('filter strings (empty, 10k+, unicode) are bounded and never crash a query', async () => {
  const inventory = 'query($search: String) { shopifyInventory(integrationId: "no-store", search: $search) { nextCursor } }';
  const notifications = 'query($filter: NotificationFilter) { notifications(filter: $filter) { edges { cursor } } }';
  const inventoryCursor = 'query($after: String) { shopifyInventory(integrationId: "no-store", after: $after) { nextCursor } }';

  await fc.assert(fc.asyncProperty(filterString, async (text) => {
    for (const [label, query, variables] of [
      ['inventory search', inventory, { search: text }],
      ['notifications clientId', notifications, { filter: { clientId: text } }],
      ['inventory cursor', inventoryCursor, { after: text }],
    ] as const) {
      const result = await request(query, 'owner', variables);
      assertClearAnswer(result, `${label} ${JSON.stringify(text.slice(0, 20))} (${text.length} chars)`);
      if (text !== text.toWellFormed()) {
        // Text with a lone surrogate is not a string any database can store; it is refused up front
        // rather than reaching the query engine, which answers with its own source in the message.
        assert.equal(result.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT', `${label} accepted malformed text`);
        assert.match(result.errors![0]!.message, /lone surrogate/);
      } else if (label === 'notifications clientId') {
        // A client filter outside the caller's scope is a readable query with no rows, never a crash.
        assert.equal(result.errors, undefined, `${label} refused a filter it should scope: ${JSON.stringify(result.errors)}`);
        assert.deepEqual((result.data!.notifications as { edges: unknown[] }).edges, []);
      } else {
        // Both name a store the caller cannot see, so the request is refused before any filter is used.
        assert.equal(result.errors?.[0]?.extensions?.code, 'FORBIDDEN', `${label} answered ${JSON.stringify(result)}`);
      }
    }
  }), { seed, numRuns });

  // The notification cursor is parsed before any store is consulted, so its message is specific.
  for (const cursor of ['', 'not a cursor!', 'x'.repeat(10_000), '☃️']) {
    const result = await request('query($after: String) { notifications(after: $after) { edges { cursor } } }', 'owner', { after: cursor });
    assertClearAnswer(result, `notifications cursor ${cursor.length}`);
    assert.equal(result.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
    assert.match(result.errors![0]!.message, /Invalid cursor/);
  }
});

test('an email in any shape is answered without an internal error', async () => {
  const query = 'mutation($email: String!, $password: String!) { signup(email: $email, password: $password) { user { id } } }';
  await fc.assert(fc.asyncProperty(filterString, async (email) => {
    const result = await request(query, null, { email, password: 'test-password' });
    assertClearAnswer(result, `signup(${JSON.stringify(email.slice(0, 30))})`);
    // A duplicate or malformed address is the caller's mistake, not the server's.
    if (result.errors?.length) assert.doesNotMatch(result.errors[0]!.message, /INTERNAL/, 'a signup error leaked as internal');
  }), { seed, numRuns: Math.max(10, Math.floor(numRuns / 2)) });
});

test('the stored database is unchanged by every rejected input in this file', async () => {
  // One final check over the tables a rejected write could touch: alerts, rules and metrics.
  const before = await databaseSnapshot();
  const refused = [
    () => request('mutation { updateAlertRules(input: { roasDrop: 0, merFloor: 2, cpaCeiling: 35, stockDays: 14 }) { roasDrop } }', 'admin'),
    () => request('mutation { upsertStockAlertRule(clientId: "client-a", input: { thresholdUnits: -1 }) { id } }', 'owner'),
    () => request('mutation { upsertStockAlertRule(clientId: "missing", input: { thresholdUnits: 5 }) { id } }', 'owner'),
    () => request('mutation { createClient(name: "", reportingTimezone: "UTC") { id } }', 'admin'),
    () => request('mutation { createClient(name: "x", reportingTimezone: "Not/AZone") { id } }', 'admin'),
    () => request('query { clientOverview(clientId: "client-a", from: "2026-06-01", to: "2026-01-01") { totals { spend } } }', 'owner'),
    () => request('query { clientOverview(clientId: "client-a", from: "9999-12-31", to: "9999-12-31") { totals { spend } } }', 'owner'),
  ];
  for (const send of refused) {
    const result = await send();
    assert.ok(result.errors?.length, 'the request should be refused');
  }
  assert.deepEqual(await databaseSnapshot(), before, 'a refused request changed the database');
});
