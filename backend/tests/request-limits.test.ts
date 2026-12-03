import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import type { Context } from '../src/context.js';

// Limits every caller meets before and during execution: body size, parser tokens, query depth,
// and the Math Lab's input caps, rate limit and stored-row bounds.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'request-limits.db').replaceAll('\\', '/');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { signAccessToken } = await import('../src/auth.js');
const { startGraphQLServer, MAX_BODY_BYTES } = await import('../src/graphql-server.js');
const { queryParseOptions, MAX_QUERY_DEPTH, MAX_QUERY_TOKENS } = await import('../src/query-limits.js');
const { MAX_MARKOV_STATES, MAX_MATH_VALUES, MAX_DATASET_JSON_BYTES } = await import('../src/services/math.js');

const server = new ApolloServer<Context>({ typeDefs, resolvers, parseOptions: queryParseOptions });
const { url, httpServer } = await startGraphQLServer(server, 0, '127.0.0.1');
after(async () => { await server.stop(); httpServer.close(); await prisma.$disconnect(); });

await prisma.user.createMany({ data: ['math-a', 'math-b', 'math-c', 'math-d'].map(id => ({ id, email: id + '@example.test', passwordHash: 'x' })) });

async function post(body: string, user?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (user) headers.authorization = 'Bearer ' + signAccessToken(user);
  return fetch(url, { method: 'POST', headers, body });
}

async function gql(query: string, variables: Record<string, unknown> = {}, user?: string) {
  const res = await post(JSON.stringify({ query, variables }), user);
  return { status: res.status, body: await res.json() as { data?: Record<string, unknown>; errors?: { message: string; extensions?: { code?: string } }[] } };
}

// __type { fields { type { ofType { ... } } } } goes one level deeper per ofType.
const nested = (depth: number) => '{ __type(name: "Query") { fields { type { ' + 'ofType { '.repeat(depth - 4) + 'name' + ' }'.repeat(depth);

test('a body over the limit is refused before it is parsed', async () => {
  const res = await post(JSON.stringify({ query: '{ __typename }', padding: 'x'.repeat(MAX_BODY_BYTES) }));
  assert.equal(res.status, 413);
  res.body?.cancel();
});

test('a document over the token limit is refused by the parser', async () => {
  const { body } = await gql('{ ' + '__typename '.repeat(MAX_QUERY_TOKENS) + '}');
  // graphql-js words it "more that 5000 tokens".
  assert.match(body.errors?.[0]?.message ?? '', /more th[ae]t? \d+ tokens/i);
  assert.equal(body.data, undefined);
});

test('queries deeper than the limit are refused, the limit itself runs', async () => {
  const allowed = await gql(nested(MAX_QUERY_DEPTH));
  assert.equal(allowed.body.errors, undefined);
  const refused = await gql(nested(MAX_QUERY_DEPTH + 1));
  assert.equal(refused.status, 400);
  assert.equal(refused.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
});

test('a megabyte-sized root field is answered once per request, however it is aliased', async () => {
  assert.equal((await gql('{ datasets { id } }', {}, 'math-d')).body.errors, undefined);
  assert.equal((await gql('{ datasets { id name dataJson } jobs { id inputJson outputJson } }', {}, 'math-d')).body.errors, undefined);
  for (const query of [
    '{ a: datasets { id } b: datasets { id } }',
    '{ datasets { id } ...More } fragment More on Query { again: datasets { id } }',
    '{ ... on Query { a: datasets { id } } ... on Query { b: datasets { id } } }',
    // Repeated at depth: under one list, every alias is another copy of every row's JSON.
    '{ datasets { a: dataJson b: dataJson } }',
    '{ jobs { inputJson ...Job } } fragment Job on AnalysisJob { again: inputJson }',
    '{ datasets { ...Data ...Data } } fragment Data on Dataset { dataJson }',
    '{ jobs { id } more: jobs { outputJson } }',
  ]) {
    const refused = await gql(query, {}, 'math-d');
    assert.equal(refused.status, 400, query);
    assert.equal(refused.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT', query);
  }
});

test('fragments that spread each other many times over are counted in linear time', async () => {
  // Each fragment spreads the next twice: 2^24 paths if expanded, a few hundred tokens as written.
  const levels = 24;
  const fragments = Array.from({ length: levels }, (_, i) => `fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`).join(' ');
  const query = `{ ...F0 } ${fragments} fragment F${levels} on Query { me { id } }`;
  const started = Date.now();
  const response = await gql(query, {}, 'math-d');
  assert.ok(Date.now() - started < 3_000, 'answered without expanding every path');
  assert.equal(response.body.errors, undefined);
  // The same shape around a capped field is refused.
  const heavy = `{ ...F0 } ${fragments} fragment F${levels} on Query { datasets { id } }`;
  assert.equal((await gql(heavy, {}, 'math-d')).status, 400);
});

test('a customer data export is built once per request', async () => {
  const query = '{ a: shopifyDataRequestDownload(clientId: "c", requestKey: "k:1") { file } b: shopifyDataRequestDownload(clientId: "c", requestKey: "k:1") { file } }';
  const refused = await gql(query, {}, 'math-d');
  assert.equal(refused.status, 400);
  assert.match(refused.body.errors?.[0]?.message ?? '', /once per request/);
});

test('Math Lab input is bounded', async () => {
  const states = Array.from({ length: MAX_MARKOV_STATES + 1 }, (_, i) => 's' + i);
  const markov = await gql('mutation($s: [String!]!) { runMarkov(sequence: $s) { states } }', { s: states }, 'math-a');
  assert.equal(markov.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const longState = await gql('mutation($s: [String!]!) { runMarkov(sequence: $s) { states } }', { s: ['a', 'x'.repeat(101)] }, 'math-a');
  assert.equal(longState.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const values = Array.from({ length: MAX_MATH_VALUES + 1 }, (_, i) => i);
  const stats = await gql('mutation($v: [Float!]!) { runStats(values: $v) { n } }', { v: values }, 'math-a');
  assert.equal(stats.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const big = await gql('mutation($d: String!) { createDataset(name: "big", dataJson: $d) { id } }',
    { d: JSON.stringify('x'.repeat(MAX_DATASET_JSON_BYTES)) }, 'math-a');
  assert.equal(big.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  const notJson = await gql('mutation { createDataset(name: "bad", dataJson: "{") { id } }', {}, 'math-a');
  assert.equal(notJson.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  assert.equal(await prisma.analysisJob.count({ where: { userId: 'math-a' } }), 0);
  assert.equal(await prisma.dataset.count({ where: { userId: 'math-a' } }), 0);

  const ok = await gql('mutation($s: [String!]!) { runMarkov(sequence: $s) { states } }', { s: ['a', 'b', 'a'] }, 'math-a');
  assert.deepEqual(ok.body.data?.runMarkov, { states: ['a', 'b'] });
});

test('Math Lab runs are rate limited per user', async () => {
  const run = (user: string) => gql('mutation { runStats(values: [1, 2, 3]) { n } }', {}, user);
  for (let i = 0; i < 30; i++) assert.equal((await run('math-b')).body.errors, undefined);
  const limited = await run('math-b');
  assert.equal(limited.body.errors?.[0]?.extensions?.code, 'TOO_MANY_REQUESTS');
  // Another user's runs are counted apart.
  assert.equal((await run('math-c')).body.errors, undefined);
});

test('the run history is pruned to the newest per user; saved datasets are never deleted', async () => {
  const old = new Date('2026-01-01T00:00:00Z');
  // A legacy history far past SQLite's bound-parameter limit, with timestamps shared by many rows.
  const legacy = 40_000;
  for (let start = 0; start < legacy; start += 5_000) {
    await prisma.analysisJob.createMany({ data: Array.from({ length: 5_000 }, (_, i) => ({
      userId: 'math-c', type: 'STATS', inputJson: '{}', outputJson: '{}', createdAt: new Date(old.getTime() + Math.floor((start + i) / 7) * 1000),
    })) });
  }
  await prisma.dataset.createMany({ data: Array.from({ length: 105 }, (_, i) => ({
    userId: 'math-c', name: 'old ' + i, dataJson: '[]', createdAt: new Date(old.getTime() + Math.floor(i / 3) * 1000),
  })) });
  // Another user's rows, older than everything above, are not touched.
  await prisma.analysisJob.createMany({ data: Array.from({ length: 300 }, () => ({
    userId: 'math-d', type: 'STATS', inputJson: '{}', outputJson: '{}', createdAt: new Date('2025-01-01T00:00:00Z'),
  })) });
  await prisma.dataset.createMany({ data: Array.from({ length: 150 }, (_, i) => ({ userId: 'math-d', name: 'd ' + i, dataJson: '[]', createdAt: new Date('2025-01-01T00:00:00Z') })) });

  const newestFirst = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
  const expectedJobs = (await prisma.analysisJob.findMany({ where: { userId: 'math-c' }, orderBy: newestFirst, take: 199, select: { id: true } })).map(row => row.id);
  assert.equal((await gql('mutation { runStats(values: [4, 5]) { n } }', {}, 'math-c')).body.errors, undefined);
  assert.match((await gql('mutation { createDataset(name: "newest", dataJson: "[1]") { id } }', {}, 'math-c')).body.errors?.[0]?.message ?? '', /Delete one/);

  const kept = await prisma.analysisJob.findMany({ where: { userId: 'math-c' }, orderBy: newestFirst, select: { id: true, outputJson: true } });
  assert.equal(kept.length, 200);
  assert.notEqual(kept[0].outputJson, '{}', 'the new run is kept');
  assert.deepEqual(kept.slice(1).map(row => row.id), expectedJobs, 'the newest legacy rows are kept, ties broken by id');
  // 105 saved datasets (from before the limit): a new save is refused and none is deleted.
  assert.equal(await prisma.dataset.count({ where: { userId: 'math-c' } }), 105);
  assert.equal(await prisma.dataset.findFirst({ where: { userId: 'math-c', name: 'newest' } }), null);
  // Every one stays reachable a page at a time, and deleting brings the count under the limit.
  const page = await gql('{ datasets(offset: 100, limit: 100) { id } }', {}, 'math-c');
  assert.equal((page.body.data!.datasets as unknown[]).length, 5);
  assert.equal((await gql('{ datasets(limit: 101) { id } }', {}, 'math-c')).body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  const ids = (await prisma.dataset.findMany({ where: { userId: 'math-c' }, select: { id: true }, take: 6 })).map(row => row.id);
  const other = await prisma.dataset.findFirstOrThrow({ where: { userId: 'math-d' }, select: { id: true } });
  assert.equal((await gql('mutation($id: ID!) { deleteDataset(id: $id) }', { id: other.id }, 'math-c')).body.data?.deleteDataset, false);
  for (const id of ids) assert.equal((await gql('mutation($id: ID!) { deleteDataset(id: $id) }', { id }, 'math-c')).body.data?.deleteDataset, true);
  assert.equal((await gql('mutation { createDataset(name: "newest", dataJson: "[1]") { id } }', {}, 'math-c')).body.errors, undefined);
  assert.equal(await prisma.dataset.count({ where: { userId: 'math-c' } }), 100);
  assert.equal(await prisma.analysisJob.count({ where: { userId: 'math-d' } }), 300);
  assert.equal(await prisma.dataset.count({ where: { userId: 'math-d' } }), 150);
});

// Regression: a finite but huge input overflowed the sum to Infinity, and a GraphQL Float cannot
// carry that, so the response failed with an internal error naming the scalar instead of the input.
test('Math Lab results that overflow to a non-finite number are refused as bad input', async () => {
  const stats = await gql('mutation($v: [Float!]!) { runStats(values: $v) { mean variance } }', { v: [1e308, 1e308] }, 'math-a');
  assert.equal(stats.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  assert.match(stats.body.errors![0]!.message, /not a finite number/);

  const regression = await gql('mutation($x: [Float!]!, $y: [Float!]!) { runRegression(x: $x, y: $y) { slope r2 } }',
    { x: [1e308, -1e308, 0], y: [1e308, 1e308, 0] }, 'math-a');
  assert.equal(regression.body.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');

  // A refused run stores no history row, so a rejected request leaves the table as it was.
  assert.equal(await prisma.analysisJob.count({ where: { userId: 'math-a', type: { in: ['STATS', 'REGRESSION'] } } }), 0);
});

test('a lone surrogate in a string input is refused before it reaches the query engine', async () => {
  // A lone surrogate cannot be written as UTF-8, so it never arrives over HTTP; a GraphQL client
  // that sends variables directly can still produce one. The database would answer by quoting its
  // own source (an internal error), so the API refuses the text before any resolver runs.
  const { variablesWithLoneSurrogates } = await import('../src/query-limits.js');
  assert.deepEqual(variablesWithLoneSurrogates({ search: 'ok\ud800tail' }), ['search']);
  assert.deepEqual(variablesWithLoneSurrogates({ filter: { clientId: 'x\udc00' } }), ['filter']);
  // Well-formed text, including astral characters such as emoji, passes.
  assert.deepEqual(variablesWithLoneSurrogates({ search: '☃️', emoji: '🙂', plain: 'x'.repeat(10_000) }), []);

  const operation = await server.executeOperation({
    query: 'query($search: ID) { notifications(filter: { clientId: $search }) { edges { cursor } } }',
    variables: { search: '\ud800' },
  }, { contextValue: { userId: 'math-a' as never } });
  assert.equal(operation.body.kind, 'single');
  if (operation.body.kind !== 'single') throw new Error('Expected single response');
  assert.equal(operation.body.singleResult.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  assert.match(operation.body.singleResult.errors![0]!.message, /lone surrogate/);

  // The same character already stored cannot make a read fail either: only the request is refused.
  const fine = await gql('query($search: ID) { notifications(filter: { clientId: $search }) { edges { cursor } } }',
    { search: '☃️' }, 'math-a');
  assert.equal(fine.body.errors, undefined);
  assert.deepEqual(fine.body.data?.notifications, { edges: [] });
});
