import { prisma } from './prisma.js';
import type { Prisma } from '../generated/client.js';
import type { Context } from './context.js';
import { BUSINESS_HEALTH_METRIC_TYPE } from './services/business-health-alerts.js';
import { actor, badInput, clientScope, forbidden } from './access.js';

type NotificationFilterInput = {
  severity?: ('INFO' | 'WARNING' | 'CRITICAL')[] | null;
  clientId?: string | null;
  read?: boolean | null;
  includeDismissed?: boolean | null;
  resolved?: boolean | null;
};

type NotificationRow = {
  id: string;
  clientId: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  message: string;
  metricType: string;
  metricKey: string;
  subjectKey: string | null;
  currentValue: bigint | null;
  previousValue: bigint | null;
  thresholdValue: bigint | null;
  valueScale: number;
  currency: string | null;
  thresholdOperator: string | null;
  sourceAt: Date;
  createdAt: Date;
  resolvedAt: Date | null;
  client: { name: string };
  receipts: { readAt: Date | null; dismissedAt: Date | null }[];
};

// One receipt per user per notification; absence means unread and not dismissed.
function notificationInclude(userId: string) {
  return {
    client: { select: { name: true } },
    receipts: { where: { userId }, select: { readAt: true, dismissedAt: true } },
  } satisfies Prisma.NotificationInclude;
}

export function serializeNotification(row: NotificationRow) {
  const receipt = row.receipts[0];
  return {
    id: row.id,
    clientId: row.clientId,
    clientName: row.client.name,
    severity: row.severity,
    title: row.title,
    message: row.message,
    metricType: row.metricType,
    metricKey: row.metricKey,
    subjectKey: row.subjectKey,
    // Scaled BigInt values are decimal strings on the wire.
    currentValue: row.currentValue?.toString() ?? null,
    previousValue: row.previousValue?.toString() ?? null,
    thresholdValue: row.thresholdValue?.toString() ?? null,
    valueScale: row.valueScale,
    currency: row.currency,
    thresholdOperator: row.thresholdOperator,
    sourceAt: row.sourceAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    read: receipt?.readAt != null,
    readAt: receipt?.readAt?.toISOString() ?? null,
    dismissed: receipt?.dismissedAt != null,
    destination: { clientId: row.clientId, path: '/clients/' + row.clientId + (row.metricType === BUSINESS_HEALTH_METRIC_TYPE ? '?tab=business-health' : '') },
  };
}

function encodeCursor(row: { createdAt: Date; id: string }) {
  return Buffer.from(row.createdAt.toISOString() + '|' + row.id, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return badInput('Invalid cursor');
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const separator = decoded.indexOf('|');
  if (separator < 1) return badInput('Invalid cursor');
  const iso = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  const createdAt = new Date(iso);
  if (!id || !Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== iso) {
    return badInput('Invalid cursor');
  }
  return { createdAt, id };
}

function pageFirst(first: number | null | undefined) {
  const value = first ?? 25;
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return badInput('first must be 1..100');
  }
  return value;
}

function unreadWhere(userId: string): Prisma.NotificationWhereInput {
  return { NOT: { receipts: { some: { userId, readAt: { not: null } } } } };
}

function notificationWhere(
  user: Awaited<ReturnType<typeof actor>>,
  filter?: NotificationFilterInput | null,
  after?: string,
): Prisma.NotificationWhereInput {
  // Every operation is bounded by the caller's organization/client authority.
  const conditions: Prisma.NotificationWhereInput[] = [{ client: clientScope(user) }];
  if (!filter?.includeDismissed) {
    conditions.push({ NOT: { receipts: { some: { userId: user.id, dismissedAt: { not: null } } } } });
  }
  if (filter?.clientId != null) conditions.push({ clientId: filter.clientId });
  if (filter?.severity?.length) conditions.push({ severity: { in: filter.severity } });
  if (filter?.resolved === true) conditions.push({ resolvedAt: { not: null } });
  else if (filter?.resolved === false) conditions.push({ resolvedAt: null });
  if (filter?.read === true) {
    conditions.push({ receipts: { some: { userId: user.id, readAt: { not: null } } } });
  } else if (filter?.read === false) {
    conditions.push(unreadWhere(user.id));
  }
  if (after != null) {
    const cursor = decodeCursor(after);
    // Composite descending keyset: createdAt desc, then id desc.
    conditions.push({ OR: [
      { createdAt: { lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { lt: cursor.id } },
    ] });
  }
  return { AND: conditions };
}

export const notificationQueries = {
  notifications: async (_: unknown, args: {
    first?: number | null; after?: string | null; filter?: NotificationFilterInput | null;
  }, ctx: Context) => {
    const user = await actor(ctx);
    const first = pageFirst(args.first);
    const rows = await prisma.notification.findMany({
      where: notificationWhere(user, args.filter, args.after ?? undefined),
      include: notificationInclude(user.id),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: first + 1,
    });
    const hasNextPage = rows.length > first;
    const pageRows = hasNextPage ? rows.slice(0, first) : rows;
    const edges = pageRows.map(row => ({ cursor: encodeCursor(row), node: serializeNotification(row) }));
    return {
      edges,
      pageInfo: {
        hasNextPage,
        endCursor: edges.length ? edges[edges.length - 1]!.cursor : null,
      },
    };
  },
  notificationUnreadCount: async (_: unknown, args: { filter?: NotificationFilterInput | null }, ctx: Context) => {
    const user = await actor(ctx);
    // The filter's own read value still applies; the count is always unread-only.
    return prisma.notification.count({
      where: { AND: [notificationWhere(user, args.filter), unreadWhere(user.id)] },
    });
  },
};

export const notificationMutations = {
  markNotificationRead: async (_: unknown, args: { id: string; read: boolean }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const existing = await db.notification.findFirst({
        where: { id: args.id, client: clientScope(user) },
        include: notificationInclude(user.id),
      });
      if (!existing) return forbidden();
      const receipt = existing.receipts[0];
      const readAt = args.read ? receipt?.readAt ?? new Date() : null;
      await db.notificationReceipt.upsert({
        where: { notificationId_userId: { notificationId: args.id, userId: user.id } },
        create: { notificationId: args.id, userId: user.id, readAt },
        update: { readAt },
      });
      const row = await db.notification.findUniqueOrThrow({
        where: { id: args.id }, include: notificationInclude(user.id),
      });
      return serializeNotification(row);
    }),

  markAllNotificationsRead: async (_: unknown, args: { filter?: NotificationFilterInput | null }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const rows = await db.notification.findMany({
        where: notificationWhere(user, args.filter),
        include: notificationInclude(user.id),
      });
      const now = new Date();
      const newlyRead = rows.filter(row => row.receipts[0]?.readAt == null);
      for (const row of newlyRead) {
        await db.notificationReceipt.upsert({
          where: { notificationId_userId: { notificationId: row.id, userId: user.id } },
          create: { notificationId: row.id, userId: user.id, readAt: now },
          update: { readAt: now },
        });
      }
      return newlyRead.length;
    }),

  dismissNotification: async (_: unknown, args: { id: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const existing = await db.notification.findFirst({
        where: { id: args.id, client: clientScope(user) },
        include: notificationInclude(user.id),
      });
      if (!existing) return forbidden();
      const dismissedAt = existing.receipts[0]?.dismissedAt ?? new Date();
      await db.notificationReceipt.upsert({
        where: { notificationId_userId: { notificationId: args.id, userId: user.id } },
        create: { notificationId: args.id, userId: user.id, dismissedAt },
        update: { dismissedAt },
      });
      const row = await db.notification.findUniqueOrThrow({
        where: { id: args.id }, include: notificationInclude(user.id),
      });
      return serializeNotification(row);
    }),
};
