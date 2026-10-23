import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'notification-operations.db').replaceAll('\\', '/');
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
  return JSON.parse(JSON.stringify(response.body.singleResult));
}
function noErrors(result: any) { assert.equal(result.errors, undefined); }
function notificationIds(result: any) {
  return (result.data?.notifications?.edges ?? []).map((edge: any) => edge.node.id as string);
}

await prisma.organization.createMany({ data: [
  { id: 'org-a', name: 'Agency A' },
  { id: 'org-b', name: 'Agency B' },
] });
await prisma.user.createMany({ data: [
  { id: 'owner-a', email: 'owner-a@example.test', passwordHash: 'x' },
  { id: 'admin-a', email: 'admin-a@example.test', passwordHash: 'x' },
  { id: 'analyst-a', email: 'analyst-a@example.test', passwordHash: 'x' },
  { id: 'owner-b', email: 'owner-b@example.test', passwordHash: 'x' },
  { id: 'operator', email: 'operator@example.test', passwordHash: 'x', role: 'ADMIN' },
] });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner-a', organizationId: 'org-a', role: 'OWNER' },
  { userId: 'admin-a', organizationId: 'org-a', role: 'ADMIN' },
  { userId: 'analyst-a', organizationId: 'org-a', role: 'ANALYST' },
  { userId: 'owner-b', organizationId: 'org-b', role: 'OWNER' },
] });
await prisma.client.createMany({ data: [
  { id: 'a1', organizationId: 'org-a', name: 'Client A1', reportingTimezone: 'UTC' },
  { id: 'a2', organizationId: 'org-a', name: 'Client A2', reportingTimezone: 'UTC' },
  { id: 'a3', organizationId: 'org-a', name: 'Client A3', reportingTimezone: 'UTC' },
  { id: 'a-empty', organizationId: 'org-a', name: 'Client Empty', reportingTimezone: 'UTC' },
  { id: 'b1', organizationId: 'org-b', name: 'Client B1', reportingTimezone: 'UTC' },
] });
// The analyst may read only a1; OWNER/ADMIN see every org-a client.
await prisma.clientMembership.create({ data: { userId: 'analyst-a', clientId: 'a1' } });

const notifications = [
  { id: 'n01', clientId: 'a1', organizationId: 'org-a', severity: 'INFO', createdAt: '2026-10-01T00:00:00.000Z' },
  { id: 'n02', clientId: 'a2', organizationId: 'org-a', severity: 'WARNING', createdAt: '2026-10-02T00:00:00.000Z' },
  { id: 'n03', clientId: 'a3', organizationId: 'org-a', severity: 'CRITICAL', createdAt: '2026-10-03T00:00:00.000Z' },
  { id: 'n04', clientId: 'a1', organizationId: 'org-a', severity: 'WARNING', createdAt: '2026-10-04T00:00:00.000Z' },
  { id: 'n05', clientId: 'a2', organizationId: 'org-a', severity: 'INFO', createdAt: '2026-10-04T00:00:00.000Z' },
  { id: 'n06', clientId: 'b1', organizationId: 'org-b', severity: 'CRITICAL', createdAt: '2026-10-05T00:00:00.000Z' },
  { id: 'n07', clientId: 'a1', organizationId: 'org-a', severity: 'CRITICAL', createdAt: '2026-10-06T00:00:00.000Z' },
  { id: 'n08', clientId: 'a3', organizationId: 'org-a', severity: 'INFO', createdAt: '2026-10-07T00:00:00.000Z' },
] as const;
await prisma.notification.createMany({ data: notifications.map(row => ({
  id: row.id,
  organizationId: row.organizationId,
  clientId: row.clientId,
  severity: row.severity,
  title: 'Threshold on ' + row.clientId,
  message: 'A metric crossed its threshold.',
  metricType: 'ad_spend',
  metricKey: 'spend',
  currentValue: row.id === 'n01' ? 9007199254740993n : null,
  previousValue: row.id === 'n01' ? -1250n : null,
  thresholdValue: row.id === 'n01' ? 9007199254740995n : null,
  valueScale: row.id === 'n01' ? 6 : 0,
  currency: row.id === 'n01' ? 'USD' : null,
  thresholdOperator: row.id === 'n01' ? 'gte' : null,
  sourceAt: new Date(row.createdAt),
  dedupeKey: row.id,
  createdAt: new Date(row.createdAt),
})) });

const LIST = `query($first:Int,$after:String,$filter:NotificationFilter) {
  notifications(first:$first,after:$after,filter:$filter) {
    edges { cursor node {
      id clientId clientName severity title message metricType metricKey
      currentValue previousValue thresholdValue valueScale currency thresholdOperator
      sourceAt createdAt read readAt dismissed destination { clientId path }
    } }
    pageInfo { hasNextPage endCursor }
  }
}`;
const FILTERED = `query($filter:NotificationFilter) {
  notifications(first:100,filter:$filter) { edges { node { id severity read dismissed } } }
  notificationUnreadCount(filter:$filter)
}`;
const COUNT = `query($filter:NotificationFilter) { notificationUnreadCount(filter:$filter) }`;
const MARK_READ = `mutation($id:ID!,$read:Boolean!) {
  markNotificationRead(id:$id,read:$read) { id read readAt dismissed }
}`;
const MARK_ALL = `mutation($filter:NotificationFilter) { markAllNotificationsRead(filter:$filter) }`;
const DISMISS = `mutation($id:ID!) { dismissNotification(id:$id) { id read readAt dismissed } }`;

test('notifications serialize fields and page in reverse chronological order', async () => {
  const first = await request(LIST, 'owner-a', { first: 3 });
  noErrors(first);
  assert.deepEqual(notificationIds(first), ['n08', 'n07', 'n05']);
  const firstPage = first.data.notifications;
  assert.equal(firstPage.pageInfo.hasNextPage, true);
  assert.match(firstPage.pageInfo.endCursor, /^[A-Za-z0-9_-]+$/);

  const second = await request(LIST, 'owner-a', { first: 3, after: firstPage.pageInfo.endCursor });
  noErrors(second);
  assert.deepEqual(notificationIds(second), ['n04', 'n03', 'n02']);
  assert.equal(second.data.notifications.pageInfo.hasNextPage, true);

  const third = await request(LIST, 'owner-a', {
    first: 3, after: second.data.notifications.pageInfo.endCursor,
  });
  noErrors(third);
  assert.deepEqual(notificationIds(third), ['n01']);
  assert.equal(third.data.notifications.pageInfo.hasNextPage, false);
  assert.ok(third.data.notifications.pageInfo.endCursor);

  const pastEnd = await request(LIST, 'owner-a', {
    first: 3, after: third.data.notifications.pageInfo.endCursor,
  });
  noErrors(pastEnd);
  assert.deepEqual(notificationIds(pastEnd), []);
  assert.deepEqual(pastEnd.data.notifications.pageInfo, { hasNextPage: false, endCursor: null });

  const n01 = third.data.notifications.edges[0].node;
  assert.equal(n01.clientId, 'a1');
  assert.equal(n01.clientName, 'Client A1');
  assert.deepEqual(n01.destination, { clientId: 'a1', path: '/clients/a1' });
  assert.equal(n01.metricType, 'ad_spend');
  assert.equal(n01.metricKey, 'spend');
  assert.equal(n01.currentValue, '9007199254740993');
  assert.equal(n01.previousValue, '-1250');
  assert.equal(n01.thresholdValue, '9007199254740995');
  assert.equal(n01.valueScale, 6);
  assert.equal(n01.currency, 'USD');
  assert.equal(n01.thresholdOperator, 'gte');
  assert.equal(n01.createdAt, '2026-10-01T00:00:00.000Z');
  assert.equal(n01.sourceAt, '2026-10-01T00:00:00.000Z');
  assert.equal(n01.read, false);
  assert.equal(n01.readAt, null);
  assert.equal(n01.dismissed, false);
});

test('pagination validates first and cursors', async () => {
  for (const variables of [{ first: 101 }, { first: 0 }, { first: -1 }, { after: 'not-a-cursor' }, { after: '%%%' }]) {
    const result = await request(LIST, 'owner-a', variables);
    assert.equal(result.errors?.[0].extensions?.code, 'BAD_USER_INPUT');
  }
  const defaulted = await request(LIST, 'owner-a');
  noErrors(defaulted);
  assert.equal(notificationIds(defaulted).length, 7);
});

test('visibility follows organization role and client assignments', async () => {
  for (const user of ['owner-a', 'admin-a']) {
    const result = await request(LIST, user);
    noErrors(result);
    assert.deepEqual(notificationIds(result), ['n08', 'n07', 'n05', 'n04', 'n03', 'n02', 'n01']);
  }
  const analyst = await request(LIST, 'analyst-a');
  noErrors(analyst);
  assert.deepEqual(notificationIds(analyst), ['n07', 'n04', 'n01']);

  const otherAgency = await request(LIST, 'owner-b');
  noErrors(otherAgency);
  assert.deepEqual(notificationIds(otherAgency), ['n06']);

  const platformAdmin = await request(LIST, 'operator');
  noErrors(platformAdmin);
  assert.deepEqual(notificationIds(platformAdmin), []);

  const anonymous = await request(LIST);
  assert.equal(anonymous.errors?.[0].extensions?.code, 'UNAUTHENTICATED');

  // Inaccessible and accessible-but-empty client filters both yield an ordinary empty page.
  const hidden = await request(FILTERED, 'owner-a', { filter: { clientId: 'b1' } });
  noErrors(hidden);
  assert.deepEqual(notificationIds(hidden), []);
  assert.equal(hidden.data.notificationUnreadCount, 0);
  const empty = await request(FILTERED, 'owner-a', { filter: { clientId: 'a-empty' } });
  noErrors(empty);
  assert.deepEqual(notificationIds(empty), []);
  assert.equal(empty.data.notificationUnreadCount, 0);
  const analystHidden = await request(FILTERED, 'analyst-a', { filter: { clientId: 'a2' } });
  noErrors(analystHidden);
  assert.deepEqual(notificationIds(analystHidden), []);
});

test('unread count is scoped and only counts unread notifications', async () => {
  for (const [user, expected] of [['owner-a', 7], ['admin-a', 7], ['analyst-a', 3], ['owner-b', 1], ['operator', 0]] as const) {
    const result = await request(COUNT, user, { filter: null });
    noErrors(result);
    assert.equal(result.data.notificationUnreadCount, expected);
  }
  const anonymous = await request(COUNT);
  assert.equal(anonymous.errors?.[0].extensions?.code, 'UNAUTHENTICATED');
});

test('severity, client, read and dismissal filters compose', async () => {
  for (const [filter, expectedIds, expectedUnread] of [
    [{ severity: ['WARNING'] }, ['n04', 'n02'], 2],
    [{ severity: ['INFO', 'CRITICAL'] }, ['n08', 'n07', 'n05', 'n03', 'n01'], 5],
    [{ clientId: 'a1' }, ['n07', 'n04', 'n01'], 3],
    [{ clientId: 'a1', severity: ['WARNING'] }, ['n04'], 1],
    [{ clientId: 'a1', severity: ['INFO'] }, ['n01'], 1],
    [{ clientId: 'a2', severity: ['CRITICAL'] }, [], 0],
  ] as const) {
    const result = await request(FILTERED, 'owner-a', { filter });
    noErrors(result);
    assert.deepEqual(notificationIds(result), expectedIds);
    assert.equal(result.data.notificationUnreadCount, expectedUnread);
  }
  const analyst = await request(FILTERED, 'analyst-a', { filter: { clientId: 'a2' } });
  noErrors(analyst);
  assert.deepEqual(notificationIds(analyst), []);
  assert.equal(analyst.data.notificationUnreadCount, 0);
});

test('mark read and unread change only the caller receipt', async () => {
  const read = await request(MARK_READ, 'owner-a', { id: 'n01', read: true });
  noErrors(read);
  assert.equal(read.data.markNotificationRead.read, true);
  assert.equal(read.data.markNotificationRead.dismissed, false);
  assert.ok(read.data.markNotificationRead.readAt);
  assert.equal((await request(COUNT, 'owner-a', { filter: null })).data.notificationUnreadCount, 6);

  // Another user's read state is independent.
  const adminList = await request(LIST, 'admin-a', { filter: { clientId: 'a1' } });
  noErrors(adminList);
  const adminN01 = adminList.data.notifications.edges.find((edge: any) => edge.node.id === 'n01').node;
  assert.equal(adminN01.read, false);
  assert.equal(adminN01.readAt, null);
  assert.equal((await request(COUNT, 'admin-a', { filter: null })).data.notificationUnreadCount, 7);

  const readOnly = await request(FILTERED, 'owner-a', { filter: { read: true } });
  noErrors(readOnly);
  assert.deepEqual(notificationIds(readOnly), ['n01']);
  assert.equal(readOnly.data.notificationUnreadCount, 0);
  const unreadOnly = await request(FILTERED, 'owner-a', { filter: { read: false } });
  noErrors(unreadOnly);
  assert.deepEqual(notificationIds(unreadOnly), ['n08', 'n07', 'n05', 'n04', 'n03', 'n02']);
  assert.equal(unreadOnly.data.notificationUnreadCount, 6);

  const composed = await request(FILTERED, 'owner-a', { filter: { clientId: 'a1', read: true, severity: ['INFO'] } });
  noErrors(composed);
  assert.deepEqual(notificationIds(composed), ['n01']);

  const unread = await request(MARK_READ, 'owner-a', { id: 'n01', read: false });
  noErrors(unread);
  assert.equal(unread.data.markNotificationRead.read, false);
  assert.equal(unread.data.markNotificationRead.readAt, null);
  assert.equal((await request(COUNT, 'owner-a', { filter: null })).data.notificationUnreadCount, 7);
});

test('inaccessible and nonexistent ids fail with the identical error', async () => {
  for (const query of [
    `mutation { markNotificationRead(id:"n06",read:true) { id } }`,
    `mutation { markNotificationRead(id:"missing",read:true) { id } }`,
    `mutation { dismissNotification(id:"n06") { id } }`,
    `mutation { dismissNotification(id:"missing") { id } }`,
  ]) {
    const result = await request(query, 'owner-a');
    assert.equal(result.errors?.[0].extensions?.code, 'FORBIDDEN');
    assert.equal(result.errors?.[0].message, 'Client or resource unavailable');
  }
  assert.equal(await prisma.notificationReceipt.count({ where: { notificationId: 'n06', userId: 'owner-a' } }), 0);
  // The same foreign id is accessible to its own organization.
  const own = await request(MARK_READ, 'owner-b', { id: 'n06', read: true });
  noErrors(own);
  assert.equal(own.data.markNotificationRead.read, true);
});

test('mark all read honors the authorized filtered universe', async () => {
  const first = await request(MARK_ALL, 'admin-a', { filter: { clientId: 'a1' } });
  noErrors(first);
  assert.equal(first.data.markAllNotificationsRead, 3);
  const again = await request(MARK_ALL, 'admin-a', { filter: { clientId: 'a1' } });
  noErrors(again);
  assert.equal(again.data.markAllNotificationsRead, 0);

  const a1 = await request(LIST, 'admin-a', { filter: { clientId: 'a1' } });
  noErrors(a1);
  assert.ok(a1.data.notifications.edges.every((edge: any) => edge.node.read === true));

  // Only the still-unread WARNING remains; already-read n04 is not counted again.
  const warning = await request(MARK_ALL, 'admin-a', { filter: { severity: ['WARNING'] } });
  noErrors(warning);
  assert.equal(warning.data.markAllNotificationsRead, 1);

  const hidden = await request(MARK_ALL, 'owner-a', { filter: { clientId: 'b1' } });
  noErrors(hidden);
  assert.equal(hidden.data.markAllNotificationsRead, 0);
  // owner-a's own read state was never touched by admin-a.
  assert.equal((await request(COUNT, 'owner-a', { filter: null })).data.notificationUnreadCount, 7);
});

test('dismiss hides a notification from lists and counts for that user only', async () => {
  const dismissed = await request(DISMISS, 'owner-a', { id: 'n03' });
  noErrors(dismissed);
  assert.equal(dismissed.data.dismissNotification.dismissed, true);
  assert.equal(dismissed.data.dismissNotification.read, false);

  const hidden = await request(LIST, 'owner-a');
  noErrors(hidden);
  assert.deepEqual(notificationIds(hidden), ['n08', 'n07', 'n05', 'n04', 'n02', 'n01']);
  const withDismissed = await request(FILTERED, 'owner-a', { filter: { includeDismissed: true } });
  noErrors(withDismissed);
  assert.deepEqual(notificationIds(withDismissed), ['n08', 'n07', 'n05', 'n04', 'n03', 'n02', 'n01']);
  assert.equal(withDismissed.data.notifications.edges.find((edge: any) => edge.node.id === 'n03').node.dismissed, true);
  assert.equal(withDismissed.data.notificationUnreadCount, 7);

  const hiddenCount = await request(COUNT, 'owner-a', { filter: null });
  assert.equal(hiddenCount.data.notificationUnreadCount, 6);
  const includedCount = await request(COUNT, 'owner-a', { filter: { includeDismissed: true } });
  assert.equal(includedCount.data.notificationUnreadCount, 7);
  const hiddenClient = await request(FILTERED, 'owner-a', { filter: { clientId: 'a3' } });
  noErrors(hiddenClient);
  assert.deepEqual(notificationIds(hiddenClient), ['n08']);
  assert.equal(hiddenClient.data.notificationUnreadCount, 1);
  const includedClient = await request(FILTERED, 'owner-a', { filter: { clientId: 'a3', includeDismissed: true } });
  noErrors(includedClient);
  assert.deepEqual(notificationIds(includedClient), ['n08', 'n03']);
  assert.equal(includedClient.data.notificationUnreadCount, 2);

  // Dismissal is per user.
  const adminList = await request(FILTERED, 'admin-a');
  noErrors(adminList);
  const adminN03 = adminList.data.notifications.edges.find((edge: any) => edge.node.id === 'n03').node;
  assert.equal(adminN03.dismissed, false);

  // markAll respects dismissal unless includeDismissed is requested.
  const defaultMarkAll = await request(MARK_ALL, 'owner-a', { filter: null });
  noErrors(defaultMarkAll);
  assert.equal(defaultMarkAll.data.markAllNotificationsRead, 6);
  const withDismissedMarkAll = await request(MARK_ALL, 'owner-a', { filter: { includeDismissed: true } });
  noErrors(withDismissedMarkAll);
  assert.equal(withDismissedMarkAll.data.markAllNotificationsRead, 1);
});
