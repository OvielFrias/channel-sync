import { prisma } from './prisma.js';
import type { Context } from './context.js';
import { actor, badInput, boundedText, clientScope, forbidden, managedClient, managedClientScope } from './access.js';
import { safeIntegration } from './client-resolvers.js';
import { decimalText, shopifyQueries } from './shopify-resolvers.js';
import { emailPlatform, emailPlatforms, fetchEmailAccount, saveEmailAccount } from './services/email-platforms.js';
import { EMAIL_FORMATS, EMAIL_INTENTS } from './services/email-style.js';
import { addDays, closedDayRange, storeDate } from './services/shopify-daily.js';
import { startFirstSync } from './sync-scheduler.js';
import { shopifyGraphql } from './services/shopify-orders.js';
import { emailInsights, type InsightMetric } from './services/email-insights.js';

const EMAIL_METRICS = ['email_revenue', 'email_orders'];
const WINDOW_METRICS = [...EMAIL_METRICS, 'email_recipients', 'email_clicks'];
// Matches the nightly sync window when nothing has been stored yet.
const DEFAULT_WINDOW_DAYS = 365;

interface ActivityStats { id: string; revenue: bigint; orders: bigint; recipients: bigint | null; clicks: bigint | null }
const STORED_ACTIVITY = { id: true, kind: true, sourceId: true, name: true, sentAt: true, audiences: true, linkHandles: true,
  suggestedFormat: true, suggestedIntent: true, format: true, intent: true, productIds: true, reviewedAt: true } as const;
type StoredActivity = { id: string; kind: string; sourceId: string; name: string | null; sentAt: Date | null; audiences: string | null;
  linkHandles: string | null; suggestedFormat: string | null; suggestedIntent: string | null; format: string | null; intent: string | null;
  productIds: string | null; reviewedAt: Date | null };
const jsonList = (text: string | null): string[] => (text ? JSON.parse(text) as string[] : []);

/**
 * Stored email numbers for one integration: totals over the stored campaign/automation window
 * (or the default window before the first sync) and one row per campaign and automation.
 */
async function storedEmailPerformance(integration: {
  id: string; platform: string; sourceTimezone: string; currency: string | null;
  emailCredential: { accountName: string } | null;
  emailActivities: StoredActivity[];
}) {
  const timeZone = integration.sourceTimezone;
  const currencies = ['', integration.currency ?? ''];
  const windowRows = await prisma.metric.findMany({ where: { integrationId: integration.id, granularity: 'window',
    isMock: false, metricKey: { in: WINDOW_METRICS }, currency: { in: currencies } } });
  let from: string, to: string;
  if (windowRows.length) {
    from = storeDate(windowRows[0].periodStart.getTime(), timeZone);
    to = addDays(storeDate(windowRows[0].periodEnd!.getTime(), timeZone), -1);
  } else {
    ({ since: from, until: to } = closedDayRange(Date.now(), timeZone, DEFAULT_WINDOW_DAYS));
  }
  const dayRows = await prisma.metric.findMany({ where: { integrationId: integration.id, granularity: 'day',
    attributionKey: 'total', isMock: false, metricKey: { in: EMAIL_METRICS }, currency: { in: currencies },
    sourceKey: { gte: 'day:' + from, lte: 'day:' + to } } });

  const sum = (metricKey: string) => {
    const rows = dayRows.filter(row => row.metricKey === metricKey);
    return rows.length ? decimalText(rows.reduce((total, row) => total + row.valueScaled, 0n), rows[0].scale) : null;
  };
  const stored = new Map(integration.emailActivities.map(a => [a.kind + ':' + a.sourceId, a]));
  const activities = new Map<string, ActivityStats & { kind: string }>();
  for (const row of windowRows) {
    const [kind, ...rest] = row.attributionKey.split(':');
    const id = rest.join(':');
    const stats = activities.get(row.attributionKey) ?? { kind, id, revenue: 0n, orders: 0n, recipients: null, clicks: null };
    // All window email metrics are stored at the same scale.
    if (row.metricKey === 'email_revenue') stats.revenue = row.valueScaled;
    else if (row.metricKey === 'email_orders') stats.orders = row.valueScaled;
    else if (row.metricKey === 'email_recipients') stats.recipients = row.valueScaled;
    else stats.clicks = row.valueScaled;
    activities.set(row.attributionKey, stats);
  }
  const scale = windowRows[0]?.scale ?? 0;
  const list = (kind: string) => [...activities.values()].filter(a => a.kind === kind)
    .sort((a, b) => (b.revenue > a.revenue ? 1 : b.revenue < a.revenue ? -1 : b.orders > a.orders ? 1 : b.orders < a.orders ? -1 : 0))
    .map(a => {
      const row = stored.get(a.kind + ':' + a.id);
      return {
        id: a.id, name: row?.name ?? null, revenue: decimalText(a.revenue, scale), orders: decimalText(a.orders, scale),
        recipients: a.recipients == null ? null : decimalText(a.recipients, scale),
        clicks: a.clicks == null ? null : decimalText(a.clicks, scale),
        activityId: row?.id ?? null, sentAt: row?.sentAt?.toISOString() ?? null,
        audiences: jsonList(row?.audiences ?? null), linkHandles: jsonList(row?.linkHandles ?? null),
        suggestedFormat: row?.suggestedFormat ?? null, suggestedIntent: row?.suggestedIntent ?? null,
        format: row?.format ?? null, intent: row?.intent ?? null, productIds: jsonList(row?.productIds ?? null),
        reviewed: row?.reviewedAt != null,
      };
    });
  const imported = [...windowRows, ...dayRows].map(row => row.importedAt.getTime());
  return {
    integrationId: integration.id, platform: integration.platform,
    accountName: integration.emailCredential?.accountName ?? null, currency: integration.currency,
    from, to, revenue: sum('email_revenue'), orders: sum('email_orders'),
    campaigns: list('campaign'), automations: list('automation'),
    lastSyncedAt: imported.length ? new Date(Math.max(...imported)).toISOString() : null,
  };
}

export const emailQueries = {
  // Built from clientEmailPerformance, so access and numbers match the Email tab.
  clientEmailInsights: async (_: unknown, args: { clientId: string; metric?: InsightMetric | null }, ctx: Context) => {
    const accounts = await emailQueries.clientEmailPerformance(_, args, ctx);
    const titles = new Map<string, string>();
    if (accounts.some(a => [...a.campaigns, ...a.automations].some(row => row.productIds.length))) {
      try {
        for (const product of await shopifyQueries.clientShopifyProducts(_, args, ctx)) titles.set(product.id, product.title);
      } catch (error) {
        // Product IDs stand in for titles, as the Email tab does when a store cannot be read.
        console.error('Email insights: could not read Shopify products:', error instanceof Error ? error.message : 'unknown error');
      }
    }
    return accounts.map(account => ({
      integrationId: account.integrationId, platform: account.platform, accountName: account.accountName,
      currency: account.currency, from: account.from, to: account.to,
      ...emailInsights(account, titles, args.metric ?? 'REVENUE_PER_RECIPIENT'),
    }));
  },
  // Readable by anyone who can read the client, like its other stored metrics.
  clientEmailPerformance: async (_: unknown, args: { clientId: string }, ctx: Context) => {
    const user = await actor(ctx);
    const client = await prisma.client.findFirst({ where: { id: args.clientId, ...clientScope(user) }, select: { id: true } });
    if (!client) return forbidden();
    const integrations = await prisma.integration.findMany({
      where: { clientId: client.id, enabled: true, platform: { in: [...emailPlatforms] } },
      select: { id: true, platform: true, sourceTimezone: true, currency: true,
        emailCredential: { select: { accountName: true } },
        emailActivities: { select: STORED_ACTIVITY } },
      orderBy: { createdAt: 'asc' },
    });
    return Promise.all(integrations.map(storedEmailPerformance));
  },
  // Read on its own so the list query stays small. Same access rule as clientEmailPerformance.
  emailActivityContent: async (_: unknown, args: { activityId: string }, ctx: Context) => {
    const user = await actor(ctx);
    const activity = await prisma.emailActivity.findFirst({
      where: { id: args.activityId, integration: { client: clientScope(user) } }, select: { contentHtml: true },
    });
    if (!activity) return forbidden();
    return activity.contentHtml;
  },
};

export const emailMutations = {
  // Write-only: the key is checked with the provider, stored encrypted, and never read back.
  connectEmailPlatform: async (_: unknown, args: { clientId: string; platform: string; apiKey: string }, ctx: Context) => {
    const platform = emailPlatform(args.platform);
    const apiKey = boundedText(args.apiKey, 'apiKey');
    if (platform === 'klaviyo' && !apiKey.startsWith('pk_')) {
      return badInput('Use a Klaviyo private API key. It starts with pk_.');
    }
    // Check access before calling the provider, so a caller without it triggers no outbound request.
    await managedClient(ctx, args.clientId);
    const account = await fetchEmailAccount(platform, apiKey);
    const integration = await prisma.$transaction(async db => {
      await managedClient(ctx, args.clientId, db);
      const integrationId = await saveEmailAccount(db, { clientId: args.clientId, platform, apiKey, account });
      return db.integration.findUniqueOrThrow({ where: { id: integrationId }, select: safeIntegration });
    });
    void startFirstSync([integration.id]);
    return integration;
  },
  // Saving marks the email reviewed, so its suggestions stop showing.
  tagEmailActivity: async (_: unknown, args: { activityId: string; input: { format?: string | null; intent?: string | null; productIds: string[] } }, ctx: Context) => {
    const user = await actor(ctx);
    const activity = await prisma.emailActivity.findFirst({
      where: { id: args.activityId, integration: { client: managedClientScope(user) } },
      select: { id: true, productIds: true, integration: { select: { clientId: true } } },
    });
    if (!activity) return forbidden();
    const { format, intent, productIds } = args.input;
    if (format != null && !(EMAIL_FORMATS as readonly string[]).includes(format)) return badInput('Unknown email format');
    if (intent != null && !(EMAIL_INTENTS as readonly string[]).includes(intent)) return badInput('Unknown email intent');
    if (productIds.length > 50 || productIds.some(id => !/^gid:\/\/shopify\/Product\/\d+$/.test(id))) {
      return badInput('productIds must be at most 50 Shopify product IDs');
    }
    const clientId = activity.integration.clientId;
    const ids = [...new Set(productIds)];
    const existing = new Set(jsonList(activity.productIds));
    const pending = new Set(ids.filter(id => !existing.has(id)));
    const confirmed: { id: string; sourceAccountId: string }[] = [];
    if (pending.size) {
      let unavailable = false;
      const stores = await prisma.integration.findMany({
        where: { clientId, platform: 'shopify', enabled: true, shopifyCredential: { isNot: null } },
        select: { id: true, sourceAccountId: true }, orderBy: { id: 'asc' },
      });
      for (const store of stores) {
        let nodes;
        try {
          ({ nodes } = await shopifyGraphql<{ nodes: ({ id: string } | null)[] }>(store.id,
          'query TagProducts($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id } } }', { ids: [...pending] },
            { clientId, sourceAccountId: store.sourceAccountId, enabled: true, platform: 'shopify' }));
        } catch {
          unavailable = true;
          continue;
        }
        const before = pending.size;
        for (const node of nodes) if (node?.id) pending.delete(node.id);
        if (before !== pending.size) confirmed.push(store);
        if (!pending.size) break;
      }
      if (pending.size && unavailable) throw new Error('Could not verify products with Shopify. Retry the edit.');
      if (pending.size) return badInput('Select products from this client’s connected stores');
    }
    return prisma.$transaction(async db => {
      await managedClient(ctx, clientId, db);
      const validStores = confirmed.length && await db.integration.count({
        where: { OR: confirmed, clientId, enabled: true, platform: 'shopify' },
      });
      if (validStores !== confirmed.length) return badInput('Connected stores changed. Retry the edit.');
      const saved = await db.emailActivity.updateMany({
        where: { id: activity.id, integration: { clientId }, productIds: activity.productIds },
        data: { format: format ?? null, intent: intent ?? null, productIds: JSON.stringify(ids), reviewedAt: new Date() },
      });
      if (!saved.count) return badInput('Email tags changed. Retry the edit.');
      return true;
    });
  },
};
