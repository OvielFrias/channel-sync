import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApolloServer } from '@apollo/server';
import { createClient, type Client } from '@libsql/client';
import {
  buildSchema, getNamedType, getOperationAST, getVariableValues, isCompositeType,
  isEnumType, isInputObjectType, isListType, isNonNullType, parse,
  type GraphQLField, type GraphQLInputType, type GraphQLSchema,
} from 'graphql';
import type { Context } from '../src/context.js';

type Variables = Record<string, unknown>;
type Operation = 'query' | 'mutation';
type Account = 'admin' | 'analyst';
interface FuzzCase {
  id: string;
  query: string;
  variables: Variables;
  account: Account;
  expectedMessage?: string;
}

const seed = process.env.GRAPHQL_FUZZ_SEED ?? '93';
const onlyCase = process.env.GRAPHQL_FUZZ_CASE;
const clientId = 'fuzz-client';
const metaId = 'fuzz-meta';
const shopifyId = 'fuzz-shopify';

function random(label: string): number {
  return createHash('sha256').update(JSON.stringify([seed, label])).digest().readUInt32BE(0);
}

function validValue(type: GraphQLInputType): unknown {
  if (isNonNullType(type)) return validValue(type.ofType);
  if (isListType(type)) return [validValue(type.ofType)];
  if (isEnumType(type)) return type.getValues()[0].name;
  if (isInputObjectType(type)) {
    return Object.fromEntries(Object.values(type.getFields())
      .filter(field => isNonNullType(field.type) && field.defaultValue === undefined)
      .map(field => [field.name, validValue(field.type)]));
  }
  switch (type.name) {
    case 'String': case 'ID': return 'fixture';
    case 'Boolean': return true;
    case 'Int': case 'Float': return 1;
    default: throw new Error('Add a fuzz value for scalar ' + type.name);
  }
}

function* malformed(type: GraphQLInputType, label: string): Generator<[string, unknown]> {
  const sample = random(label);
  const marker = 'fuzz_' + sample.toString(16);
  if (isNonNullType(type)) {
    yield ['null', null];
    type = type.ofType;
  }
  if (isListType(type)) {
    for (const [variant, value] of malformed(type.ofType, label + '.item')) {
      yield ['item.' + variant, [validValue(type.ofType), value]];
    }
  } else if (isInputObjectType(type)) {
    yield ['wrong-type', marker];
    const valid = validValue(type) as Variables;
    yield ['unknown-field', { ...valid, ['unknown_' + marker]: true }];
    for (const field of Object.values(type.getFields())) {
      if (isNonNullType(field.type) && field.defaultValue === undefined) {
        const { [field.name]: omitted, ...rest } = valid;
        yield [field.name + '.missing', rest];
      }
      for (const [variant, value] of malformed(field.type, label + '.' + field.name)) {
        yield [field.name + '.' + variant, { ...valid, [field.name]: value }];
      }
    }
  } else if (isEnumType(type)) {
    const unknown = 'UNKNOWN_' + marker.toUpperCase();
    assert.equal(type.getValue(unknown), undefined);
    yield ['unknown-enum', unknown];
  } else {
    yield ['wrong-type', sample % 2 ? { [marker]: true } : [marker]];
    if (type.name === 'Int') {
      const overflow = 2 ** 31 + sample % 1000;
      yield ['overflow', sample % 2 ? overflow : -overflow - 1];
      yield ['fraction', sample % 1000 + 0.5];
    }
  }
}

function document(operation: Operation, field: GraphQLField<unknown, unknown>, names: string[]): string {
  const args = field.args.filter(arg => names.includes(arg.name));
  const definitions = args.map(arg => '$' + arg.name + ': ' + arg.type).join(', ');
  const bindings = args.map(arg => arg.name + ': $' + arg.name).join(', ');
  const selection = isCompositeType(getNamedType(field.type)) ? ' { __typename }' : '';
  return operation + ' Fuzz(' + definitions + ') { ' + field.name + '(' + bindings + ')' + selection + ' }';
}

function* schemaCases(schema: GraphQLSchema): Generator<FuzzCase> {
  const roots = { query: schema.getQueryType(), mutation: schema.getMutationType() };
  for (const operation of ['query', 'mutation'] as const) {
    for (const field of Object.values(roots[operation]?.getFields() ?? {})) {
      for (const target of field.args) {
        const label = operation + '.' + field.name + '.' + target.name;
        const supplied = field.args.filter(arg => arg === target || (isNonNullType(arg.type) && arg.defaultValue === undefined));
        const query = document(operation, field, supplied.map(arg => arg.name));
        const valid = Object.fromEntries(supplied.map(arg => [arg.name, validValue(arg.type)]));
        const account = random(label + '.account') % 2 ? 'admin' : 'analyst';
        if (isNonNullType(target.type) && target.defaultValue === undefined) {
          const { [target.name]: omitted, ...variables } = valid;
          yield { id: label + '.missing', query, variables, account };
        }
        for (const [variant, value] of malformed(target.type, label)) {
          yield { id: label + '.' + variant, query, variables: { ...valid, [target.name]: value }, account };
        }
      }
    }
  }
}

function* resolverCases(schema: GraphQLSchema): Generator<FuzzCase> {
  function checked(operation: Operation, name: string, variant: string, variables: Variables,
    expectedMessage: string, account: Account = 'admin'): FuzzCase {
    const root = operation === 'query' ? schema.getQueryType() : schema.getMutationType();
    const field = root?.getFields()[name];
    assert.ok(field, 'Missing resolver fuzz target ' + name);
    return { id: 'resolver.' + name + '.' + variant, query: document(operation, field, Object.keys(variables)),
      variables, account, expectedMessage };
  }

  yield checked('query', 'clients', 'limit', { limit: 501 + random('clients.limit') % 1000 },
    'limit must be 1..500', 'analyst');
  yield checked('query', 'notifications', 'cursor', { after: '!' + random('notifications.cursor') },
    'Invalid cursor', 'analyst');
  // February has no day 30 or 31 even in leap years. Keep the range ordered to isolate the invalid day.
  const year = 2000 + random('dailyStats.year') % 100;
  const invalidDay = year + '-02-' + (30 + random('dailyStats.day') % 2);
  const rangeError = 'from and to must be YYYY-MM-DD dates, from <= to, at most 366 days apart';
  yield checked('query', 'metaDailyStats', 'calendar-day', {
    integrationId: metaId, from: invalidDay, to: year + '-03-05',
  }, rangeError, 'analyst');
  yield checked('query', 'shopifyDailyStats', 'calendar-day', {
    integrationId: shopifyId, from: year + '-02-01', to: invalidDay,
  }, rangeError, 'analyst');
  yield checked('mutation', 'updateClient', 'timezone', {
    id: clientId, name: 'Changed name', reportingTimezone: 'Invalid/' + random('updateClient.timezone'),
  }, 'Invalid IANA timezone');
  yield checked('mutation', 'deleteClient', 'confirmation', {
    id: clientId, confirmName: 'Incorrect ' + random('deleteClient.confirmName'),
  }, 'Type the client name exactly as shown to delete it');
  yield checked('mutation', 'upsertStockAlertRule', 'threshold', {
    clientId, input: { thresholdUnits: -1 - random('upsertStockAlertRule.threshold') % 1000 },
  }, 'thresholdUnits must be a whole number 0..1000000');
  yield checked('mutation', 'updateAlertRules', 'stock-days', {
    input: { roasDrop: 25, merFloor: 2, cpaCeiling: 35, stockDays: 366 + random('updateAlertRules.stockDays') % 1000 },
  }, 'stockDays must be between 1 and 365');
}

function expectedCoercionMessage(schema: GraphQLSchema, entry: FuzzCase): string {
  const operation = getOperationAST(parse(entry.query));
  assert.ok(operation);
  const result = getVariableValues(schema, operation.variableDefinitions ?? [], entry.variables);
  assert.ok(result.errors?.length === 1, 'Generated input must violate exactly one GraphQL variable rule');
  return result.errors[0].message;
}

async function snapshot(sql: Client, tables: string[]) {
  const results = await sql.batch(tables.map(table => 'SELECT * FROM "' + table.replaceAll('"', '""') + '"'), 'read');
  return Object.fromEntries(results.map(({ columns, rows }, index) => {
    const values = rows.map(row => JSON.stringify(columns.map(column => {
      const value = row[column];
      if (value instanceof ArrayBuffer) return ['blob', Buffer.from(value).toString('base64')];
      return value === null ? null : [typeof value, String(value)];
    }))).sort();
    return [tables[index], { count: rows.length, checksum: createHash('sha256').update(JSON.stringify(values)).digest('hex') }];
  }));
}

async function run(databaseUrl: string) {
  const { prisma } = await import('../src/prisma.js');
  const { signAccessToken } = await import('../src/auth.js');
  const { startGraphQLServer } = await import('../src/graphql-server.js');
  const { typeDefs } = await import('../src/schema.js');
  const { resolvers } = await import('../src/resolvers.js');
  const schema = buildSchema(typeDefs);
  const server = new ApolloServer<Context>({ typeDefs, resolvers });
  const sql = createClient({ url: databaseUrl, intMode: 'bigint' });
  let listening = false;
  try {
    await prisma.user.createMany({ data: [
      { id: 'fuzz-admin', email: 'admin@example.test', passwordHash: 'unused-fixture', role: 'ADMIN' },
      { id: 'fuzz-analyst', email: 'analyst@example.test', passwordHash: 'unused-fixture' },
    ] });
    await prisma.organization.create({ data: { id: 'fuzz-org', name: 'Fixture Organization' } });
    await prisma.organizationMembership.createMany({ data: [
      { userId: 'fuzz-admin', organizationId: 'fuzz-org', role: 'OWNER' },
      { userId: 'fuzz-analyst', organizationId: 'fuzz-org', role: 'ANALYST' },
    ] });
    await prisma.client.create({ data: { id: clientId, organizationId: 'fuzz-org', name: 'Fixture Client', reportingTimezone: 'UTC' } });
    await prisma.clientMembership.create({ data: { userId: 'fuzz-analyst', clientId } });
    await prisma.integration.createMany({ data: [
      { id: metaId, clientId, platform: 'meta_ads', sourceAccountId: 'fuzz-meta-account', sourceTimezone: 'UTC' },
      { id: shopifyId, clientId, platform: 'shopify', sourceAccountId: 'fuzz-shopify-account', sourceTimezone: 'UTC' },
    ] });
    await prisma.stockAlertRule.create({ data: { clientId, thresholdUnits: 15 } });
    await prisma.appSetting.create({ data: {} });

    const tokens = { admin: signAccessToken('fuzz-admin'), analyst: signAccessToken('fuzz-analyst') };
    const { url } = await startGraphQLServer(server, 0, '127.0.0.1');
    listening = true;
    function request(account: Account, query: string, variables: Variables = {}) {
      return fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokens[account] },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(5000),
      });
    }
    for (const account of ['admin', 'analyst'] as const) {
      const response = await request(account, '{ me { id } clients { id } }');
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { data: { me: { id: 'fuzz-' + account }, clients: [{ id: clientId }] } });
    }

    const { rows } = await sql.execute("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name");
    const tables = rows.map(row => String(row.name));
    assert.ok(tables.includes('Client') && tables.includes('User'), 'Snapshot must include application tables');
    const before = await snapshot(sql, tables);
    const cases = [...schemaCases(schema), ...resolverCases(schema)];
    const selected = onlyCase === undefined ? cases : cases.filter(entry => entry.id === onlyCase);
    assert.ok(selected.length, 'No cases match GRAPHQL_FUZZ_CASE=' + JSON.stringify(onlyCase));
    for (const entry of selected) {
      try {
        const message = entry.expectedMessage ?? expectedCoercionMessage(schema, entry);
        const response = await request(entry.account, entry.query, entry.variables);
        const body = await response.text();
        assert.deepEqual(await snapshot(sql, tables), before, 'Rejected request changed the database');
        assert.equal(response.status, entry.expectedMessage === undefined ? 400 : 200, body);
        const result = JSON.parse(body);
        assert.deepEqual(Object.keys(result).sort(), entry.expectedMessage === undefined ? ['errors'] : ['data', 'errors'], body);
        assert.ok(Array.isArray(result.errors) && result.errors.length === 1, body);
        const [error] = result.errors;
        assert.equal(error.message, message);
        // An exact public message and code also reject prisma details and stacktrace extensions.
        assert.deepEqual(error.extensions, { code: 'BAD_USER_INPUT' });
        assert.deepEqual(Object.keys(error).sort(),
          entry.expectedMessage === undefined ? ['extensions', 'locations', 'message'] : ['extensions', 'locations', 'message', 'path']);
        assert.equal(result.data, entry.expectedMessage === undefined ? undefined : null, body);
      } catch (error) {
        console.error(JSON.stringify({ seed, case: entry.id, operation: entry.query, variables: entry.variables, account: entry.account }, null, 2));
        throw error;
      }
    }
    console.log('Passed ' + selected.length + ' GraphQL fuzz cases (seed ' + JSON.stringify(seed) + ')');
  } finally {
    sql.close();
    try {
      if (listening) await server.stop();
    } finally {
      await prisma.$disconnect();
    }
  }
}

const folder = await mkdtemp(path.join(tmpdir(), 'channelsync-graphql-fuzz-'));
try {
  const file = path.join(folder, 'fuzz.db');
  await writeFile(file, '');
  const databaseUrl = 'file:' + file.replaceAll('\\', '/');
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    DOTENV_CONFIG_PATH: path.join(folder, '.env'),
    NODE_ENV: 'production',
    JWT_SECRET: 'graphql-fuzz-fixture-secret',
    JWT_ACCESS_TTL: '15m',
    SYNC_SCHEDULE: 'off',
    ALLOW_DEMO_SEED: 'false',
  });
  console.log('GraphQL fuzz seed ' + JSON.stringify(seed));
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { stdio: 'inherit' });
  await run(databaseUrl);
} finally {
  await rm(folder, { recursive: true, force: true });
}
