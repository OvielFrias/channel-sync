import { prisma } from './prisma.js';
import { Prisma } from '../generated/client.js';
import type { Context } from './context.js';
import { actor, admin, badInput, boundedText, clientScope, forbidden, managedClient, managedClientScope, managedOrganization, organizationClientScope, platform, timezone } from './access.js';
import { hasShopifyAllOrders, installUrl as shopifyInstallUrl, requestsShopifyAllOrders } from './services/shopify-oauth.js';
import { fetchBusinessHealthSignals, fetchClientOverview, validateOverviewDates } from './services/client-overview.js';
import { fetchClientsOverview } from './services/client-overview-summary.js';
import { deleteIntegrations, revokeShopifyTokens } from './services/integration-removal.js';
import { invalidateInventoryScans } from './services/shopify-inventory-scans.js';
import { invalidateBusinessHealthReads } from './services/client-business-health.js';
import { withClientDataRevisions } from './services/client-data-revision.js';

// Explicit projection: even admins never receive credential references.
export const safeIntegration = {
  id: true, clientId: true, platform: true, sourceAccountId: true,
  sourceTimezone: true, enabled: true,
  // Token presence only: the value never reaches a GraphQL field.
  shopifyCredential: { select: { encryptedAccessToken: true } },
  // Email keys stay unselected; only the account name is shown.
  emailCredential: { select: { accountName: true } },
  // Meta reads use the client's organization connection.
  client: { select: { organization: { select: { metaConnection: { select: { organizationId: true } } } } } },
} as const;

type IntegrationRow = {
  platform: string; sourceAccountId: string; enabled: boolean;
  shopifyCredential: { encryptedAccessToken: string | null } | null;
  emailCredential: { accountName: string } | null;
  client: { organization: { metaConnection: { organizationId: string } | null } };
};

const adminCache = new WeakMap<Context, Promise<boolean>>();
function viewerIsAdmin(ctx: Context) {
  let pending = adminCache.get(ctx);
  if (!pending) {
    pending = actor(ctx).then(user => user.role === 'ADMIN');
    adminCache.set(ctx, pending);
  }
  return pending;
}

export const integrationResolvers = {
  shopifyOrderSync: async (parent: { id: string; platform: string }, _: unknown, ctx: Context) => {
    if (parent.platform !== 'shopify') return null;
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: parent.id, platform: 'shopify', client: clientScope(user) },
      select: {
        shopifyOrderSync: true,
        shopifyCredential: { select: { grantedScopes: true, encryptedAccessToken: true } },
      },
    });
    if (!integration) return forbidden();
    const { shopifyCredential: credential, shopifyOrderSync: state } = integration;
    const connected = !!credential?.encryptedAccessToken;
    const readAllOrdersGranted = connected && hasShopifyAllOrders(credential.grantedScopes);
    const backfillComplete = state?.readAllOrdersGranted === readAllOrdersGranted && state.backfillComplete;
    return {
      readAllOrdersGranted,
      // Re-approving only helps once the app actually requests the scope.
      needsReapproval: connected && !readAllOrdersGranted && requestsShopifyAllOrders(),
      backfillComplete,
      historyComplete: backfillComplete && !!state?.historyComplete,
      oldestOrderAt: state?.oldestOrderAt?.toISOString() ?? null,
    };
  },
  connectionStatus: async (parent: IntegrationRow, _: unknown, ctx: Context) => {
    if (!parent.enabled) return 'disabled';
    if (parent.platform === 'shopify') {
      if (!parent.shopifyCredential) return 'not_registered';
      return parent.shopifyCredential.encryptedAccessToken ? 'connected' : 'awaiting_install';
    }
    if (parent.platform === 'meta_ads') return parent.client.organization.metaConnection ? 'connected' : 'not_registered';
    if (parent.platform === 'klaviyo' || parent.platform === 'omnisend') return parent.emailCredential ? 'connected' : 'not_registered';
    return 'connected';
  },
  accountName: (parent: IntegrationRow) => parent.emailCredential?.accountName ?? null,
  installUrl: async (parent: IntegrationRow, _: unknown, ctx: Context) => {
    if (!parent.enabled || parent.platform !== 'shopify' || !parent.shopifyCredential) return null;
    if (!(await viewerIsAdmin(ctx))) return null;
    // Installs need a publicly reachable app URL; without one there is no link to offer.
    try { return shopifyInstallUrl(parent.sourceAccountId); } catch { return null; }
  },
};

function pageSize(limit: number = 100) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) return badInput('limit must be 1..500');
  return limit;
}

function instant(value: string): Date {
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    return badInput('Use an ISO timestamp with timezone');
  }
  return new Date(value);
}

const noteTypes = ['PROMO', 'SITE_TEST', 'OTHER'] as const;
type NoteType = typeof noteTypes[number];

function noteType(value: string): NoteType {
  if (!noteTypes.includes(value as NoteType)) return badInput('Unsupported client note type');
  return value as NoteType;
}

function optionalBoundedText(value: string | null | undefined, field: string, max = 200): string | null {
  return value == null || value.trim() === '' ? null : boundedText(value, field, max);
}

function noteDates(startDate: string, endDate?: string | null) {
  const start = instant(startDate);
  const end = endDate == null ? null : instant(endDate);
  if (end && end < start) return badInput('endDate must be on or after startDate');
  return { start, end };
}

function serializeNote(note: {
  startDate: Date; endDate: Date | null; createdAt: Date; updatedAt: Date;
  [key: string]: unknown;
}) {
  return {
    ...note,
    startDate: note.startDate.toISOString(),
    endDate: note.endDate?.toISOString() ?? null,
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
  };
}

export const clientQueries = {
  clientOverview: async (_: unknown, args: { clientId: string; from: string; to: string }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({
      where: { id: args.clientId, ...clientScope(user) },
      select: { id: true, reportingTimezone: true, organizationId: true },
    });
    if (!client) return forbidden();

    const { prevFrom, prevTo } = validateOverviewDates(args.from, args.to);

    return withClientDataRevisions([client.id], async () => {
      const integrations = await prisma.integration.findMany({
        where: { clientId: client.id, enabled: true },
        select: {
          id: true,
          platform: true,
          sourceAccountId: true,
          sourceTimezone: true,
          currency: true,
        },
        orderBy: { id: 'asc' },
      });

      return fetchClientOverview({
        client,
        from: args.from,
        to: args.to,
        prevFrom,
        prevTo,
        integrations,
      });
    });
  },
  clientsBusinessHealthSignals: async (_: unknown, args: { organizationId?: string; days?: number }, ctx: Context) => {
    const user = await actor(ctx);
    if (args.days != null && (args.days < 1 || args.days > 366)) return badInput('days must be 1..366');
    const clients = await prisma.client.findMany({
      where: await organizationClientScope(user, args.organizationId),
      select: { id: true, reportingTimezone: true },
      orderBy: { id: 'asc' },
      take: 500,
    });
    return withClientDataRevisions(clients.map(client => client.id), () => fetchBusinessHealthSignals(clients));
  },
  clientsOverview: async (_: unknown, args: {
    organizationId?: string; from: string; to: string; limit?: number; after?: string;
  }, ctx: Context) => {
    const user = await actor(ctx);
    const { prevFrom, prevTo } = validateOverviewDates(args.from, args.to);

    // One page of clients, ordered and paged exactly like `clients`. The default page is the 500
    // that used to be the hard cap: a larger portfolio pages through with `after` instead of being
    // silently truncated (the dashboard hook follows every page).
    const clients = await prisma.client.findMany({
      where: { AND: [await organizationClientScope(user, args.organizationId), args.after ? { id: { gt: args.after } } : {}] },
      select: { id: true, reportingTimezone: true },
      orderBy: { id: 'asc' },
      take: pageSize(args.limit ?? 500),
    });

    return withClientDataRevisions(clients.map(client => client.id), () => fetchClientsOverview({
      clients,
      from: args.from,
      to: args.to,
      prevFrom,
      prevTo,
    }));
  },
  clients: async (_: unknown, args: { organizationId?: string; limit?: number; after?: string }, ctx: Context) => {
    const user = await actor(ctx);
    return prisma.client.findMany({
      where: { AND: [await organizationClientScope(user, args.organizationId), args.after ? { id: { gt: args.after } } : {}] },
      orderBy: { id: 'asc' }, take: pageSize(args.limit),
    });
  },
  clientNotes: async (_: unknown, args: { clientId: string; from: string; to: string }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({ where: { id: args.clientId, ...clientScope(user) }, select: { id: true } });
    if (!client) return forbidden();
    const from = instant(args.from), to = instant(args.to);
    if (from >= to) return badInput('from must precede to');
    const notes = await prisma.clientNote.findMany({
      where: {
        clientId: args.clientId,
        startDate: { lt: to },
        OR: [{ endDate: null }, { endDate: { gte: from } }],
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    return notes.map(serializeNote);
  },
  integrations: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({ where: { id: args.clientId, ...clientScope(user) } });
    if (!client) return forbidden();
    return prisma.integration.findMany({
      where: { clientId: args.clientId, client: clientScope(user) }, select: safeIntegration,
      orderBy: { id: 'asc' }, take: 500,
    });
  },
  allIntegrations: async (_: unknown, args: { organizationId?: string }, ctx: Context) => {
    const user = await actor(ctx);
    return prisma.integration.findMany({
      where: { client: await organizationClientScope(user, args.organizationId) }, select: safeIntegration,
      orderBy: [{ clientId: 'asc' }, { id: 'asc' }], take: 500,
    });
  },
  metrics: async (_: unknown, args: {
    integrationId: string; metricKey: string; granularity: string; attributionKey: string;
    currency: string; from: string; to: string; isMock?: boolean; limit?: number; after?: string;
  }, ctx: Context) => {
    const user = await actor(ctx);
    const integration = await prisma.integration.findFirst({
      where: { id: args.integrationId, client: clientScope(user) }, select: { id: true },
    });
    if (!integration) return forbidden();
    const from = instant(args.from), to = instant(args.to);
    if (from >= to) return badInput('from must precede to');
    // Select one series explicitly: do not mix currencies, attribution, grains or fixtures.
    const rows = await prisma.metric.findMany({
      where: {
        integrationId: args.integrationId, integration: { client: clientScope(user) },
        metricKey: args.metricKey, granularity: args.granularity,
        attributionKey: args.attributionKey, currency: args.currency,
        isMock: args.isMock ?? false, periodStart: { gte: from, lt: to },
        ...(args.after ? { id: { gt: args.after } } : {}),
      },
      orderBy: { id: 'asc' }, take: pageSize(args.limit),
    });
    return rows.map(row => ({
      ...row, valueScaled: row.valueScaled.toString(), periodStart: row.periodStart.toISOString(),
      periodEnd: row.periodEnd?.toISOString() ?? null, importedAt: row.importedAt.toISOString(),
    }));
  },
};

export const clientMutations = {
  createClient: async (_: unknown, args: { name: string; reportingTimezone: string; organizationId?: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const organization = await managedOrganization(ctx, args.organizationId, db);
      return db.client.create({ data: {
        organizationId: organization.id,
        name: boundedText(args.name, 'name'), reportingTimezone: timezone(args.reportingTimezone),
      } });
    }),
  updateClient: async (_: unknown, args: { id: string; name: string; reportingTimezone: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      await managedClient(ctx, args.id, db);
      return db.client.update({ where: { id: args.id }, data: {
        name: boundedText(args.name, 'name'), reportingTimezone: timezone(args.reportingTimezone),
      } });
    }),
  setClientMembership: async (_: unknown, args: { clientId: string; userId: string; assigned: boolean }, ctx: Context) =>
    prisma.$transaction(async db => {
      const client = await managedClient(ctx, args.clientId, db);
      const where = { userId: args.userId, clientId: args.clientId };
      if (args.assigned) {
        const membership = await db.organizationMembership.findUnique({
          where: { userId_organizationId: { userId: args.userId, organizationId: client.organizationId } },
        });
        if (membership?.role !== 'ANALYST') return badInput('Client assignments require an ANALYST in this organization');
        await db.clientMembership.upsert({
          where: { userId_clientId: where }, create: where, update: {},
        });
      }
      else await db.clientMembership.deleteMany({ where });
      return true;
    }),
  createIntegration: async (_: unknown, args: {
    clientId: string; platform: string; sourceAccountId: string; sourceTimezone: string;
  }, ctx: Context) => prisma.$transaction(async db => {
    // Until provider ownership can be verified, only a trusted platform operator
    // may register accounts, and only in an organization they manage.
    await admin(ctx, db);
    await managedClient(ctx, args.clientId, db);
    try {
      return await db.integration.create({ data: {
        clientId: args.clientId, platform: platform(args.platform),
        sourceAccountId: boundedText(args.sourceAccountId, 'sourceAccountId'),
        sourceTimezone: timezone(args.sourceTimezone),
      }, select: safeIntegration });
    } catch (error) {
      // Account bindings in another organization must not be exposed to callers.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return forbidden();
      throw error;
    }
  }),
  setIntegrationEnabled: async (_: unknown, args: { id: string; enabled: boolean }, ctx: Context) => {
    const updated = await prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const integration = await db.integration.findFirst({
        where: { id: args.id, client: managedClientScope(user) }, select: { id: true },
      });
      if (!integration) return forbidden();
      // Account, client, timezone and credential binding cannot be casually reassigned.
      return db.integration.update({ where: { id: args.id }, data: { enabled: args.enabled }, select: safeIntegration });
    });
    if (updated.platform === 'shopify') invalidateInventoryScans(updated.id);
    return updated;
  },
  // Shopify revokes are network calls, so they run before the transaction and never block the delete.
  // Missing and foreign IDs get the same FORBIDDEN error.
  deleteIntegration: async (_: unknown, args: { id: string }, ctx: Context) => {
    const user = await actor(ctx);
    const where = { id: args.id, client: managedClientScope(user) };
    if (!await prisma.integration.findFirst({ where, select: { id: true } })) return forbidden();
    await revokeShopifyTokens(where);
    // The scope stays in the delete filter, so access lost meanwhile deletes nothing.
    const { count, shopifyIds, clientIds } = await prisma.$transaction(db => deleteIntegrations(db, where));
    if (!count) return forbidden();
    shopifyIds.forEach(invalidateInventoryScans);
    clientIds.forEach(invalidateBusinessHealthReads);
    return true;
  },
  // confirmName is a server-side guard against deleting the wrong client by accident.
  deleteClient: async (_: unknown, args: { id: string; confirmName: string }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({ where: { id: args.id, ...managedClientScope(user) }, select: { name: true } });
    if (!client) return forbidden();
    if (args.confirmName !== client.name) return badInput('Type the client name exactly as shown to delete it');
    await revokeShopifyTokens({ clientId: args.id });
    const shopifyIds = await prisma.$transaction(async db => {
      await managedClient(ctx, args.id, db);
      const { shopifyIds } = await deleteIntegrations(db, { clientId: args.id });
      invalidateBusinessHealthReads(args.id);
      await db.clientNote.deleteMany({ where: { clientId: args.id } });
      await db.clientMembership.deleteMany({ where: { clientId: args.id } });
      await db.client.delete({ where: { id: args.id } });
      return shopifyIds;
    });
    shopifyIds.forEach(invalidateInventoryScans);
    return true;
  },
  createClientNote: async (_: unknown, args: {
    clientId: string; type: string; title: string; body: string; startDate: string;
    endDate?: string | null; url?: string | null; status?: string | null; result?: string | null;
  }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({ where: { id: args.clientId, ...clientScope(user) }, select: { id: true } });
    if (!client) return forbidden();
    const { start, end } = noteDates(args.startDate, args.endDate);
    return serializeNote(await prisma.clientNote.create({
      data: {
        clientId: args.clientId, type: noteType(args.type),
        title: boundedText(args.title, 'title'), body: boundedText(args.body, 'body', 5000),
        startDate: start, endDate: end, url: optionalBoundedText(args.url, 'url', 2048),
        status: optionalBoundedText(args.status, 'status'), result: optionalBoundedText(args.result, 'result'),
        createdBy: user.id,
      },
    }));
  },
  updateClientNote: async (_: unknown, args: {
    id: string; type: string; title: string; body: string; startDate: string;
    endDate?: string | null; url?: string | null; status?: string | null; result?: string | null;
  }, ctx: Context) => {
    const user = await actor(ctx);
    const note = await prisma.clientNote.findFirst({
      where: { id: args.id, client: clientScope(user) }, select: { id: true },
    });
    if (!note) return forbidden();
    const { start, end } = noteDates(args.startDate, args.endDate);
    return serializeNote(await prisma.clientNote.update({
      where: { id: args.id },
      data: {
        type: noteType(args.type), title: boundedText(args.title, 'title'),
        body: boundedText(args.body, 'body', 5000), startDate: start, endDate: end,
        url: optionalBoundedText(args.url, 'url', 2048), status: optionalBoundedText(args.status, 'status'),
        result: optionalBoundedText(args.result, 'result'),
      },
    }));
  },
  deleteClientNote: async (_: unknown, args: { id: string }, ctx: Context) => {
    const user = await actor(ctx);
    const note = await prisma.clientNote.findFirst({ where: { id: args.id, client: clientScope(user) }, select: { id: true } });
    if (!note) return forbidden();
    await prisma.clientNote.delete({ where: { id: args.id } });
    return true;
  },
};
