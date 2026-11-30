import { parse, type FieldNode, type OperationDefinitionNode } from 'graphql';
import type { DocumentNode } from '@apollo/client';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import * as documents from './graphql';
import {
  DEMO_BLOCKED_EVENT,
  DEMO_BLOCKED_MESSAGE,
  FIXTURES,
  handleDemoOperation,
  isDemoMode,
  storeDemoMode,
} from './demoMode';
import {
  demoBusinessHealth, demoClientNotes, demoClientOverview, demoClients, demoClientsOverview, demoInventory, demoMetaInsights, demoMetrics,
  demoShopifyOrders, demoStockAlertRules, demoStockAlerts, seededRandom,
} from './demoData';
import { demoEmailContent, demoEmailInsights, demoEmailPerformance, demoShopifyProducts } from './demoEmail';
import { addDays, demoDay, BRANDS, isoDay } from './demoBrands';
import { METRIC_OPTIONS } from './metric-options';
import { evaluateHealth } from './client-health';

const REAL = { data: { clients: [{ id: 'real-1', name: 'Real Client Inc' }] } };
let forwarded: unknown[] = [];
const forward = (operation: unknown) => {
  forwarded.push(operation);
  return of(REAL);
};

function run(source: string | DocumentNode, variables: Record<string, unknown>, on: boolean): Promise<any> {
  const query = typeof source === 'string' ? parse(source) : source;
  return firstValueFrom(handleDemoOperation({ query, variables }, forward, on));
}

/** Every query operation exported from lib/graphql.ts, by name. */
const QUERY_DOCUMENTS = Object.entries(documents).filter(([, doc]) =>
  (doc as DocumentNode).definitions.some(
    (d) => d.kind === 'OperationDefinition' && (d as OperationDefinitionNode).operation === 'query',
  ),
) as [string, DocumentNode][];

function topLevelFields(doc: DocumentNode): string[] {
  const op = doc.definitions.find((d): d is OperationDefinitionNode => d.kind === 'OperationDefinition');
  return (op?.selectionSet.selections ?? [])
    .filter((s): s is FieldNode => s.kind === 'Field')
    .map((s) => s.name.value);
}

const FROM = '2026-09-01';
const TO = '2026-09-30';

describe('presentation mode', () => {
  beforeEach(() => {
    forwarded = [];
    localStorage.clear();
  });

  it('filters, sorts and pages demo inventory before returning store totals and stock plans', async () => {
    const integrationId = 'demo-shopify-copperleaf-coffee';
    const allItems = demoInventory(integrationId).items;
    const query = documents.GET_SHOPIFY_INVENTORY;
    const vars = { integrationId, first: 1, stock: 'REORDER', tracking: 'TRACKED', sort: { key: 'quantity', dir: 'asc' } };
    const page = async (options = {}) => (await run(query, { ...vars, ...options }, true)).data.shopifyInventory;
    const first = await page();
    expect(first).toMatchObject({
      totalCount: allItems.length, truncated: false, runwayAvailable: true,
      items: [{ stockPlan: { __typename: 'ShopifyInventoryStockPlan', needsReorder: true } }],
    });
    expect(first.filteredCount).toBe(first.needsReorderCount);
    expect(first.nextCursor).toBe('offset:1');

    const second = await page({ after: first.nextCursor });
    expect(second.items[0].variantId).not.toBe(first.items[0].variantId);
    expect(second.items[0].quantity).toBeGreaterThanOrEqual(first.items[0].quantity);
    expect(second.needsReorderCount).toBe(first.needsReorderCount);
    const searched = await page({ search: allItems[0].sku?.toLowerCase() });
    expect(searched.items[0].variantId).toBe(allItems[0].variantId);
    expect(searched.filteredCount).toBe(1);
    expect(searched.totalCount).toBe(allItems.length);
    expect(searched.nextCursor).toBeNull();
    expect(searched.needsReorderCount).toBe(first.needsReorderCount);
    const untracked = await page({ stock: 'ALL', tracking: 'UNTRACKED', search: 'subscription' });
    expect(untracked.items[0]).toMatchObject({ tracked: false, quantity: null });
    expect(forwarded).toHaveLength(0);
  });

  it('stores the toggle per browser in localStorage', () => {
    expect(isDemoMode()).toBe(false);
    storeDemoMode(true);
    expect(isDemoMode()).toBe(true);
    storeDemoMode(false);
    expect(isDemoMode()).toBe(false);
  });

  it('forwards every operation untouched when off', async () => {
    expect(await run('query GetClients { clients { id name } }', {}, false)).toEqual(REAL);
    await run('mutation { deleteClient(id: "x", confirmName: "x") }', {}, false);
    expect(forwarded).toHaveLength(2);
  });

  it('has a fixture for every top-level field of every query in lib/graphql.ts', () => {
    expect(QUERY_DOCUMENTS.length).toBeGreaterThan(10);
    const missing = QUERY_DOCUMENTS.flatMap(([name, doc]) =>
      topLevelFields(doc)
        .filter((field) => !FIXTURES[field])
        .map((field) => `${name}.${field}`),
    );
    expect(missing).toEqual([]);
  });

  it('answers every query in lib/graphql.ts locally without errors', async () => {
    const variables = {
      clientId: demoClients[0].id,
      integrationId: 'demo-shopify-northwind-botanicals',
      metricKey: 'order_revenue',
      granularity: 'day',
      attributionKey: 'none',
      currency: 'USD',
      from: FROM,
      to: TO,
      first: 25,
      limit: 100,
    };
    for (const [name, doc] of QUERY_DOCUMENTS) {
      if (topLevelFields(doc).every((field) => field === 'me')) continue;
      const result = await run(doc, variables, true);
      expect(result.errors, name).toBeUndefined();
      for (const field of topLevelFields(doc)) expect(result.data[field], `${name}.${field}`).not.toBeUndefined();
    }
    expect(forwarded).toHaveLength(0);
  });

  it('tags answers with __typename, including nested objects', async () => {
    const result = await run(documents.GET_CLIENT_OVERVIEW, { clientId: demoClients[1].id, from: FROM, to: TO }, true);
    const overview = result.data.clientOverview;
    expect(overview.__typename).toBe('ClientOverview');
    expect(overview.days).toHaveLength(30);
    expect(overview.days[0].__typename).toBe('ClientOverviewDay');
    expect(overview.totals.__typename).toBe('ClientOverviewTotals');
    expect(overview.channels[0].__typename).toBe('ClientChannelSummary');
    const clients = await run(documents.GET_CLIENTS, {}, true);
    expect(clients.data.clients.map((c: { name: string }) => c.name)).toEqual(demoClients.map((c) => c.name));
    expect(clients.data.clients.every((c: { __typename: string }) => c.__typename === 'Client')).toBe(true);
  });

  it('shows the open stock alert in the notification center as one unread notification', async () => {
    const [alert] = demoStockAlerts();
    const result = await run(documents.GET_NOTIFICATIONS, { first: 25, filter: { includeDismissed: false } }, true);
    const page = result.data.notifications;
    expect(page.__typename).toBe('NotificationPage');
    expect(page.pageInfo).toEqual({ __typename: 'NotificationPageInfo', hasNextPage: false, endCursor: alert!.id });
    expect(page.edges).toHaveLength(1);
    const { node } = page.edges[0];
    expect(page.edges[0].__typename).toBe('NotificationEdge');
    expect(node).toMatchObject({ __typename: 'Notification', id: alert!.id, read: false, dismissed: false });
    expect(node.destination).toEqual({ __typename: 'NotificationDestination', clientId: alert!.clientId, path: `/clients/${alert!.clientId}` });
    expect(result.data.notificationUnreadCount).toBe(1);

    const other = await run(documents.GET_NOTIFICATIONS, { first: 25, filter: { clientId: demoClients[0].id } }, true);
    expect(other.data.notifications.edges).toEqual([]);
    expect(other.data.notificationUnreadCount).toBe(0);
    expect(forwarded).toHaveLength(0);
  });

  it.each([
    { label: 'All', read: undefined, count: 1 },
    { label: 'Unread', read: false, count: 1 },
    { label: 'Read', read: true, count: 0 },
  ])('counts the unread sample notifications shown for $label', async ({ read, count }) => {
    const { data } = await run(documents.GET_NOTIFICATIONS, { first: 25, filter: { read } }, true);
    expect(data.notifications.edges).toHaveLength(count);
    expect(data.notificationUnreadCount).toBe(count);
  });

  it('refuses an unknown query rather than forwarding it', async () => {
    const result = await run('query { somethingNew { id } }', {}, true);
    expect(forwarded).toHaveLength(0);
    expect(result.data).toBeNull();
    expect(result.errors[0].message).toMatch(/presentation mode/);
  });

  it('blocks mutations, never forwards them, and announces why', async () => {
    let announced = 0;
    const onBlocked = () => {
      announced += 1;
    };
    window.addEventListener(DEMO_BLOCKED_EVENT, onBlocked);
    for (const doc of [documents.DELETE_CLIENT, documents.DELETE_INTEGRATION, documents.UPDATE_META_APP_SETTINGS, documents.START_META_OAUTH, documents.RUN_STATS]) {
      const result = await run(doc, { id: 'x', confirmName: 'x', appId: '1', values: [1] }, true);
      expect(result.errors[0].message).toBe(DEMO_BLOCKED_MESSAGE);
      expect(result.errors[0].extensions.code).toBe('PRESENTATION_MODE');
    }
    window.removeEventListener(DEMO_BLOCKED_EVENT, onBlocked);
    expect(forwarded).toHaveLength(0);
    expect(announced).toBe(5);
  });

  it('never forwards an operation with a root fragment, even beside sign-in', async () => {
    await run('mutation { login(email: "a", password: "b") { accessToken } ...F } fragment F on Mutation { deleteClient(id: "x", confirmName: "x") }', {}, true);
    const result = await run('query { me { id } ... on Query { clients { id name } } }', {}, true);
    expect(forwarded).toHaveLength(0);
    expect(result.data).toBeNull();
  });

  it('still sends sign-in to the server and masks the user', async () => {
    const me = { data: { me: { id: 'real-user', email: 'owner@realagency.com', role: 'ADMIN' } } };
    const result: any = await firstValueFrom(
      handleDemoOperation({ query: documents.ME }, () => of(me), true),
    );
    expect(result.data.me).toEqual({ id: 'demo-presenter', email: 'presenter@example.com', role: 'ADMIN' });
    await run(documents.LOGIN, { email: 'a', password: 'b' }, true);
    expect(forwarded).toHaveLength(1);
  });

  it('answers a query mixing session and sample data locally', async () => {
    const result = await run('query { me { id } clients { id } }', {}, true);
    expect(result.data.me).toBeNull();
    expect(result.data.clients).toHaveLength(demoClients.length);
    expect(forwarded).toHaveLength(0);
  });
});

describe('sample data', () => {
  const now = Date.parse('2026-10-16T18:00:00Z');

  it('is seeded: the same inputs give the same numbers', () => {
    expect(demoClientsOverview(FROM, TO, now)).toEqual(demoClientsOverview(FROM, TO, now));
    expect(demoShopifyOrders('demo-shopify-tidewater-swim', 25, now)).toEqual(demoShopifyOrders('demo-shopify-tidewater-swim', 25, now));
    expect(demoMetaInsights(null, now)).toEqual(demoMetaInsights(null, now));
    const a = seededRandom('x');
    const b = seededRandom('x');
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it('keeps a day’s numbers whatever range it is asked in', () => {
    const id = demoClients[0].id;
    const wide = demoClientOverview(id, '2026-08-01', '2026-09-30', now)!.days.find((d) => d.date === '2026-09-15');
    const narrow = demoClientOverview(id, '2026-09-15', '2026-09-15', now)!.days[0];
    expect(narrow).toEqual(wide);
  });

  it('never returns days after today', () => {
    const days = demoClientOverview(demoClients[0].id, '2026-10-10', '2026-10-30', now)!.days;
    expect(days.at(-1)?.date).toBe('2026-10-16');
  });

  it('shows one stable, one warning and one bad client over the last 30 days', () => {
    const rules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };
    const statuses = demoClientsOverview('2026-09-17', '2026-10-16', now).map((s) => evaluateHealth(s, rules).status);
    expect(statuses).toEqual(['stable', 'warn', 'bad']);
  });

  it('has one open low-stock alert, on a brand whose sample inventory really is low', () => {
    const alerts = demoStockAlerts(undefined, now);
    expect(alerts).toHaveLength(1);
    const [alert] = alerts;

    // The alert's client is the only demo client with an open alert count.
    expect(demoClients.filter((client) => (client.openAlertCount ?? 0) > 0)).toEqual([
      expect.objectContaining({ id: alert!.clientId }),
    ]);

    // Its variant is genuinely below the override, so the presentation is internally consistent.
    const inventory = demoInventory(`demo-shopify-${alert!.clientId.replace('demo-client-', '')}`);
    const low = inventory.items.find((item) => item.variantId === alert!.subjectKey);
    expect(low?.quantity).toBe(Number(alert!.currentValue));
    expect(Number(alert!.currentValue)).toBeLessThan(Number(alert!.thresholdValue));
    expect(alert!.resolvedAt).toBeNull();
    expect(alert!.metricType).toBe('inventory');
  });

  it('scopes sample stock alerts and rules to the client asked for', () => {
    const alert = demoStockAlerts(undefined, now)[0]!;
    expect(demoStockAlerts(alert.clientId, now)).toHaveLength(1);
    expect(demoStockAlerts('demo-client-northwind-botanicals', now)).toEqual([]);

    const rules = demoStockAlertRules(alert.clientId);
    expect(rules.map((rule) => [rule.productKey === '', rule.thresholdUnits])).toEqual([
      [true, 12],
      [false, 20],
    ]);
    expect(rules.every((rule) => rule.clientId === alert.clientId)).toBe(true);
  });
});

describe('sample data on every screen', () => {
  const now = Date.parse('2026-11-19T18:00:00Z');
  const copperleaf = demoClients.find((client) => client.name.startsWith('Copperleaf'))!.id;
  const TAGGERS = ['presenter@example.com', 'analyst.one@example.com', 'analyst.two@example.com'];
  // Legitimately empty: the session check is forwarded, and an invite or a Claude sign-in request needs a real link.
  const NULL_FIELDS = new Set(['me', 'invitation', 'oauthAuthorizationRequest']);

  beforeEach(() => {
    forwarded = [];
  });

  it('answers every query root field in lib/graphql.ts with non-empty sample data', async () => {
    const today = isoDay(Date.now());
    const variables = {
      clientId: copperleaf, integrationId: 'demo-shopify-copperleaf-coffee', metricKey: 'order_revenue', granularity: 'event',
      attributionKey: 'none', currency: 'USD', from: addDays(today, -30), to: addDays(today, -1), first: 25, limit: 100,
      activityId: demoEmailPerformance(copperleaf)[0].campaigns[0].activityId, metric: 'REVENUE_PER_RECIPIENT', id: 'x', token: 'x',
    };
    const empty: string[] = [];
    for (const [name, doc] of QUERY_DOCUMENTS) {
      if (topLevelFields(doc).every((field) => field === 'me')) continue;
      const result = await run(doc, variables, true);
      expect(result.errors, name).toBeUndefined();
      for (const field of topLevelFields(doc)) {
        const value = result.data[field];
        if (NULL_FIELDS.has(field)) expect(value, `${name}.${field}`).toBeNull();
        else if (value == null || (Array.isArray(value) && value.length === 0)) empty.push(`${name}.${field}`);
      }
    }
    expect(empty).toEqual([]);
    expect(forwarded).toHaveLength(0);
  });

  it('tags the email answers with their GraphQL types', async () => {
    const { data } = await run(documents.GET_CLIENT_EMAIL_INSIGHTS, { clientId: copperleaf, metric: 'REVENUE' }, true);
    const [insights] = data.clientEmailInsights;
    expect(insights.__typename).toBe('EmailInsights');
    expect(insights.groups[0].__typename).toBe('EmailInsightGroup');
    expect(insights.groups[0].rows[0].__typename).toBe('EmailInsightRow');
    expect(insights.untriedCombinations[0].__typename).toBe('EmailUntriedCombination');
    const performance = await run(documents.GET_CLIENT_EMAIL_PERFORMANCE, { clientId: copperleaf }, true);
    expect(performance.data.clientEmailPerformance[0].automations[0].__typename).toBe('EmailActivityStats');
    const today = isoDay(Date.now());
    const overview = await run(documents.GET_CLIENT_OVERVIEW, { clientId: copperleaf, from: addDays(today, -60), to: today }, true);
    expect(overview.data.clientOverview.emailCampaigns[0].__typename).toBe('OverviewEmailSend');
  });

  it.each(demoClients.map((client) => [client.name, client.id]))('fills the Email tab for %s', (_, clientId) => {
    const [account] = demoEmailPerformance(clientId, null, null, now);
    expect([account.windowFrom, account.windowTo, account.from, account.to]).toEqual(['2025-11-19', '2026-11-18', '2025-11-19', '2026-11-18']);
    expect(account.campaigns.length).toBeGreaterThanOrEqual(45);
    expect(account.campaigns.length).toBeLessThanOrEqual(70);
    expect(account.automations.length).toBeGreaterThanOrEqual(6);
    expect(account.automations.length).toBeLessThanOrEqual(9);
    expect(account.automations.every((flow) => flow.sentAt === null && flow.audiences.length === 0)).toBe(true);
    for (const campaign of account.campaigns) {
      const recipients = Number(campaign.recipients);
      const rate = (value: string | null) => Number(value) / recipients;
      expect(campaign.audiences.length, campaign.name!).toBeGreaterThan(0);
      expect(rate(campaign.opens), campaign.name!).toBeGreaterThan(0.3);
      expect(rate(campaign.opens), campaign.name!).toBeLessThan(0.6);
      expect(rate(campaign.clicks), campaign.name!).toBeGreaterThan(0.005);
      expect(rate(campaign.clicks), campaign.name!).toBeLessThan(0.04);
      expect(rate(campaign.revenue), campaign.name!).toBeGreaterThan(0.03);
      expect(rate(campaign.revenue), campaign.name!).toBeLessThan(1.2);
    }
    // Approved through the app and through Claude, suggested by Claude, and rule guesses still to review.
    const rows = [...account.campaigns, ...account.automations];
    const states = new Set(rows.map((row) => (row.reviewed ? `approved via ${row.taggedVia}` : row.suggestedBy)));
    expect(states).toEqual(new Set(['approved via app', 'approved via claude', 'claude', 'rules']));
    expect(rows.filter((row) => row.reviewed).every((row) => TAGGERS.includes(row.taggedBy!) && row.format && row.intent)).toBe(true);
    expect(rows.filter((row) => !row.reviewed).every((row) => row.format == null && row.productIds.length === 0)).toBe(true);

    const [insights] = demoEmailInsights(clientId, 'REVENUE_PER_RECIPIENT', now);
    expect([insights.from, insights.to]).toEqual([account.windowFrom, account.windowTo]);
    expect(insights.groups.map((group) => group.by)).toEqual(['MONTH', 'TYPE', 'FORMAT', 'INTENT', 'PRODUCT', 'SEGMENT']);
    expect(insights.groups.every((group) => group.rows.length > 0 && group.rows.every((row) => row.sends > 0))).toBe(true);
    expect(insights.winningCombinations.length).toBeGreaterThan(0);
    expect(insights.winningCombinations.every((row) => row.sends >= 2 && row.value != null)).toBe(true);
    expect(insights.untriedCombinations.length).toBeGreaterThan(0);
    expect(insights.untriedCombinations.every((idea) => idea.firstSends > 0 && idea.secondSends > 0)).toBe(true);
    // Months run in date order; grouping by type counts every campaign and flow once.
    const months = insights.groups[0].rows.map((row) => row.key);
    expect(months).toEqual([...months].sort());
    expect(insights.groups[1].rows.reduce((sum, row) => sum + row.sends, 0)).toBe(rows.length);

    const linked = account.campaigns.find((campaign) => campaign.linkHandles.length > 0)!;
    const html = demoEmailContent(linked.activityId, now)!;
    for (const handle of linked.linkHandles) expect(html).toContain(`/products/${handle}"`);
    expect(html).not.toMatch(/<script|\son\w+=/i);
    expect(demoEmailContent(account.automations[0].activityId, now)).toContain('<html>');
    expect(demoEmailContent('unknown-activity', now)).toBeNull();
  });

  it('limits email totals and campaigns to the requested range and always lists automations', () => {
    const clientId = demoClients[0].id;
    const [all] = demoEmailPerformance(clientId, null, null, now);
    const [ranged] = demoEmailPerformance(clientId, '2026-05-01', '2026-05-31', now);
    expect([ranged.from, ranged.to, ranged.windowFrom, ranged.windowTo]).toEqual(['2026-05-01', '2026-05-31', all.windowFrom, all.windowTo]);
    const inMay = (sentAt: string | null) => sentAt!.slice(0, 10) >= '2026-05-01' && sentAt!.slice(0, 10) <= '2026-05-31';
    const sentInMay = all.campaigns.filter((campaign) => inMay(campaign.sentAt));
    expect(sentInMay.length).toBeGreaterThan(0);
    expect(ranged.campaigns.map((c) => c.activityId).sort()).toEqual(sentInMay.map((c) => c.activityId).sort());
    expect(ranged.automations).toEqual(all.automations);
    expect(Number(ranged.revenue)).toBeGreaterThan(0);
    expect(Number(ranged.revenue)).toBeLessThan(Number(all.revenue));
    expect(Number(ranged.orders)).toBeLessThan(Number(all.orders));
    // Before the synced window nothing is stored, so the totals are unknown rather than zero.
    const [before] = demoEmailPerformance(clientId, '2025-01-01', '2025-01-31', now);
    expect([before.revenue, before.orders, before.campaigns]).toEqual([null, null, []]);
  });

  it.each([
    ['the last 30 days', '2026-10-20', '2026-11-18'],
    ['a range ending today', '2026-11-01', '2026-11-19'],
    ['a custom spring range', '2026-02-10', '2026-04-03'],
    ['the whole synced window', '2025-11-19', '2026-11-18'],
  ])('keeps the overview email fields equal to the email account over %s', (_, from, to) => {
    for (const client of demoClients) {
      const overview = demoClientOverview(client.id, from, to, now)!;
      const [email] = demoEmailPerformance(client.id, from, to, now);
      expect(overview.hasEmail).toBe(true);
      expect(overview.totals.emailRevenue).toBeCloseTo(Number(email.revenue), 2);
      expect(overview.totals.emailOrders).toBe(Number(email.orders));
      expect(overview.emailCampaigns!.map((send) => send.activityId).sort()).toEqual(email.campaigns.map((c) => c.activityId!).sort());
      expect(overview.days.reduce((sum, day) => sum + (day.emailSends ?? 0), 0)).toBe(email.campaigns.length);
      const summary = demoClientsOverview(from, to, now).find((row) => row.clientId === client.id)!;
      expect(summary.totals.emailRevenue).toBe(overview.totals.emailRevenue);
    }
  });

  it('leaves today’s email numbers unreported and keeps email a believable share of sales', () => {
    for (const client of demoClients) {
      const today = demoClientOverview(client.id, '2026-11-19', '2026-11-19', now)!.days[0];
      expect([today.emailRevenue, today.emailOrders, today.emailSends]).toEqual([null, null, 0]);
      for (const [from, to] of [['2025-11-19', '2026-11-18'], ['2026-10-20', '2026-11-18']]) {
        const { totals } = demoClientOverview(client.id, from, to, now)!;
        const share = totals.emailRevenue! / totals.revenue;
        expect(share, `${client.name} ${from}`).toBeGreaterThan(0.2);
        expect(share, `${client.name} ${from}`).toBeLessThan(0.35);
      }
    }
  });

  it('uses the same Shopify product and variant GIDs in Inventory, Business Health, Product settings and email tags', () => {
    for (const client of demoClients) {
      const slug = client.id.replace('demo-client-', '');
      const inventory = demoInventory(`demo-shopify-${slug}`).items;
      const variants = new Set(inventory.map((item) => item.variantId));
      expect(inventory.length).toBeLessThanOrEqual(25); // one page of the Inventory tab
      expect([...variants].every((id) => /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(id))).toBe(true);
      const health = demoBusinessHealth(client.id, '2026-10-20', '2026-11-18', now);
      expect(health.stockRunway.map((row) => row.variantId).sort()).toEqual([...variants].sort());
      const settings = FIXTURES.clientProductSettings[1]({ clientId: client.id }) as { productKey: string }[];
      expect(settings.length).toBeGreaterThan(0);
      expect(settings.every((setting) => variants.has(setting.productKey))).toBe(true);

      const products = demoShopifyProducts(client.id);
      expect(products.length).toBeGreaterThanOrEqual(8);
      expect(products.length).toBeLessThanOrEqual(12);
      expect(new Set(products.map((product) => product.id))).toEqual(new Set(inventory.map((item) => item.productId)));
      const ruleKeys = demoStockAlertRules(client.id).map((rule) => rule.productKey).filter(Boolean);
      expect(ruleKeys.every((key) => products.some((product) => product.id === key))).toBe(true);
      const ids = new Set(products.map((product) => product.id));
      const handles = new Set(products.map((product) => product.handle));
      const [email] = demoEmailPerformance(client.id, null, null, now);
      for (const row of [...email.campaigns, ...email.automations]) {
        expect([...row.productIds, ...row.suggestedProductIds].every((id) => ids.has(id)), row.name!).toBe(true);
        expect(row.linkHandles.every((handle) => handles.has(handle)), row.name!).toBe(true);
      }
    }
  });

  it('dates the stock forecast from the client reporting day across UTC midnight', () => {
    const health = demoBusinessHealth('demo-client-copperleaf-coffee', '2026-10-19', '2026-11-17', Date.parse('2026-11-19T01:00:00Z'));
    const [lowStock] = demoInventory('demo-shopify-copperleaf-coffee').items;
    expect(health.stockRunway.find((row) => row.variantId === lowStock.variantId)).toMatchObject({
      daysLeft: 2, stockOutDate: '2026-11-20',
    });
  });

  it('prorates fixed expenses over the requested range', () => {
    const clientId = demoClients[0].id;
    expect(demoBusinessHealth(clientId, '2026-11-01', '2026-11-30', now).fixedExpenses).toBe('1450');
    // Half of June and half of July, while the agency retainer still ran in June.
    expect(demoBusinessHealth(clientId, '2026-06-16', '2026-07-15', now).fixedExpenses).toBe('2926.6129');
  });

  it('answers the Business Health query with profit and CAC samples based on the selected date range', async () => {
    const clientId = demoClients[0].id;
    const actualNow = Date.now();
    const to = addDays(isoDay(actualNow), -2);
    const from = addDays(to, -6);
    const { data: { clientBusinessHealth: health } } = await run(documents.GET_CLIENT_BUSINESS_HEALTH, { clientId, from, to }, true);
    const { orders, spend, revenue } = demoClientOverview(clientId, from, to, actualNow)!.totals;
    expect(health.profitPerOrder.orderCount).toBe(orders);
    expect(health.profitPerOrder.perOrder).toMatchObject({
      __typename: 'BusinessHealthProfitAverages',
      contributionBeforeAds: (revenue / Number(health.breakEvenRoas) / orders).toFixed(2),
      contributionAfterAds: ((revenue / Number(health.breakEvenRoas) - spend) / orders).toFixed(2),
    });
    expect(health.cac).toMatchObject({
      __typename: 'BusinessHealthCac', actualNewCustomerCac: (spend / health.cac.newCustomers).toFixed(2),
      isFirstOrderFloor: false, reason: null,
    });
    expect(Number(health.cac.maxAffordableCac)).toBeGreaterThan(0);
    expect(forwarded).toHaveLength(0);
  });

  it('filters notes to the requested range', () => {
    const clientId = demoClients[0].id;
    expect(demoClientNotes(clientId, null, null, now)).toHaveLength(4);
    const recent = demoClientNotes(clientId, '2026-11-01T00:00:00.000Z', '2026-11-19T00:00:00.000Z', now);
    expect(recent.map((note) => note.title)).toEqual(['Vitamin C Brightening Serum launch', 'Product page layout test']);
  });

  it.each(METRIC_OPTIONS)('returns Metrics explorer rows for $key', (option) => {
    const integrationId = `demo-${option.platform === 'meta_ads' ? 'meta' : 'shopify'}-northwind-botanicals`;
    const rows = demoMetrics({ integrationId, metricKey: option.key, granularity: option.granularity, attributionKey: option.attributionKey,
      currency: option.currency, from: '2026-11-01', to: '2026-11-18', limit: 100 }, now);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.metricKey === option.key && row.granularity === option.granularity)).toBe(true);
    expect(rows.every((row) => Number(row.valueScaled) >= 0)).toBe(true);
    if (option.granularity === 'event') expect(rows.every((row) => /^(order|refund):\d+$/.test(row.sourceKey))).toBe(true);
    const starts = rows.map((row) => row.periodStart);
    expect(starts).toEqual([...starts].sort().reverse());
  });

  it('adds a day’s order events up to that day’s sales', () => {
    const day = '2026-11-10';
    const vars = { integrationId: 'demo-shopify-copperleaf-coffee', granularity: 'event', from: day, to: day, limit: 1000 };
    const sales = demoDay(BRANDS[1], day, now);
    const orders = demoMetrics({ ...vars, metricKey: 'order_revenue' }, now);
    expect(orders).toHaveLength(sales.orders);
    expect(orders.reduce((sum, row) => sum + Number(row.valueScaled), 0) / 100).toBeCloseTo(sales.revenue, 0);
    expect(demoMetrics({ ...vars, metricKey: 'refund_amount' }, now).length).toBeGreaterThan(0);
    expect(demoMetrics({ ...vars, metricKey: 'ad_spend' }, now)).toEqual([]);
  });
});
