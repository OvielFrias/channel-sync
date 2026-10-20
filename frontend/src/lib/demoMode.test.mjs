// Run with: npm test (node --experimental-strip-types --test)
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { parse } from 'graphql';
import { firstValueFrom, of } from 'rxjs';

const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.dispatchEvent = events.dispatchEvent.bind(events);

const { DEMO_BLOCKED_EVENT, DEMO_BLOCKED_MESSAGE, handleDemoOperation, isDemoMode, storeDemoMode } = await import('./demoMode.ts');
const { demoClients, demoTrends, demoShopifyOrders, demoMetaInsights, seededRandom } = await import('./demoData.ts');

const REAL = { data: { clients: [{ id: 'real-1', name: 'Real Client Inc' }] } };
let forwarded;
const forward = operation => { forwarded.push(operation); return of(REAL); };
const run = (source, variables, on) => firstValueFrom(handleDemoOperation({ query: parse(source), variables }, forward, on));

beforeEach(() => { forwarded = []; store.clear(); });

test('the toggle is stored per browser in localStorage', () => {
  assert.equal(isDemoMode(), false);
  storeDemoMode(true);
  assert.equal(isDemoMode(), true);
  storeDemoMode(false);
  assert.equal(isDemoMode(), false);
});

test('when off, every operation goes to the server untouched', async () => {
  assert.deepEqual(await run('query GetClients { clients { id name } }', {}, false), REAL);
  await run('mutation { deleteClient(id: "x", confirmName: "x") }', {}, false);
  assert.equal(forwarded.length, 2);
});

test('when on, queries are answered from sample data and never forwarded', async () => {
  const result = await run('query GetClients($limit: Int) { clients(limit: $limit) { id name __typename } }', { limit: 100 }, true);
  assert.equal(forwarded.length, 0);
  assert.deepEqual(result.data.clients.map(c => c.name), demoClients.map(c => c.name));
  assert.ok(result.data.clients.every(c => c.__typename === 'Client'));

  const trends = await run(`query T($clientId: ID, $from: String!, $to: String!) {
    clientTrends(clientId: $clientId, from: $from, to: $to) { currency days { day } total { metaSpend } } }`,
  { clientId: null, from: '2026-09-01', to: '2026-09-30' }, true);
  assert.equal(trends.data.clientTrends[0].days.length, 30);
  assert.equal(trends.data.clientTrends[0].total.__typename, 'TrendPoint');
  assert.equal(forwarded.length, 0);
});

test('when on, an unknown query is refused rather than forwarded', async () => {
  const result = await run('query { organizationMembers { userId } }', {}, true);
  assert.equal(forwarded.length, 0);
  assert.equal(result.data, null);
  assert.match(result.errors[0].message, /presentation mode/);
});

test('when on, mutations are blocked, never forwarded, and announce why', async () => {
  let announced = 0;
  globalThis.addEventListener(DEMO_BLOCKED_EVENT, () => { announced += 1; });
  for (const source of [
    'mutation SyncMetaInsights($id: ID!) { syncMetaInsights(integrationId: $id) }',
    'mutation { deleteClient(id: "x", confirmName: "x") }',
    'mutation { registerShopifyStore(clientId: "c", shopDomain: "s", appClientId: "a", appClientSecret: "b") { integrationId } }',
    'mutation { updateMetaAppSettings(appId: "1") { metaAppId } }',
  ]) {
    const result = await run(source, { id: 'i' }, true);
    assert.equal(result.errors[0].message, DEMO_BLOCKED_MESSAGE);
  }
  assert.equal(forwarded.length, 0);
  assert.equal(announced, 4);
});

test('when on, sign-in still reaches the server and the user is masked', async () => {
  const me = { data: { me: { id: 'real-user', email: 'owner@realagency.com', role: 'ADMIN' } } };
  const result = await firstValueFrom(handleDemoOperation({ query: parse('query Me { me { id email role } }') }, () => of(me), true));
  assert.deepEqual(result.data.me, { id: 'demo-presenter', email: 'presenter@example.com', role: 'ADMIN' });
  await run('mutation Login { login(email: "a", password: "b") { accessToken } }', {}, true);
  assert.equal(forwarded.length, 1);
});

test('sample data is seeded: the same inputs give the same numbers', () => {
  assert.deepEqual(demoTrends(null, '2026-08-01', '2026-09-30'), demoTrends(null, '2026-08-01', '2026-09-30'));
  const now = Date.parse('2026-10-16T18:00:00Z');
  assert.deepEqual(demoShopifyOrders('demo-shopify-tidewater-swim', 25, now), demoShopifyOrders('demo-shopify-tidewater-swim', 25, now));
  assert.deepEqual(demoMetaInsights(now), demoMetaInsights(now));
  const a = seededRandom('x'), b = seededRandom('x');
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});

test('a day keeps its numbers whatever range it is asked in', () => {
  const wide = demoTrends(demoClients[0].id, '2026-08-01', '2026-09-30')[0].days.find(d => d.day === '2026-09-15');
  const narrow = demoTrends(demoClients[0].id, '2026-09-15', '2026-09-15')[0].days[0];
  assert.deepEqual(narrow, wide);
});

test('sample series look like a real store: weekends run higher than mid-week', () => {
  const days = demoTrends(null, '2026-01-01', '2026-06-30')[0].days;
  const avg = weekdays => {
    const rows = days.filter(d => weekdays.includes(new Date(d.day + 'T00:00:00Z').getUTCDay()));
    return rows.reduce((acc, d) => acc + d.metaSpend, 0) / rows.length;
  };
  assert.ok(avg([0, 6]) > avg([2, 3]) * 1.1);
  for (const d of days) {
    assert.ok(d.metaSpend > 0 && d.shopifyNetSales > d.metaConversionValue);
    assert.ok(d.roas > 0.5 && d.roas < 8);
  }
});
