import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'business-health.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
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
