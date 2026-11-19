import type { Context } from './context.js';
import { actor, badInput, clientScope, forbidden, managedClient, managedClientScope } from './access.js';
import { prisma } from './prisma.js';
import { checkStockAlerts, STOCK_METRIC_TYPE } from './services/stock-alerts.js';
import { serializeNotification } from './notification-resolvers.js';
import { stripInvisible } from './services/email-text.js';

type StockRuleRow = {
  id: string; clientId: string; productKey: string; thresholdUnits: number | null; enabled: boolean;
  createdAt: Date; updatedAt: Date;
};

function serializeRule(row: StockRuleRow) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

// A rule's key is the Shopify product or variant id, or "" for the client-wide default.
function productKey(value: string | null | undefined): string {
  const key = (value ?? '').trim();
  if (key.length > 255) return badInput('productKey must be at most 255 characters');
  return key;
}

function thresholdUnits(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000) {
    return badInput('thresholdUnits must be a whole number 0..1000000');
  }
  return value;
}

export const stockAlertQueries = {
  // Reading follows the caller's client scope, the same rule as metrics and notes.
  stockAlertRules: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({
      where: { id: args.clientId, ...clientScope(user) }, select: { id: true },
    });
    if (!client) return forbidden();
    const rows = await prisma.stockAlertRule.findMany({
      where: { clientId: args.clientId, type: 'STOCK_UNITS' },
      // The client-wide default sorts first, then products and variants by key.
      orderBy: [{ productKey: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return rows.map(serializeRule);
  },
  // The open stock alerts a dashboard card can flag. Scoped like every other notification read.
  stockAlerts: async (_: unknown, args: { clientId?: string | null }, ctx: Context) => {
    const user = await actor(ctx);
    const rows = await prisma.notification.findMany({
      where: {
        metricType: STOCK_METRIC_TYPE,
        resolvedAt: null,
        client: clientScope(user),
        ...(args.clientId != null ? { clientId: args.clientId } : {}),
      },
      include: { client: { select: { name: true } }, receipts: { where: { userId: user.id } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    return rows.map(row => serializeNotification({
      ...row,
      title: ctx.mcp ? stripInvisible(row.title) : row.title,
      message: ctx.mcp ? stripInvisible(row.message) : row.message,
      receipts: row.receipts.map(receipt => ({ readAt: receipt.readAt, dismissedAt: receipt.dismissedAt })),
    }));
  },
};

export const stockAlertMutations = {
  // Only a manager of the client's organization may set thresholds (decision #51: rules are
  // agency-admin configuration, not per-user preference).
  upsertStockAlertRule: async (_: unknown, args: {
    clientId: string; input: { productKey?: string | null; thresholdUnits: number; enabled?: boolean | null };
  }, ctx: Context) => prisma.$transaction(async db => {
    await managedClient(ctx, args.clientId, db);
    const key = productKey(args.input.productKey);
    const units = thresholdUnits(args.input.thresholdUnits);
    const enabled = args.input.enabled ?? true;
    const row = await db.stockAlertRule.upsert({
      where: { clientId_type_productKey: { clientId: args.clientId, type: 'STOCK_UNITS', productKey: key } },
      create: { clientId: args.clientId, productKey: key, thresholdUnits: units, enabled },
      update: { thresholdUnits: units, enabled },
    });
    return serializeRule(row);
  }),

  deleteStockAlertRule: async (_: unknown, args: { id: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const rule = await db.stockAlertRule.findFirst({
        where: { id: args.id, type: 'STOCK_UNITS', client: managedClientScope(user) }, select: { id: true },
      });
      if (!rule) return forbidden();
      await db.stockAlertRule.delete({ where: { id: rule.id } });
      return true;
    }),

  // Runs the check over the clients this caller can manage, so a manager of one organization
  // never reads another agency's stores. The scheduled run covers everyone.
  runStockAlertCheck: async (_: unknown, __: unknown, ctx: Context) => {
    const user = await actor(ctx);
    const clients = await prisma.client.findMany({
      where: managedClientScope(user), select: { id: true }, take: 500,
    });
    if (!clients.length) return forbidden();
    return checkStockAlerts(new Date(), { clientIds: clients.map(client => client.id) });
  },
};
