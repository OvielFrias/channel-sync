import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'business-health.db').replaceAll('\\', '/');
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
function allowed(result: Awaited<ReturnType<typeof request>>) { assert.equal(result.errors, undefined); }
function denied(result: Awaited<ReturnType<typeof request>>, code = 'FORBIDDEN') {
  assert.ok(result.errors?.length);
  assert.equal(result.errors?.[0].extensions?.code, code);
}

await prisma.user.createMany({ data: [
  { id: 'owner-a', email: 'owner-a@example.test', passwordHash: 'x' },
  { id: 'admin-a', email: 'admin-a@example.test', passwordHash: 'x' },
  { id: 'analyst-a', email: 'analyst-a@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
  { id: 'outsider', email: 'outsider@example.test', passwordHash: 'x' },
] });
await prisma.organization.createMany({ data: [
  { id: 'org-a', name: 'Org A' },
  { id: 'org-b', name: 'Org B' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'admin-a', organizationId: 'org-a', role: 'ADMIN' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', organizationId: 'org-a', name: 'Client A', reportingTimezone: 'UTC' },
  { id: 'client-a2', organizationId: 'org-a', name: 'Client A2', reportingTimezone: 'UTC' },
  { id: 'client-a3', organizationId: 'org-a', name: 'Client A3', reportingTimezone: 'UTC' },
  { id: 'client-b', organizationId: 'org-b', name: 'Client B', reportingTimezone: 'UTC' },
] });
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'client-a' } });

const expenseFields = 'id clientId name type amount startDate endDate createdAt updatedAt';
const settingFields = 'id clientId productKey leadTimeDays fallbackUnitCost createdAt updatedAt';
const defaultFields = 'clientId defaultLeadTimeDays paybackWindowDays currency createdAt updatedAt';
const addExpenseMutation = `mutation($clientId: ID!, $name: String!, $type: ExpenseType!, $amount: String!,
  $startDate: String!, $endDate: String) {
  addClientExpense(clientId: $clientId,
    input: { name: $name, type: $type, amount: $amount, startDate: $startDate, endDate: $endDate }) { ${expenseFields} }
}`;
const upsertSettingMutation = `mutation($clientId: ID!, $input: ProductSettingInput!) {
  upsertProductSetting(clientId: $clientId, input: $input) { ${settingFields} }
}`;
// Test inputs carry clientId for readability; the API takes it as its own argument.
function settingVariables({ clientId, ...input }: Record<string, unknown>) { return { clientId, input }; }
const setDefaultsMutation = `mutation($clientId: ID!, $input: ClientBusinessDefaultsInput!) {
  setClientBusinessDefaults(clientId: $clientId, input: $input) { ${defaultFields} }
}`;

function expenseVariables(overrides: Record<string, unknown> = {}) {
  return {
    clientId: 'client-a', name: 'Retainer', type: 'FIXED_MONTHLY', amount: '100.00',
    startDate: '2026-01-01', endDate: null, ...overrides,
  };
}

test('expense, product setting, and default validation rejects bad input', async () => {
  for (const variables of [
    { amount: '0' },
    { amount: '0.0000' },
    { amount: '-1' },
    { amount: '1.12345' },
    { amount: 'not-a-number' },
    { name: '   ' },
    { startDate: '2026-02-30' },
    { startDate: '20260101' },
    { startDate: '2026-05-02', endDate: '2026-05-01' },
    { type: 'PER_ORDER_PERCENT', amount: '100.0001' },
    // An unknown expense type is rejected by the enum before the resolver.
  ]) {
    denied(await request(addExpenseMutation, 'owner-a', expenseVariables(variables)), 'BAD_USER_INPUT');
  }
  assert.equal(await prisma.clientExpense.count({ where: { clientId: 'client-a' } }), 0);

  for (const input of [
    { clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/1', leadTimeDays: 366 },
    { clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/1', leadTimeDays: -1 },
    { clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/1', fallbackUnitCost: '-0.01' },
    { clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/1', fallbackUnitCost: '1.12345' },
    { clientId: 'client-a', productKey: '   ' },
  ]) {
    denied(await request(upsertSettingMutation, 'owner-a', settingVariables(input)), 'BAD_USER_INPUT');
  }
  assert.equal(await prisma.productSetting.count(), 0);

  for (const input of [
    { defaultLeadTimeDays: 366 },
    { defaultLeadTimeDays: -1 },
    { paybackWindowDays: 0 },
    { paybackWindowDays: 731 },
  ]) {
    denied(await request(setDefaultsMutation, 'owner-a', { clientId: 'client-a', input }), 'BAD_USER_INPUT');
  }
  assert.equal(await prisma.clientBusinessDefault.count(), 0);

  const unknownType = await request(
    'mutation { addClientExpense(clientId:"client-a",input:{name:"x",type:PERCENT,amount:"1.00",startDate:"2026-01-01"}) { id } }',
    'owner-a',
  );
  assert.equal(unknownType.errors?.[0].extensions?.code, 'GRAPHQL_VALIDATION_FAILED');
});

test('organization OWNER and ADMIN can write expenses, product settings, and defaults', async () => {
  const fixed = await request(addExpenseMutation, 'owner-a', expenseVariables({
    name: 'Monthly retainer', type: 'FIXED_MONTHLY', amount: '1250.50',
    startDate: '2026-01-01', endDate: '2026-12-31',
  }));
  allowed(fixed);
  assert.deepEqual(
    (({ name, type, amount, startDate, endDate }) => ({ name, type, amount, startDate, endDate }))(
      fixed.data!.addClientExpense as Record<string, unknown>,
    ),
    { name: 'Monthly retainer', type: 'FIXED_MONTHLY', amount: '1250.50', startDate: '2026-01-01', endDate: '2026-12-31' },
  );

  const percent = await request(addExpenseMutation, 'admin-a', expenseVariables({
    name: 'Percent of order', type: 'PER_ORDER_PERCENT', amount: '100', startDate: '2026-02-01', endDate: null,
  }));
  allowed(percent);
  assert.equal((percent.data!.addClientExpense as { amount: string }).amount, '100');

  const createdSetting = await request(upsertSettingMutation, 'admin-a', settingVariables({ clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/42', leadTimeDays: 14, fallbackUnitCost: '3.75' }));
  allowed(createdSetting);
  const setting = createdSetting.data!.upsertProductSetting as { id: string; leadTimeDays: number; fallbackUnitCost: string };
  assert.equal(setting.leadTimeDays, 14);
  assert.equal(setting.fallbackUnitCost, '3.75');

  const updatedSetting = await request(upsertSettingMutation, 'owner-a', settingVariables({ clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/42', leadTimeDays: 21, fallbackUnitCost: '4.00' }));
  allowed(updatedSetting);
  assert.equal((updatedSetting.data!.upsertProductSetting as { id: string }).id, setting.id);
  assert.equal((updatedSetting.data!.upsertProductSetting as { leadTimeDays: number }).leadTimeDays, 21);
  assert.equal(await prisma.productSetting.count({ where: { clientId: 'client-a' } }), 1);

  const defaults = await request(setDefaultsMutation, 'owner-a', {
    clientId: 'client-a',
    input: { defaultLeadTimeDays: 7, paybackWindowDays: 30, currency: 'USD' },
  });
  allowed(defaults);
  assert.deepEqual(
    (({ defaultLeadTimeDays, paybackWindowDays, currency }) => ({ defaultLeadTimeDays, paybackWindowDays, currency }))(
      defaults.data!.setClientBusinessDefaults as Record<string, unknown>,
    ),
    { defaultLeadTimeDays: 7, paybackWindowDays: 30, currency: 'USD' },
  );

  const read = await request(`{ clientExpenses(clientId:"client-a") { ${expenseFields} } }`, 'owner-a');
  allowed(read);
  assert.equal((read.data!.clientExpenses as unknown[]).length, 2);
  const readDefaults = await request('{ clientBusinessDefaults(clientId:"client-a") { defaultLeadTimeDays paybackWindowDays currency } }', 'admin-a');
  allowed(readDefaults);
  assert.deepEqual(readDefaults.data!.clientBusinessDefaults, {
    defaultLeadTimeDays: 7, paybackWindowDays: 30, currency: 'USD',
  });
});

test('product setting patches preserve omitted fields and clear explicit nulls', async () => {
  const key = { clientId: 'client-a3', productKey: 'patch-test' };
  const save = async (changes: Record<string, unknown>) => {
    const result = await request(upsertSettingMutation, 'owner-a', settingVariables({ ...key, ...changes }));
    allowed(result);
    const { fallbackUnitCost, leadTimeDays } = result.data!.upsertProductSetting as Record<string, unknown>;
    return { fallbackUnitCost, leadTimeDays };
  };
  assert.deepEqual(await save({ fallbackUnitCost: '25' }), { fallbackUnitCost: '25', leadTimeDays: null });
  assert.deepEqual(await save({ leadTimeDays: 9 }), { fallbackUnitCost: '25', leadTimeDays: 9 });
  assert.deepEqual(await save({ fallbackUnitCost: null }), { fallbackUnitCost: null, leadTimeDays: 9 });
  assert.deepEqual(await save({ leadTimeDays: null }), { fallbackUnitCost: null, leadTimeDays: null });
});

test('analysts read assigned clients but cannot write business-health data', async () => {
  const expenses = await request(`{ clientExpenses(clientId:"client-a") { ${expenseFields} } }`, 'analyst-a');
  allowed(expenses);
  assert.equal((expenses.data!.clientExpenses as unknown[]).length, 2);
  const settings = await request(`{ clientProductSettings(clientId:"client-a") { ${settingFields} } }`, 'analyst-a');
  allowed(settings);
  assert.equal((settings.data!.clientProductSettings as unknown[]).length, 1);
  const defaults = await request(`{ clientBusinessDefaults(clientId:"client-a") { ${defaultFields} } }`, 'analyst-a');
  allowed(defaults);
  assert.equal((defaults.data!.clientBusinessDefaults as { currency: string }).currency, 'USD');

  const expense = await prisma.clientExpense.findFirstOrThrow({ where: { clientId: 'client-a' } });
  const attempts: [string, Record<string, unknown>][] = [
    [addExpenseMutation, expenseVariables()],
    ['mutation($id: ID!, $endDate: String!) { endClientExpense(id: $id, endDate: $endDate) { id } }',
      { id: expense.id, endDate: '2026-06-30' }],
    [`mutation($id: ID!, $input: ClientExpenseInput!) { replaceClientExpense(id: $id, input: $input) { id } }`,
      { id: expense.id, input: { name: 'No', type: 'FIXED_MONTHLY', amount: '1.00', startDate: '2026-07-01' } }],
    [upsertSettingMutation, settingVariables({ clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/99', leadTimeDays: 1 })],
    [setDefaultsMutation, { clientId: 'client-a', input: { currency: 'EUR' } }],
  ];
  for (const [query, variables] of attempts) denied(await request(query, 'analyst-a', variables));

  // An unassigned client in the same organization is not readable either.
  denied(await request('{ clientExpenses(clientId:"client-a2") { id } }', 'analyst-a'));
  denied(await request('{ clientProductSettings(clientId:"client-a2") { id } }', 'analyst-a'));
  denied(await request('{ clientBusinessDefaults(clientId:"client-a2") { clientId } }', 'analyst-a'));
});

test('cross-organization and cross-client access is rejected without leaking rows', async () => {
  const foreign = await prisma.clientExpense.create({ data: {
    id: 'foreign-expense', clientId: 'client-b', name: 'Foreign retainer', type: 'FIXED_MONTHLY',
    amount: '900.00', startDate: '2026-01-01',
  } });

  for (const query of [
    '{ clientExpenses(clientId:"client-a") { id } }',
    '{ clientProductSettings(clientId:"client-a") { id } }',
    '{ clientBusinessDefaults(clientId:"client-a") { clientId } }',
  ]) denied(await request(query, 'owner-b'));
  denied(await request(addExpenseMutation, 'owner-b', expenseVariables()));
  denied(await request(upsertSettingMutation, 'owner-b', settingVariables({ clientId: 'client-a', productKey: 'gid://shopify/ProductVariant/7' })));
  denied(await request(setDefaultsMutation, 'owner-b', { clientId: 'client-a', input: { currency: 'USD' } }));

  // Expense ids are checked against the managed-client scope in the same query.
  for (const [query, variables] of [
    ['mutation($id: ID!, $endDate: String!) { endClientExpense(id: $id, endDate: $endDate) { id } }',
      { id: foreign.id, endDate: '2026-02-01' }],
    ['mutation($id: ID!, $input: ClientExpenseInput!) { replaceClientExpense(id: $id, input: $input) { id } }',
      { id: foreign.id, input: { name: 'Hijacked', type: 'FIXED_MONTHLY', amount: '1.00', startDate: '2026-02-01' } }],
  ] as [string, Record<string, unknown>][]) {
    denied(await request(query, 'owner-a', variables));
  }
  const untouched = await prisma.clientExpense.findUniqueOrThrow({ where: { id: foreign.id } });
  assert.equal(untouched.name, 'Foreign retainer');
  assert.equal(untouched.endDate, null);

  // Similarly, one organization's manager cannot touch another's expense by id.
  const own = await prisma.clientExpense.create({ data: {
    id: 'own-expense', clientId: 'client-a', name: 'Our retainer', type: 'FIXED_MONTHLY',
    amount: '10.00', startDate: '2026-01-01',
  } });
  denied(await request(
    'mutation($id: ID!, $endDate: String!) { endClientExpense(id: $id, endDate: $endDate) { id } }',
    'owner-b', { id: own.id, endDate: '2026-02-01' },
  ));
  denied(await request('{ clientExpenses(clientId:"client-b") { id } }', 'analyst-a'));
  denied(await request('{ clientExpenses(clientId:"client-a") { id } }', 'outsider'));
  denied(await request('{ clientExpenses(clientId:"client-a") { id } }', null), 'UNAUTHENTICATED');

  allowed(await request(addExpenseMutation, 'owner-b', expenseVariables({ clientId: 'client-b' })));
});

test('replaceClientExpense closes the old row and preserves its original terms', async () => {
  const created = await request(addExpenseMutation, 'owner-a', expenseVariables({
    clientId: 'client-a3', name: 'Old terms', type: 'FIXED_MONTHLY', amount: '50.00',
    startDate: '2026-01-01', endDate: null,
  }));
  allowed(created);
  const oldId = (created.data!.addClientExpense as { id: string }).id;
  const before = await prisma.clientExpense.findUniqueOrThrow({ where: { id: oldId } });

  const replaced = await request(`mutation($id: ID!, $input: ClientExpenseInput!) {
    replaceClientExpense(id: $id, input: $input) { ${expenseFields} }
  }`, 'owner-a', {
    id: oldId,
    input: { name: 'New terms', type: 'PER_ORDER_PERCENT', amount: '12.5', startDate: '2026-03-01', endDate: '2026-06-30' },
  });
  allowed(replaced);
  const newRow = replaced.data!.replaceClientExpense as Record<string, unknown>;
  assert.equal(newRow.name, 'New terms');
  assert.equal(newRow.type, 'PER_ORDER_PERCENT');
  assert.equal(newRow.amount, '12.5');
  assert.equal(newRow.startDate, '2026-03-01');
  assert.equal(newRow.endDate, '2026-06-30');
  assert.equal(newRow.clientId, 'client-a3');

  const oldRow = await prisma.clientExpense.findUniqueOrThrow({ where: { id: oldId } });
  assert.equal(oldRow.name, before.name);
  assert.equal(oldRow.type, before.type);
  assert.equal(oldRow.amount, before.amount);
  assert.equal(oldRow.startDate, before.startDate);
  assert.equal(oldRow.clientId, before.clientId);
  assert.equal(oldRow.endDate, '2026-02-28');
  assert.equal(await prisma.clientExpense.count({ where: { clientId: 'client-a3' } }), 2);

  // Replacing must move forward; an earlier or equal start would corrupt the closed range.
  denied(await request(`mutation($id: ID!, $input: ClientExpenseInput!) {
    replaceClientExpense(id: $id, input: $input) { id }
  }`, 'owner-a', {
    id: oldId,
    input: { name: 'Backdated', type: 'FIXED_MONTHLY', amount: '1.00', startDate: '2026-01-01' },
  }), 'BAD_USER_INPUT');

  // Ending a row validates that the inclusive end is not before its start.
  denied(await request('mutation($id: ID!, $endDate: String!) { endClientExpense(id: $id, endDate: $endDate) { id } }',
    'owner-a', { id: oldId, endDate: '2025-12-31' }), 'BAD_USER_INPUT');
  const ended = await request('mutation($id: ID!, $endDate: String!) { endClientExpense(id: $id, endDate: $endDate) { id endDate } }',
    'owner-a', { id: newRow.id, endDate: '2026-05-15' });
  allowed(ended);
  assert.equal((ended.data!.endClientExpense as { endDate: string }).endDate, '2026-05-15');
});

test('concurrent identical expense replacements return one successor and different terms are rejected', async () => {
  const original = await prisma.clientExpense.create({ data: {
    clientId: 'client-a3', name: 'Retry original', type: 'PER_ORDER_FLAT', amount: '2', startDate: '2026-01-01',
  } });
  const mutation = `mutation($id: ID!, $input: ClientExpenseInput!) {
    replaceClientExpense(id: $id, input: $input) { id }
  }`;
  const input = { name: 'Retry successor', type: 'PER_ORDER_FLAT', amount: '3', startDate: '2026-03-01' };
  const replace = (terms = input) => request(mutation, 'owner-a', { id: original.id, input: terms });
  const [first, second] = await Promise.all([replace(), replace()]);
  allowed(first);
  allowed(second);
  assert.deepEqual(second.data, first.data);
  assert.deepEqual((await replace()).data, first.data);
  const conflict = await replace({ ...input, amount: '4' });
  denied(conflict, 'BAD_USER_INPUT');
  assert.match(conflict.errors![0].message, /already been replaced/);
  assert.equal(await prisma.clientExpense.count({ where: { clientId: original.clientId, name: input.name } }), 1);
  assert.equal((await prisma.clientExpense.findUniqueOrThrow({ where: { id: original.id } })).endDate, '2026-02-28');
});

test('replacing an ended expense preserves the gap before its successor', async () => {
  const clientId = 'expense-gap';
  await prisma.client.create({ data: { id: clientId, organizationId: 'org-a', name: 'Expense gap', reportingTimezone: 'UTC' } });
  const original = await prisma.clientExpense.create({ data: {
    clientId, name: 'Shipping', type: 'PER_ORDER_FLAT', amount: '12',
    startDate: '2026-11-01', endDate: '2026-11-20',
  } });
  const replacement = await request(`mutation($id: ID!, $input: ClientExpenseInput!) {
    replaceClientExpense(id: $id, input: $input) { id startDate }
  }`, 'owner-a', {
    id: original.id,
    input: { name: 'Shipping', type: 'PER_ORDER_FLAT', amount: '15', startDate: '2026-12-01' },
  });
  allowed(replacement);
  assert.equal((await prisma.clientExpense.findUniqueOrThrow({ where: { id: original.id } })).endDate, '2026-11-20');
  const gap = await request('query($clientId: ID!) { clientExpenses(clientId:$clientId, asOf:"2026-11-25") { id } }', 'owner-a', { clientId });
  allowed(gap);
  assert.deepEqual(gap.data?.clientExpenses, []);
});

test('clientExpenses asOf returns only rows active on that inclusive day', async () => {
  await prisma.clientExpense.createMany({ data: [
    { id: 'asof-1', clientId: 'client-a2', name: 'January', type: 'FIXED_MONTHLY', amount: '1.00', startDate: '2026-01-01', endDate: '2026-01-31' },
    { id: 'asof-2', clientId: 'client-a2', name: 'Open', type: 'PER_ORDER_FLAT', amount: '2.00', startDate: '2026-02-01', endDate: null },
    { id: 'asof-3', clientId: 'client-a2', name: 'March', type: 'PER_ORDER_PERCENT', amount: '3.00', startDate: '2026-03-01', endDate: '2026-03-31' },
  ] });
  const query = 'query($asOf: String) { clientExpenses(clientId:"client-a2", asOf:$asOf) { id } }';
  const ids = async (asOf?: string) => {
    const result = await request(query, 'owner-a', asOf === undefined ? {} : { asOf });
    allowed(result);
    return (result.data!.clientExpenses as { id: string }[]).map(row => row.id);
  };
  assert.deepEqual(await ids(), ['asof-1', 'asof-2', 'asof-3']);
  assert.deepEqual(await ids('2025-12-31'), []);
  assert.deepEqual(await ids('2026-01-01'), ['asof-1']);
  assert.deepEqual(await ids('2026-01-31'), ['asof-1']);
  assert.deepEqual(await ids('2026-02-01'), ['asof-2']);
  assert.deepEqual(await ids('2026-03-15'), ['asof-2', 'asof-3']);
  assert.deepEqual(await ids('2026-03-31'), ['asof-2', 'asof-3']);
  assert.deepEqual(await ids('2026-04-01'), ['asof-2']);
  denied(await request(query, 'owner-a', { asOf: '2026-02-30' }), 'BAD_USER_INPUT');
});

test('expenses record who created them, and deleting that user keeps the expense', async () => {
  await prisma.user.create({ data: { id: 'admin-a2', email: 'admin-a2@example.test', passwordHash: 'x' } });
  await prisma.organizationMembership.create({ data: { userId: 'admin-a2', organizationId: 'org-a', role: 'ADMIN' } });
  const created = await request(addExpenseMutation, 'admin-a2', expenseVariables({ clientId: 'client-a2', name: 'Creator check' }));
  allowed(created);
  const oldId = (created.data!.addClientExpense as { id: string }).id;
  assert.equal((await prisma.clientExpense.findUniqueOrThrow({ where: { id: oldId } })).createdBy, 'admin-a2');

  const replaced = await request(`mutation($id: ID!, $input: ClientExpenseInput!) {
    replaceClientExpense(id: $id, input: $input) { id }
  }`, 'owner-a', { id: oldId, input: { name: 'Creator check', type: 'FIXED_MONTHLY', amount: '120.00', startDate: '2026-02-01' } });
  allowed(replaced);
  const newId = (replaced.data!.replaceClientExpense as { id: string }).id;
  assert.equal((await prisma.clientExpense.findUniqueOrThrow({ where: { id: newId } })).createdBy, 'owner-a');
  assert.equal((await prisma.clientExpense.findUniqueOrThrow({ where: { id: oldId } })).createdBy, 'admin-a2');

  await prisma.user.delete({ where: { id: 'admin-a2' } });
  const kept = await prisma.clientExpense.findUniqueOrThrow({ where: { id: oldId } });
  assert.equal(kept.createdBy, null);
  assert.equal(kept.amount, '100.00');
  assert.equal(kept.endDate, '2026-01-31');
});

const healthQuery = `query($clientId: ID!, $from: String!, $to: String!) {
  clientBusinessHealth(clientId: $clientId, from: $from, to: $to) { marginStatus breakEvenRoas notReachable }
}`;
const healthRuleMutation = `mutation($clientId: ID!, $type: BusinessHealthAlertType!, $enabled: Boolean!) {
  setBusinessHealthAlertRule(clientId: $clientId, type: $type, enabled: $enabled) { type enabled }
}`;

test('Business Health reads use client scope and validate calendar dates', async () => {
  const args = { clientId: 'client-a', from: '2026-11-01', to: '2026-11-03' };
  denied(await request(healthQuery, 'owner-b', args));
  denied(await request(healthQuery, 'analyst-a', { ...args, clientId: 'client-a2' }));
  denied(await request(healthQuery, null, args), 'UNAUTHENTICATED');
  denied(await request(healthQuery, 'owner-a', { ...args, from: '2026-02-30' }), 'BAD_USER_INPUT');
  denied(await request(healthQuery, 'owner-a', { ...args, from: '2026-11-04' }), 'BAD_USER_INPUT');
  const result = await request(healthQuery, 'analyst-a', args);
  allowed(result);
  assert.deepEqual(result.data?.clientBusinessHealth, {
    marginStatus: 'NO_SHOPIFY', breakEvenRoas: null, notReachable: false,
  });

  const signals = await request(`query { clientsBusinessHealthSignals(organizationId: "org-a", days: 30) { clientId } }`, 'analyst-a');
  allowed(signals);
  assert.deepEqual(signals.data?.clientsBusinessHealthSignals, [{ clientId: 'client-a' }]);
});

test('only client managers can change Business Health rule settings', async () => {
  const args = { clientId: 'client-a2', type: 'BREAK_EVEN_ROAS', enabled: false };
  denied(await request(healthRuleMutation, 'owner-b', args));
  denied(await request(healthRuleMutation, 'analyst-a', { ...args, clientId: 'client-a' }));
  const result = await request(healthRuleMutation, 'owner-a', args);
  allowed(result);
  assert.deepEqual(result.data?.setBusinessHealthAlertRule, { type: 'BREAK_EVEN_ROAS', enabled: false });
  const rules = await request(`query { clientBusinessHealthAlertRules(clientId: "client-a2") { type enabled } }`, 'owner-a');
  allowed(rules);
  assert.deepEqual(rules.data?.clientBusinessHealthAlertRules, [
    { type: 'STOCK_RUNWAY', enabled: true }, { type: 'BREAK_EVEN_ROAS', enabled: false },
  ]);
});

test('live reads and scheduled alerts share reporting days, thresholds and recovery', async (t) => {
  const { encryptSecret } = await import('../src/services/secret-box.js');
  const { fetchClientBusinessHealth, readClientBusinessHealth, closedBusinessHealthRange } = await import('../src/services/client-business-health.js');
  const { addDays } = await import('../src/services/shopify-daily.js');
  const { checkBusinessHealthAlerts } = await import('../src/services/business-health-alerts.js');
  const { ATTRIBUTION_KEY } = await import('../src/services/meta-metric-mapping.js');
  const now = new Date('2026-11-18T07:30:00.000Z'); // 00:30 in Denver.
  const client = await prisma.client.create({ data: {
    id: 'live-health', organizationId: 'org-a', name: 'Live health', reportingTimezone: 'America/Denver',
  } });
  await prisma.integration.createMany({ data: [
    { id: 'health-shop', clientId: client.id, platform: 'shopify', sourceAccountId: 'health-store.myshopify.com', sourceTimezone: 'UTC' },
    { id: 'health-meta', clientId: client.id, platform: 'meta_ads', sourceAccountId: 'act_123', sourceTimezone: 'UTC', currency: 'USD' },
  ] });
  await prisma.shopifyCredential.create({ data: { integrationId: 'health-shop', encryptedAccessToken: encryptSecret('test-token') } });
  const variantId = 'gid://shopify/ProductVariant/42';
  const productId = 'gid://shopify/Product/12';
  await prisma.shopifyOrderSync.create({ data: {
    integrationId: 'health-shop', readAllOrdersGranted: false, backfillComplete: true, historyComplete: false,
    lastSyncCursor: now, oldestOrderAt: new Date('2026-11-17T06:00:00Z'),
  } });
  for (const [id, at, quantity, subtotal] of [
    ['prior-local-day', '2026-11-17T06:00:00Z', 40, '250'],
    ['open-day', '2026-11-18T07:05:00Z', 300, '1700'],
  ] as const) {
    await prisma.shopifyOrder.create({ data: {
      id, shopifyId: id, integrationId: 'health-shop', currency: 'USD', test: false,
      createdAt: new Date(at), processedAt: new Date(at), shopifyUpdatedAt: new Date(at),
      lines: { create: {
        id: id + '-line', shopifyId: id + '-line', variantId, productId, quantity, discountedSubtotal: subtotal,
        isGiftCard: false, unitCost: '3', costSource: 'shopify_at_sync',
      } },
    } });
  }
  await prisma.shopifyRefund.create({ data: {
    shopifyId: 'prior-local-day-refund', orderId: 'prior-local-day', processedAt: new Date('2026-11-18T06:00:00Z'),
    standaloneAmount: '0', shippingAmount: '0', taxAmount: '0',
    lines: { create: { sourceKey: 'line', orderLineId: 'prior-local-day-line', quantity: 10, subtotal: '50' } },
  } });
  await prisma.productSetting.create({ data: { clientId: client.id, productKey: variantId, fallbackUnitCost: '4', leadTimeDays: 9 } });
  await prisma.clientExpense.create({ data: {
    clientId: client.id, name: 'Order handling', type: 'PER_ORDER_FLAT', amount: '10',
    startDate: '2026-11-16', endDate: '2026-11-16',
  } });
  const metric = { integrationId: 'health-meta', granularity: 'day', scale: 2, unit: 'money', currency: 'USD', isMock: false };
  const range = closedBusinessHealthRange(client, now, 30);
  await prisma.metric.createMany({ data: [
    ...Array.from({ length: 29 }, (_, i) => {
      const day = addDays(range.from, i);
      const data = { ...metric, sourceKey: 'day:' + day, periodStart: new Date(day), valueScaled: 0n };
      return [
        { ...data, attributionKey: 'none', metricKey: 'ad_spend' },
        { ...data, attributionKey: ATTRIBUTION_KEY, metricKey: 'conversion_value' },
      ];
    }).flat(),
    { ...metric, id: 'health-spend', sourceKey: 'day:2026-11-17', periodStart: new Date('2026-11-17'), attributionKey: 'none', metricKey: 'ad_spend', valueScaled: 2500n },
    { ...metric, id: 'health-revenue', sourceKey: 'day:2026-11-17', periodStart: new Date('2026-11-17'), attributionKey: ATTRIBUTION_KEY, metricKey: 'conversion_value', valueScaled: 2500n },
    { ...metric, id: 'health-open-day', sourceKey: 'day:2026-11-18', periodStart: new Date('2026-11-18'), attributionKey: ATTRIBUTION_KEY, metricKey: 'conversion_value', valueScaled: 50000n },
  ] });

  const noNext = { hasNextPage: false, endCursor: null };
  let quantity = 4;
  let shopifyCost: string | null = '3';
  let shopifyUnavailable = false;
  const fetchBefore = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetchBefore; });
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /^https:\/\/health-store\.myshopify\.com\//);
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    assert.match(query, /BusinessHealthInventory/);
    if (shopifyUnavailable) return new Response('Unavailable', { status: 503 });
    return Response.json({ data: { productVariants: {
      pageInfo: noNext,
      nodes: [{
        id: variantId, title: 'Default Title', sku: '42', inventoryQuantity: quantity,
        product: { id: productId, title: 'Coat' }, inventoryItem: { tracked: true, unitCost: shopifyCost == null ? null : { amount: shopifyCost } },
      }],
    } } });
  };

  const health = await fetchClientBusinessHealth(client, { ...range, to: '2026-11-18' }, now);
  assert.equal(health.costCoverage, '100');
  assert.equal(health.breakEvenRoas, '2');
  assert.equal(health.actualMetaRoas, '1');
  assert.equal(health.belowBreakEven, true);
  assert.equal(health.stockRunway[0].daysLeft, 3);
  assert.equal(health.stockRunway[0].stockOutDate, '2026-11-21');
  assert.equal(health.stockRunway[0].belowLeadTime, true);
  assert.equal((await fetchClientBusinessHealth(client, { ...range, from: '2026-08-20' }, now)).marginStatus, 'HISTORY_UNAVAILABLE');
  await t.test('shows standalone Meta ROAS for a complete range outside Shopify order access', async () => {
    const date = '2026-08-20';
    const historical = { ...metric, sourceKey: 'day:' + date, periodStart: new Date(date) };
    await prisma.metric.createMany({ data: [
      { ...historical, attributionKey: 'none', metricKey: 'ad_spend', valueScaled: 1000n },
      { ...historical, attributionKey: ATTRIBUTION_KEY, metricKey: 'conversion_value', valueScaled: 2000n },
    ] });
    const health = await fetchClientBusinessHealth(client, { from: date, to: date }, now);
    assert.equal(health.marginStatus, 'HISTORY_UNAVAILABLE');
    assert.equal(health.actualMetaRoas, '2');
    assert.equal(health.breakEvenRoas, null);
    assert.equal(health.comparisonAvailable, false);
    assert.equal(health.belowBreakEven, false);
  });
  shopifyCost = null;
  const frozenCost = await fetchClientBusinessHealth(client, range, now);
  assert.equal(frozenCost.breakEvenRoas, '2');
  assert.equal(frozenCost.isEstimate, false);
  const line = { id: 'prior-local-day-line' };
  await prisma.shopifyOrderLine.update({ where: line, data: { unitCost: null, costSource: 'none' } });
  const withFallback = await fetchClientBusinessHealth(client, range, now);
  // The refund reverses the fallback cost it sold at, matching #130's retained-unit result.
  assert.equal(withFallback.breakEvenRoas, '2.857142857142857142857142857142857142857');
  assert.equal(withFallback.isEstimate, false);
  await prisma.shopifyOrderLine.update({ where: line, data: { unitCost: '3', costSource: 'shopify_at_sync' } });
  shopifyCost = '3';

  const check = () => checkBusinessHealthAlerts(now, [client.id]);
  const open = () => prisma.notification.findMany({ where: { clientId: client.id, resolvedAt: null }, orderBy: { metricKey: 'asc' } });
  await Promise.all([check(), check()]);
  const snapshot = await readClientBusinessHealth(client, range, now);
  assert.ok(snapshot.computedAt);
  assert.equal(snapshot.breakEvenRoas, '2');
  assert.deepEqual(snapshot.profitPerOrder?.daily.slice(-2).map(({ amounts }) => [amounts.netSales, amounts.cogs]), [
    ['250.00', '120.00'], ['-50.00', '-30.00'],
  ]);
  const initial = await open();
  assert.deepEqual(initial.map(row => row.metricKey), ['break_even_roas', 'stock_runway']);
  assert.equal((await check()).opened, 0);

  shopifyUnavailable = true;
  assert.equal((await check()).resolved, 0);
  assert.equal((await open()).length, 2);
  shopifyUnavailable = false;

  quantity = 12;
  await prisma.metric.update({ where: { id: 'health-revenue' }, data: { valueScaled: 5000n } });
  assert.equal((await check()).resolved, 2);
  assert.deepEqual(await open(), []);

  quantity = 0;
  await prisma.metric.update({ where: { id: 'health-revenue' }, data: { valueScaled: 1000n } });
  assert.equal((await check()).opened, 2);
  assert.deepEqual((await open()).map(row => row.dedupeKey), initial.map(row => row.dedupeKey + '#2'));

  const notifications = 'query { notifications(filter: {clientId: "live-health", resolved: false}) { edges { node { destination { path } } } } }';
  const inside = await request(notifications, 'owner-a');
  allowed(inside);
  assert.deepEqual(inside.data?.notifications, { edges: Array(2).fill({ node: { destination: { path: '/clients/live-health?tab=business-health' } } }) });
  const outside = await request(notifications, 'owner-b');
  allowed(outside);
  assert.deepEqual(outside.data?.notifications, { edges: [] });

  await request(healthRuleMutation, 'owner-a', { clientId: client.id, type: 'STOCK_RUNWAY', enabled: false });
  assert.equal((await check()).resolved, 1);
  assert.deepEqual((await open()).map(row => row.metricKey), ['break_even_roas']);

  await t.test('serializes custom ranges for a client and caches each result for a short time', async t => {
    const providerFetch = globalThis.fetch;
    let cacheNow = Date.now();
    t.mock.method(Date, 'now', () => cacheNow);
    let active = 0;
    let peak = 0;
    let calls = 0;
    globalThis.fetch = async (...args) => {
      calls++;
      peak = Math.max(peak, ++active);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        return await providerFetch(...args);
      } finally {
        active--;
      }
    };
    try {
      const week = { from: addDays(range.to, -6), to: range.to };
      const fortnight = { from: addDays(range.to, -13), to: range.to };
      const [first, , retry] = await Promise.all([week, fortnight, week].map(selected => readClientBusinessHealth(client, selected, now)));
      assert.deepEqual(first, retry);
      assert.equal(calls, 2);
      assert.equal(peak, 1);
      await readClientBusinessHealth(client, fortnight, now);
      assert.equal(calls, 2);
      cacheNow += 3 * 60_000;
      await readClientBusinessHealth(client, fortnight, now);
      assert.equal(calls, 3);
    } finally {
      globalThis.fetch = providerFetch;
    }
  });
});

const detailedHealthQuery = `query($clientId: ID!, $from: String!, $to: String!) {
  clientBusinessHealth(clientId: $clientId, from: $from, to: $to) {
    marginStatus costCoverage isEstimate breakEvenRoas actualMetaRoas
    profitPerOrder {
      orderCount
      totals { netSales cogs shippingAndFulfilment paymentFees contributionBeforeAds adSpend contributionAfterAds }
      perOrder { netSales cogs fixedCosts netProfit }
      daily { day orderCount amounts { netSales cogs } }
      products { productId units netSales cogs contributionBeforeAds costCoverage }
      unallocated { netSales contributionBeforeAds }
    }
    cac { newCustomers guestOrdersExcluded actualNewCustomerCac maxAffordableCac cohortSize isFirstOrderFloor reason }
  }
}`;

async function addHealthStore(id: string, reportingTimezone = 'UTC') {
  await prisma.client.create({ data: { id, organizationId: 'org-a', name: id, reportingTimezone } });
  await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: id } });
  await prisma.integration.create({ data: {
    id, clientId: id, platform: 'shopify', sourceAccountId: id + '.myshopify.com', sourceTimezone: reportingTimezone, currency: 'USD',
    shopifyCredential: { create: { encryptedAccessToken: 'test-only', grantedScopes: 'read_all_orders' } },
    shopifyOrderSync: { create: {
      backfillComplete: true, readAllOrdersGranted: true, historyComplete: true,
      lastSyncCursor: new Date(), oldestOrderAt: new Date('2025-01-01T12:00:00Z'),
    } },
  } });
}

function addHealthOrder(integrationId: string, id: string, instant: string, customerId: string | null,
  lines: { product: string; subtotal: string; cost: string | null; quantity?: number; giftCard?: boolean }[],
  flags: { test?: boolean; cancelled?: boolean } = {},
) {
  const at = new Date(instant);
  return prisma.shopifyOrder.create({ data: {
    id, integrationId, shopifyId: id, customerId, currency: 'USD',
    createdAt: at, processedAt: at, shopifyUpdatedAt: at,
    test: flags.test ?? false, cancelledAt: flags.cancelled ? at : null,
    lines: { create: lines.map(({ product, subtotal, cost, quantity, giftCard }) => ({
      id: id + '-' + product, shopifyId: id + '-' + product, productId: product, variantId: product + '-variant',
      discountedSubtotal: subtotal, unitCost: cost, quantity: quantity ?? 1, isGiftCard: giftCard ?? false,
      costSource: cost === null ? 'none' : 'shopify_at_sync',
    })) },
  } });
}

test('profit and CAC respect client access and book a DST-boundary refund in its later reporting period', async t => {
  const clientId = 'denver-profit';
  await addHealthStore(clientId, 'America/Denver');
  // March 8 in Denver is only 23 hours long. These two events are one second into consecutive local days.
  await addHealthOrder(clientId, 'dst-sale', '2026-03-08T07:00:01Z', 'dst-customer', [
    { product: 'mug', subtotal: '80', quantity: 2, cost: '20' },
    { product: 'pouch', subtotal: '20', cost: null },
    { product: 'gift-card', subtotal: '150', cost: null, giftCard: true },
  ]);
  const prior = [{ product: 'mug', subtotal: '75', cost: '20' }];
  await addHealthOrder(clientId, 'dst-prior-day', '2026-03-08T06:59:59Z', null, prior);
  await addHealthOrder(clientId, 'dst-test', '2026-03-08T07:01:00Z', 'dst-customer', prior, { test: true });
  await addHealthOrder(clientId, 'dst-cancelled', '2026-03-08T07:02:00Z', 'dst-customer', prior, { cancelled: true });
  await prisma.shopifyRefund.create({ data: {
    shopifyId: 'dst-refund', orderId: 'dst-sale', processedAt: new Date('2026-03-09T06:00:01Z'),
    standaloneAmount: '10', shippingAmount: '3', taxAmount: '5',
    lines: { create: { sourceKey: 'mug', orderLineId: 'dst-sale-mug', quantity: 1, subtotal: '40' } },
  } });
  for (const [type, category, amount] of [
    ['PER_ORDER_FLAT', 'SHIPPING_AND_FULFILMENT', '5'], ['PER_ORDER_PERCENT', 'PAYMENT_FEES', '10'],
  ] as const) {
    const result = await request(`mutation($clientId: ID!, $input: ClientExpenseInput!) {
      addClientExpense(clientId: $clientId, input: $input) { category }
    }`, 'owner-a', { clientId, input: { type, category, amount, name: category, startDate: '2026-03-08' } });
    allowed(result);
    assert.deepEqual(result.data?.addClientExpense, { category });
  }
  const integrationId = clientId + '-meta';
  await prisma.integration.create({ data: {
    id: integrationId, clientId, platform: 'meta_ads', sourceAccountId: 'act_456', currency: 'USD', sourceTimezone: 'America/Denver',
  } });
  const { ATTRIBUTION_KEY } = await import('../src/services/meta-metric-mapping.js');
  for (const [day, spend] of [['2026-03-08', 1500n], ['2026-03-09', 500n]] as const) {
    const metric = { integrationId, sourceKey: 'day:' + day, periodStart: new Date(day), currency: 'USD',
      granularity: 'day', scale: 2, unit: 'money', isMock: false };
    await prisma.metric.createMany({ data: [
      { ...metric, metricKey: 'ad_spend', attributionKey: 'none', valueScaled: spend },
      { ...metric, metricKey: 'conversion_value', attributionKey: ATTRIBUTION_KEY, valueScaled: spend * 2n },
    ] });
  }

  const provider = globalThis.fetch;
  t.after(() => { globalThis.fetch = provider; });
  let inventoryCalls = 0;
  globalThis.fetch = async (_input, init) => {
    assert.match(String(init?.body), /BusinessHealthInventory/);
    inventoryCalls++;
    return Response.json({ data: { productVariants: { pageInfo: { hasNextPage: false }, nodes: [] } } });
  };
  // The tests use stored money, so stub the inventory credential independently of order history.
  const { encryptSecret } = await import('../src/services/secret-box.js');
  await prisma.shopifyCredential.update({ where: { integrationId: clientId }, data: { encryptedAccessToken: encryptSecret('test-token') } });

  const args = { clientId, from: '2026-03-08', to: '2026-03-09' };
  denied(await request(detailedHealthQuery, 'outsider', args));
  assert.equal(inventoryCalls, 0);
  const result = await request(detailedHealthQuery, 'analyst-a', args);
  allowed(result);
  const health = result.data!.clientBusinessHealth as Record<string, unknown>;
  assert.equal(health.marginStatus, 'READY');
  assert.equal(health.costCoverage, '80');
  assert.equal(health.isEstimate, true);
  assert.equal(health.breakEvenRoas, '2.5');
  assert.equal(health.actualMetaRoas, '2');
  assert.deepEqual(health.profitPerOrder, {
    orderCount: 1,
    totals: { netSales: '50.00', cogs: '20.00', shippingAndFulfilment: '5.00', paymentFees: '5.00',
      contributionBeforeAds: '20.00', adSpend: '20.00', contributionAfterAds: '0.00' },
    perOrder: { netSales: '50.00', cogs: '20.00', fixedCosts: null, netProfit: null },
    daily: [
      { day: '2026-03-08', orderCount: 1, amounts: { netSales: '100.00', cogs: '40.00' } },
      { day: '2026-03-09', orderCount: 0, amounts: { netSales: '-50.00', cogs: '-20.00' } },
    ],
    products: [
      { productId: 'mug', units: 2, netSales: '40.00', cogs: '20.00', contributionBeforeAds: '12.00', costCoverage: '100' },
      { productId: 'pouch', units: 1, netSales: '20.00', cogs: '0.00', contributionBeforeAds: '17.00', costCoverage: '0' },
    ],
    unallocated: { netSales: '-10.00', contributionBeforeAds: '-9.00' },
  });
  assert.deepEqual(health.cac, {
    newCustomers: 1, guestOrdersExcluded: 0, actualNewCustomerCac: '20.00', maxAffordableCac: '20.00',
    cohortSize: 1, isFirstOrderFloor: true, reason: null,
  });

  const refundOnly = await request(detailedHealthQuery, 'analyst-a', { ...args, from: args.to });
  allowed(refundOnly);
  const refund = refundOnly.data!.clientBusinessHealth as typeof health;
  assert.equal(refund.breakEvenRoas, null);
  assert.equal(refund.costCoverage, null);
  assert.deepEqual((refund.profitPerOrder as Record<string, unknown>).perOrder, {
    netSales: null, cogs: null, fixedCosts: null, netProfit: null,
  });
  assert.deepEqual((refund.profitPerOrder as Record<string, unknown>).totals, {
    netSales: '-50.00', cogs: '-20.00', shippingAndFulfilment: '0.00', paymentFees: '-5.00',
    contributionBeforeAds: '-25.00', adSpend: '5.00', contributionAfterAds: '-30.00',
  });
  await prisma.metric.deleteMany({ where: { integrationId, sourceKey: 'day:2026-03-08', metricKey: 'conversion_value' } });
  const saleOnly = await request(detailedHealthQuery, 'analyst-a', { ...args, to: args.from });
  allowed(saleOnly);
  const sale = saleOnly.data!.clientBusinessHealth as {
    actualMetaRoas: string | null;
    profitPerOrder: { totals: { adSpend: string } };
    cac: { actualNewCustomerCac: string; maxAffordableCac: string };
  };
  assert.equal(sale.actualMetaRoas, null);
  assert.equal(sale.profitPerOrder.totals.adSpend, '15.00');
  assert.equal(sale.cac.actualNewCustomerCac, '15.00');
  assert.equal(sale.cac.maxAffordableCac, '45.00');

  await prisma.integration.update({ where: { id: integrationId }, data: { currency: 'CAD' } });
  const mixed = await request(detailedHealthQuery, 'analyst-a', { ...args, from: '2026-03-07' });
  allowed(mixed);
  const crossCurrency = mixed.data!.clientBusinessHealth as typeof sale;
  assert.equal(crossCurrency.profitPerOrder.totals.adSpend, null);
  assert.equal(crossCurrency.cac.actualNewCustomerCac, null);
  assert.equal(crossCurrency.cac.maxAffordableCac, '20.00');
  assert.equal(await prisma.businessHealthSnapshot.count({ where: { clientId } }), 0);
});

test('GraphQL payback aliases use their own windows and default to 90 days', async () => {
  const clientId = 'payback-health';
  await addHealthStore(clientId);
  for (let i = 0; i < 30; i++) {
    await addHealthOrder(clientId, 'first-' + i, '2026-01-01T12:00:00Z', 'customer-' + i,
      [{ product: 'mug', subtotal: '60', cost: '20' }]);
    await addHealthOrder(clientId, 'repeat-' + i, '2026-02-01T12:00:00Z', 'customer-' + i,
      [{ product: 'mug', subtotal: '50', cost: '20' }]);
  }
  // A first day earlier than the bounded activity query must disqualify a later order.
  await addHealthOrder(clientId, 'long-ago', '2025-01-01T12:00:00Z', 'returning', [{ product: 'mug', subtotal: '60', cost: '20' }]);
  await addHealthOrder(clientId, 'still-returning', '2026-04-01T12:00:00Z', 'returning', [{ product: 'mug', subtotal: '60', cost: '20' }]);
  const args = { clientId, from: '2026-04-01', to: '2026-04-01' };
  const fields = 'newCustomers maxAffordableCac isFirstOrderFloor cohortSize';
  const query = `query($clientId: ID!, $from: String!, $to: String!, $payback: Int!){
    clientBusinessHealth(clientId: $clientId, from: $from, to: $to) {
      standard: cac { ${fields} }
      selected: cac(paybackDays: $payback) { ${fields} }
    }
  }`;
  const result = await request(query, 'analyst-a', { ...args, payback: 30 });
  allowed(result);
  assert.deepEqual(result.data?.clientBusinessHealth, {
    standard: { newCustomers: 0, maxAffordableCac: '70.00', cohortSize: 30, isFirstOrderFloor: false },
    selected: { newCustomers: 0, maxAffordableCac: '40.00', cohortSize: 30, isFirstOrderFloor: false },
  });
  denied(await request(query, 'analyst-a', { ...args, payback: 31 }), 'BAD_USER_INPUT');
});

test('GraphQL reports unavailable CAC separately from recent margin and requires completed backfill', async () => {
  const clientId = 'incomplete-health';
  await addHealthStore(clientId);
  await prisma.shopifyCredential.update({ where: { integrationId: clientId }, data: { grantedScopes: 'read_orders' } });
  const state = { where: { integrationId: clientId } };
  await prisma.shopifyOrderSync.update({ ...state, data: { readAllOrdersGranted: false, historyComplete: false } });
  const { addDays, storeDate } = await import('../src/services/shopify-daily.js');
  const recent = addDays(storeDate(Date.now(), 'UTC'), -2);
  await addHealthOrder(clientId, 'recent-guest', recent + 'T12:00:00Z', null, [{ product: 'mug', subtotal: '60', cost: '20' }]);
  const result = await request(detailedHealthQuery, 'analyst-a', { clientId, from: recent, to: recent });
  allowed(result);
  const health = result.data!.clientBusinessHealth as Record<string, unknown>;
  assert.equal(health.marginStatus, 'READY');
  assert.equal(health.breakEvenRoas, '1.5');
  assert.deepEqual(health.cac, {
    newCustomers: null, guestOrdersExcluded: 1, actualNewCustomerCac: null, maxAffordableCac: null,
    cohortSize: null, isFirstOrderFloor: null, reason: 'history_unavailable',
  });

  const old = addDays(recent, -90);
  const outOfScope = await request(detailedHealthQuery, 'analyst-a', { clientId, from: old, to: old });
  allowed(outOfScope);
  const unavailable = outOfScope.data!.clientBusinessHealth as Record<string, unknown>;
  assert.equal(unavailable.marginStatus, 'HISTORY_UNAVAILABLE');
  assert.equal(unavailable.profitPerOrder, null);

  await prisma.shopifyOrderSync.update({ ...state, data: { backfillComplete: false } });
  const noBackfill = await request(detailedHealthQuery, 'analyst-a', { clientId, from: addDays(recent, -1), to: recent });
  allowed(noBackfill);
  assert.equal((noBackfill.data!.clientBusinessHealth as Record<string, unknown>).marginStatus, 'HISTORY_UNAVAILABLE');
});
