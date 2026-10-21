import type { Context } from './context.js';
import {
  actor,
  badInput,
  boundedText,
  clientScope,
  forbidden,
  managedClient,
  managedClientScope,
} from './access.js';
import { prisma } from './prisma.js';

const expenseTypes = ['FIXED_MONTHLY', 'PER_ORDER_FLAT', 'PER_ORDER_PERCENT'] as const;
type ExpenseTypeValue = typeof expenseTypes[number];

const decimalRe = /^\d+(\.\d{1,4})?$/;

function expenseType(value: string): ExpenseTypeValue {
  if (!expenseTypes.includes(value as ExpenseTypeValue)) return badInput('Unsupported expense type');
  return value as ExpenseTypeValue;
}

function dateText(value: string, field: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return badInput(field + ' must be a YYYY-MM-DD date');
  const parsed = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    return badInput(field + ' must be a valid YYYY-MM-DD date');
  }
  return value;
}

function expenseAmount(value: string, type: ExpenseTypeValue): string {
  if (!decimalRe.test(value)) return badInput('amount must be a decimal with at most 4 decimal places');
  const amount = Number(value);
  if (!(amount > 0)) return badInput('amount must be greater than 0');
  if (type === 'PER_ORDER_PERCENT' && amount > 100) {
    return badInput('Percent amount must be at most 100');
  }
  return value;
}

function nonNegativeDecimal(value: string, field: string): string {
  if (!decimalRe.test(value)) {
    return badInput(field + ' must be a non-negative decimal with at most 4 decimal places');
  }
  return value;
}

function integerRange(value: number, field: string, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    return badInput(field + ' must be an integer ' + min + '..' + max);
  }
  return value;
}

function optionalInteger(value: number | null | undefined, field: string, min: number, max: number) {
  return value == null ? value : integerRange(value, field, min, max);
}

function optionalDecimal(value: string | null | undefined, field: string) {
  return value == null ? value : nonNegativeDecimal(value, field);
}

function optionalText(value: string | null | undefined, field: string, max = 200) {
  if (value == null) return value;
  return value.trim() === '' ? null : boundedText(value, field, max);
}

function expenseDates(startDate: string, endDate?: string | null) {
  const start = dateText(startDate, 'startDate');
  const end = endDate == null ? null : dateText(endDate, 'endDate');
  if (end && end < start) return badInput('endDate must be on or after startDate');
  return { startDate: start, endDate: end };
}

function dayBefore(value: string): string {
  return new Date(Date.parse(value + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
}

function serializeExpense(row: { createdAt: Date; updatedAt: Date; [key: string]: unknown }) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

function serializeProductSetting(row: { createdAt: Date; updatedAt: Date; [key: string]: unknown }) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

function serializeDefaults(row: { createdAt: Date; updatedAt: Date; [key: string]: unknown }) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

async function readableClient(ctx: Context, clientId: string) {
  const user = await actor(ctx);
  const client = await prisma.client.findFirst({
    where: { id: clientId, ...clientScope(user) },
    select: { id: true },
  });
  if (!client) return forbidden();
  return client;
}

export const businessHealthQueries = {
  clientExpenses: async (_: unknown, args: { clientId: string; asOf?: string | null }, ctx: Context) => {
    await readableClient(ctx, args.clientId);
    const asOf = args.asOf == null ? null : dateText(args.asOf, 'asOf');
    const rows = await prisma.clientExpense.findMany({
      where: {
        clientId: args.clientId,
        ...(asOf
          ? { startDate: { lte: asOf }, OR: [{ endDate: null }, { endDate: { gte: asOf } }] }
          : {}),
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    return rows.map(serializeExpense);
  },
  clientProductSettings: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    await readableClient(ctx, args.clientId);
    const rows = await prisma.productSetting.findMany({
      where: { clientId: args.clientId },
      orderBy: [{ productKey: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return rows.map(serializeProductSetting);
  },
  clientBusinessDefaults: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    await readableClient(ctx, args.clientId);
    const row = await prisma.clientBusinessDefault.findUnique({ where: { clientId: args.clientId } });
    return row ? serializeDefaults(row) : null;
  },
};

type ExpenseInput = {
  clientId?: string | null;
  name?: string | null;
  type?: string | null;
  amount?: string | null;
  startDate?: string | null;
  endDate?: string | null;
};

type ExpenseArgs = ExpenseInput & { input?: ExpenseInput | null };

type ProductSettingInput = {
  clientId?: string | null;
  productKey?: string | null;
  leadTimeDays?: number | null;
  fallbackUnitCost?: string | null;
};

type ProductSettingArgs = ProductSettingInput & { input?: ProductSettingInput | null };

type BusinessDefaultsInput = {
  clientId?: string | null;
  defaultLeadTimeDays?: number | null;
  paybackWindowDays?: number | null;
  currency?: string | null;
};

type BusinessDefaultsArgs = BusinessDefaultsInput & { input?: BusinessDefaultsInput | null };

function required(value: string | null | undefined, field: string): string {
  if (value == null) return badInput(field + ' is required');
  return value;
}

// Accept both flat arguments and a single input object for client compatibility.
function normalizeExpenseFields(args: ExpenseArgs) {
  const input = args.input ?? {};
  return {
    name: required(args.name ?? input.name, 'name'),
    type: required(args.type ?? input.type, 'type'),
    amount: required(args.amount ?? input.amount, 'amount'),
    startDate: required(args.startDate ?? input.startDate, 'startDate'),
    endDate: args.endDate ?? input.endDate ?? null,
  };
}

function normalizeProductSetting(args: ProductSettingArgs) {
  const input = args.input ?? {};
  return {
    productKey: required(args.productKey ?? input.productKey, 'productKey'),
    leadTimeDays: args.leadTimeDays !== undefined ? args.leadTimeDays : input.leadTimeDays,
    fallbackUnitCost: args.fallbackUnitCost !== undefined ? args.fallbackUnitCost : input.fallbackUnitCost,
  };
}

function normalizeDefaults(args: BusinessDefaultsArgs) {
  const input = args.input ?? {};
  return {
    defaultLeadTimeDays: args.defaultLeadTimeDays !== undefined
      ? args.defaultLeadTimeDays : input.defaultLeadTimeDays,
    paybackWindowDays: args.paybackWindowDays !== undefined
      ? args.paybackWindowDays : input.paybackWindowDays,
    currency: args.currency !== undefined ? args.currency : input.currency,
  };
}

export const businessHealthMutations = {
  addClientExpense: async (_: unknown, args: ExpenseArgs, ctx: Context) => {
    const clientId = required(args.clientId ?? args.input?.clientId, 'clientId');
    return prisma.$transaction(async db => {
      await managedClient(ctx, clientId, db);
      const input = normalizeExpenseFields(args);
      const type = expenseType(input.type);
      const dates = expenseDates(input.startDate, input.endDate);
      return serializeExpense(await db.clientExpense.create({
        data: {
          clientId,
          name: boundedText(input.name, 'name'),
          type,
          amount: expenseAmount(input.amount, type),
          ...dates,
        },
      }));
    });
  },
  endClientExpense: async (_: unknown, args: { id: string; endDate: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const expense = await db.clientExpense.findFirst({
        where: { id: args.id, client: managedClientScope(user) },
      });
      if (!expense) return forbidden();
      const endDate = dateText(args.endDate, 'endDate');
      if (endDate < expense.startDate) return badInput('endDate must be on or after startDate');
      return serializeExpense(await db.clientExpense.update({
        where: { id: expense.id },
        data: { endDate },
      }));
    }),
  replaceClientExpense: async (
    _: unknown,
    args: { id: string; input: ExpenseInput },
    ctx: Context,
  ) => prisma.$transaction(async db => {
    const user = await actor(ctx, db);
    const previous = await db.clientExpense.findFirst({
      where: { id: args.id, client: managedClientScope(user) },
    });
    if (!previous) return forbidden();
    const input = normalizeExpenseFields({ input: args.input });
    const type = expenseType(input.type);
    const dates = expenseDates(input.startDate, input.endDate);
    if (dates.startDate <= previous.startDate) {
      return badInput('New startDate must be after the existing expense startDate');
    }
    // Close the old row in place so all of its original terms stay intact.
    await db.clientExpense.update({
      where: { id: previous.id },
      data: { endDate: dayBefore(dates.startDate) },
    });
    return serializeExpense(await db.clientExpense.create({
      data: {
        clientId: previous.clientId,
        name: boundedText(input.name, 'name'),
        type,
        amount: expenseAmount(input.amount, type),
        ...dates,
      },
    }));
  }),
  upsertProductSetting: async (_: unknown, args: ProductSettingArgs, ctx: Context) => {
    const clientId = required(args.clientId ?? args.input?.clientId, 'clientId');
    return prisma.$transaction(async db => {
      await managedClient(ctx, clientId, db);
      const input = normalizeProductSetting(args);
      const productKey = boundedText(input.productKey, 'productKey', 255);
      const leadTimeDays = optionalInteger(input.leadTimeDays, 'leadTimeDays', 0, 365);
      const fallbackUnitCost = optionalDecimal(input.fallbackUnitCost, 'fallbackUnitCost');
      return serializeProductSetting(await db.productSetting.upsert({
        where: { clientId_productKey: { clientId, productKey } },
        create: {
          clientId,
          productKey,
          leadTimeDays: leadTimeDays ?? null,
          fallbackUnitCost: fallbackUnitCost ?? null,
        },
        update: { leadTimeDays, fallbackUnitCost },
      }));
    });
  },
  setClientBusinessDefaults: async (_: unknown, args: BusinessDefaultsArgs, ctx: Context) => {
    const clientId = required(args.clientId ?? args.input?.clientId, 'clientId');
    return prisma.$transaction(async db => {
      await managedClient(ctx, clientId, db);
      const input = normalizeDefaults(args);
      const data = {
        defaultLeadTimeDays: optionalInteger(input.defaultLeadTimeDays, 'defaultLeadTimeDays', 0, 365),
        paybackWindowDays: optionalInteger(input.paybackWindowDays, 'paybackWindowDays', 1, 730),
        currency: optionalText(input.currency, 'currency', 10),
      };
      return serializeDefaults(await db.clientBusinessDefault.upsert({
        where: { clientId },
        create: {
          clientId,
          defaultLeadTimeDays: data.defaultLeadTimeDays ?? null,
          paybackWindowDays: data.paybackWindowDays ?? null,
          currency: data.currency ?? null,
        },
        update: data,
      }));
    });
  },
};
