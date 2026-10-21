import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';

// Notification and NotificationReceipt persistence: required columns, identity
// constraints, cascade behavior, and BigInt scaled values.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'notifications.db').replaceAll('\\', '/');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
after(async () => {
  await prisma.$disconnect();
});

await prisma.organization.create({ data: { id: 'org-notify', name: 'Notify Agency' } });
await prisma.user.createMany({ data: [
  { id: 'user-one', email: 'one@example.test', passwordHash: 'x' },
  { id: 'user-two', email: 'two@example.test', passwordHash: 'x' },
] });
await prisma.client.createMany({ data: [
  { id: 'client-a', name: 'Acme', reportingTimezone: 'UTC', organizationId: 'org-notify' },
  { id: 'client-b', name: 'Beta', reportingTimezone: 'UTC', organizationId: 'org-notify' },
  { id: 'client-cascade', name: 'Cascade', reportingTimezone: 'UTC', organizationId: 'org-notify' },
] });

function notificationData(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: 'org-notify',
    clientId: 'client-a',
    severity: 'WARNING' as const,
    title: 'Spend is above target',
    message: 'Daily ad spend exceeded the configured threshold.',
    metricType: 'ad_spend',
    metricKey: 'spend',
    sourceAt: new Date('2026-10-20T00:00:00Z'),
    dedupeKey: 'ad_spend:2026-10-20',
    ...overrides,
  };
}

async function rejectsWithCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => (error as { code?: string }).code === code);
}

test('required fields are enforced', async () => {
  for (const field of ['title', 'message', 'metricType', 'metricKey', 'sourceAt', 'dedupeKey', 'severity']) {
    const data: Record<string, unknown> = notificationData({ dedupeKey: 'missing-' + field });
    delete data[field];
    await assert.rejects(prisma.notification.create({ data: data as never }));
  }
  assert.equal(await prisma.notification.count(), 0);
});

test('dedupeKey is unique per client only', async () => {
  await prisma.notification.create({ data: notificationData() });
  await rejectsWithCode(prisma.notification.create({ data: notificationData() }), 'P2002');
  await prisma.notification.create({ data: notificationData({ clientId: 'client-b' }) });
  assert.equal(await prisma.notification.count(), 2);
});

test('receipts are unique per notification and user', async () => {
  const notification = await prisma.notification.findFirstOrThrow({ where: { clientId: 'client-a', dedupeKey: 'ad_spend:2026-10-20' } });
  const receipt = { notificationId: notification.id };
  const first = await prisma.notificationReceipt.create({ data: { ...receipt, userId: 'user-one' } });
  assert.equal(first.readAt, null);
  assert.equal(first.dismissedAt, null);
  await rejectsWithCode(prisma.notificationReceipt.create({ data: { ...receipt, userId: 'user-one' } }), 'P2002');
  await prisma.notificationReceipt.create({ data: { ...receipt, userId: 'user-two', dismissedAt: new Date('2026-10-20T01:00:00Z') } });
  assert.equal(await prisma.notificationReceipt.count(), 2);

  const read = await prisma.notificationReceipt.update({
    where: { id: first.id },
    data: { readAt: new Date('2026-10-20T02:00:00Z'), dismissedAt: new Date('2026-10-20T03:00:00Z') },
  });
  assert.equal(read.readAt?.toISOString(), '2026-10-20T02:00:00.000Z');
  assert.equal(read.dismissedAt?.toISOString(), '2026-10-20T03:00:00.000Z');
});

test('scaled BigInt values round-trip', async () => {
  const created = await prisma.notification.create({ data: notificationData({
    dedupeKey: 'bigint', currentValue: 9007199254740993n, previousValue: -1250n,
    valueScale: 6, currency: 'USD', thresholdValue: 9007199254740995n, thresholdOperator: 'gte',
  }) });
  const found = await prisma.notification.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(found.currentValue, 9007199254740993n);
  assert.equal(found.previousValue, -1250n);
  assert.equal(found.thresholdValue, 9007199254740995n);
  assert.equal(found.valueScale, 6);
  assert.equal(found.currency, 'USD');
  assert.equal(found.thresholdOperator, 'gte');
});

test('deleting a client removes its notifications and receipts', async () => {
  const notification = await prisma.notification.create({ data: notificationData({ clientId: 'client-cascade', dedupeKey: 'cascade' }) });
  await prisma.notificationReceipt.createMany({ data: [
    { notificationId: notification.id, userId: 'user-one' },
    { notificationId: notification.id, userId: 'user-two' },
  ] });
  assert.equal(await prisma.notificationReceipt.count({ where: { notificationId: notification.id } }), 2);

  await prisma.client.delete({ where: { id: 'client-cascade' } });

  assert.equal(await prisma.notification.count({ where: { clientId: 'client-cascade' } }), 0);
  assert.equal(await prisma.notificationReceipt.count({ where: { notificationId: notification.id } }), 0);
  assert.equal(await prisma.notification.count({ where: { clientId: 'client-a' } }), 2);
  assert.equal(await prisma.notificationReceipt.count(), 2);
});
