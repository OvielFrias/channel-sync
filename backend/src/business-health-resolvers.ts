import type { ExpenseCategory } from '../generated/client.js';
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
import { businessHealthRuleTypes } from './services/business-health-alerts.js';
import { invalidateBusinessHealthReads, readBusinessHealthCac, readClientBusinessHealth } from './services/client-business-health.js';
import { paybackWindows } from './services/business-health-profit.js';
import { validateOverviewDates } from './services/client-overview.js';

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

function serialize<T extends { createdAt: Date; updatedAt: Date }>(row: T) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

async function readableClient(ctx: Context, clientId: string) {
  const user = await actor(ctx);
  const client = await prisma.client.findFirst({
    where: { id: clientId, ...clientScope(user) },
    select: { id: true, reportingTimezone: true },
  });
  if (!client) return forbidden();
  return client;
}

export const businessHealthQueries = {
  clientBusinessHealth: async (_: unknown, args: { clientId: string; from: string; to: string }, ctx: Context) => {
    const client = await readableClient(ctx, args.clientId);
    validateOverviewDates(args.from, args.to);
    return { ...await readClientBusinessHealth(client, args), reportingTimezone: client.reportingTimezone };
  },
  clientBusinessHealthAlertRules: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    await readableClient(ctx, args.clientId);
    const rules = await prisma.stockAlertRule.findMany({
      where: { clientId: args.clientId, productKey: '', type: { in: [...businessHealthRuleTypes] } },
      select: { type: true, enabled: true },
    });
    return businessHealthRuleTypes.map(type => ({ type, enabled: rules.find(rule => rule.type === type)?.enabled ?? true }));
  },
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
    return rows.map(serialize);
  },
  clientProductSettings: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    await readableClient(ctx, args.clientId);
    const rows = await prisma.productSetting.findMany({
      where: { clientId: args.clientId },
      orderBy: [{ productKey: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return rows.map(serialize);
  },
  clientBusinessDefaults: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    await readableClient(ctx, args.clientId);
    const row = await prisma.clientBusinessDefault.findUnique({ where: { clientId: args.clientId } });
    return row ? serialize(row) : null;
  },
};

type HealthParent = Awaited<ReturnType<typeof businessHealthQueries.clientBusinessHealth>>;
export const businessHealthFields = {
  cac: (health: HealthParent, { paybackDays }: { paybackDays: number }) => {
    if (!paybackWindows.some(days => days === paybackDays)) return badInput('paybackDays must be 30, 60, 90, 180, or 365');
    return readBusinessHealthCac({ id: health.clientId, reportingTimezone: health.reportingTimezone }, health, paybackDays);
  },
};

type ExpenseInput = { name: string; type: string; amount: string; startDate: string; endDate?: string | null; category?: ExpenseCategory | null };
type ProductSettingInput = { productKey: string; leadTimeDays?: number | null; fallbackUnitCost?: string | null };
type BusinessDefaultsInput = {
  defaultLeadTimeDays?: number | null;
  paybackWindowDays?: number | null;
  currency?: string | null;
};

function expenseData(input: ExpenseInput, category = input.category ?? 'OTHER') {
  const type = expenseType(input.type);
  return {
    name: boundedText(input.name, 'name'),
    type,
    category,
    amount: expenseAmount(input.amount, type),
    ...expenseDates(input.startDate, input.endDate),
  };
}

export const businessHealthMutations = {
  setBusinessHealthAlertRule: (_: unknown, args: {
    clientId: string; type: typeof businessHealthRuleTypes[number]; enabled: boolean;
  }, ctx: Context) => prisma.$transaction(async db => {
    await managedClient(ctx, args.clientId, db);
    const { clientId, type, enabled } = args;
    const key = { clientId, type, productKey: '' };
    return db.stockAlertRule.upsert({
      where: { clientId_type_productKey: key },
      create: { ...key, enabled },
      update: { enabled },
      select: { type: true, enabled: true },
    });
  }),
  addClientExpense: (_: unknown, args: { clientId: string; input: ExpenseInput }, ctx: Context) =>
    prisma.$transaction(async db => {
      // managedClient has confirmed ctx.userId belongs to an existing user.
      await managedClient(ctx, args.clientId, db);
      const expense = await db.clientExpense.create({
        data: { clientId: args.clientId, ...expenseData(args.input), createdBy: ctx.userId },
      });
      invalidateBusinessHealthReads(expense.clientId);
      return serialize(expense);
    }),
  endClientExpense: (_: unknown, args: { id: string; endDate: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const expense = await db.clientExpense.findFirst({
        where: { id: args.id, client: managedClientScope(user) },
      });
      if (!expense) return forbidden();
      const endDate = dateText(args.endDate, 'endDate');
      if (endDate < expense.startDate) return badInput('endDate must be on or after startDate');
      if (expense.endDate === endDate) return serialize(expense);
      const replacement = await db.clientExpenseReplacement.findUnique({
        where: { originalId: expense.id }, select: { successor: { select: { startDate: true } } },
      });
      if (replacement && endDate >= replacement.successor.startDate) {
        return badInput('End date must be before the replacement expense starts');
      }
      const updated = await db.clientExpense.update({ where: { id: expense.id }, data: { endDate } });
      invalidateBusinessHealthReads(expense.clientId);
      return serialize(updated);
    }),
  // Expenses are never edited in place: the old row is closed and a new one starts after it.
  replaceClientExpense: (_: unknown, args: { id: string; input: ExpenseInput }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const previous = await db.clientExpense.findFirst({
        where: { id: args.id, client: managedClientScope(user) },
      });
      if (!previous) return forbidden();
      const data = expenseData(args.input, args.input.category ?? previous.category);
      const terms = [data.name, data.type, data.amount, data.startDate, data.endDate];
      if (data.category !== 'OTHER') terms.push(data.category);
      const replacement = await db.clientExpenseReplacement.findUnique({
        where: { originalId: previous.id }, include: { successor: true },
      });
      if (replacement) {
        if (JSON.stringify(replacement.terms) !== JSON.stringify(terms)) return badInput('This expense has already been replaced');
        return serialize(replacement.successor);
      }
      if (data.startDate <= previous.startDate) {
        return badInput('New startDate must be after the existing expense startDate');
      }
      const cutoff = dayBefore(data.startDate);
      const endDate = previous.endDate && previous.endDate < cutoff ? previous.endDate : cutoff;
      await db.clientExpense.update({ where: { id: previous.id }, data: { endDate } });
      const successor = await db.clientExpense.create({ data: { clientId: previous.clientId, ...data, createdBy: user.id } });
      await db.clientExpenseReplacement.create({
        data: { originalId: previous.id, successorId: successor.id, terms },
      });
      invalidateBusinessHealthReads(previous.clientId);
      return serialize(successor);
    }),
  upsertProductSetting: (_: unknown, args: { clientId: string; input: ProductSettingInput }, ctx: Context) =>
    prisma.$transaction(async db => {
      await managedClient(ctx, args.clientId, db);
      const productKey = boundedText(args.input.productKey, 'productKey', 255);
      const leadTimeDays = optionalInteger(args.input.leadTimeDays, 'leadTimeDays', 0, 365);
      const fallbackUnitCost = optionalDecimal(args.input.fallbackUnitCost, 'fallbackUnitCost');
      const setting = await db.productSetting.upsert({
        where: { clientId_productKey: { clientId: args.clientId, productKey } },
        create: { clientId: args.clientId, productKey, leadTimeDays: leadTimeDays ?? null, fallbackUnitCost: fallbackUnitCost ?? null },
        update: {
          ...(leadTimeDays !== undefined && { leadTimeDays }),
          ...(fallbackUnitCost !== undefined && { fallbackUnitCost }),
        },
      });
      invalidateBusinessHealthReads(args.clientId);
      return serialize(setting);
    }),
  setClientBusinessDefaults: (_: unknown, args: { clientId: string; input: BusinessDefaultsInput }, ctx: Context) =>
    prisma.$transaction(async db => {
      await managedClient(ctx, args.clientId, db);
      const data = {
        defaultLeadTimeDays: optionalInteger(args.input.defaultLeadTimeDays, 'defaultLeadTimeDays', 0, 365),
        paybackWindowDays: optionalInteger(args.input.paybackWindowDays, 'paybackWindowDays', 1, 730),
        currency: optionalText(args.input.currency, 'currency', 10),
      };
      const defaults = await db.clientBusinessDefault.upsert({
        where: { clientId: args.clientId },
        create: {
          clientId: args.clientId,
          defaultLeadTimeDays: data.defaultLeadTimeDays ?? null,
          paybackWindowDays: data.paybackWindowDays ?? null,
          currency: data.currency ?? null,
        },
        update: data,
      });
      invalidateBusinessHealthReads(args.clientId);
      return serialize(defaults);
    }),
};
