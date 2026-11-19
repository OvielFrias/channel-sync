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
import { demoClientOverview, demoClients, demoClientsOverview, demoInventory, demoMetaInsights, demoShopifyOrders, demoStockAlertRules, demoStockAlerts, seededRandom } from './demoData';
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
