import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';

// The expense-creator migration on an empty database and on a populated one from just before it.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
const MIGRATION = '20261025000000_expense_creator';
const migrations = (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort();
const migrationSql = (name: string) => readFile(`prisma/migrations/${name}/migration.sql`, 'utf8');
const dbUrl = (name: string) => 'file:' + path.join(folder, name).replaceAll('\\', '/');
type Db = ReturnType<typeof createClient>;
const rows = async (db: Db, query: string) => (await db.execute(query)).rows.map(row => ({ ...row }));

async function creatorColumn(db: Db) {
  const column = (await rows(db, 'PRAGMA table_info("ClientExpense")')).find(info => info.name === 'createdBy');
  const foreignKeys = (await rows(db, 'PRAGMA foreign_key_list("ClientExpense")')).filter(fk => fk.from === 'createdBy');
  return {
    type: column?.type, notNull: Number(column?.notnull),
    foreignKeys: foreignKeys.map(fk => ({ table: fk.table, to: fk.to, onDelete: fk.on_delete })),
  };
}
const expectedCreator = { type: 'TEXT', notNull: 0, foreignKeys: [{ table: 'User', to: 'id', onDelete: 'SET NULL' }] };

test('fresh deployment creates a nullable expense creator that is cleared when the user is deleted', async () => {
  const db = createClient({ url: dbUrl('expense-creator-fresh.db') });
  for (const migration of migrations) await db.executeMultiple(await migrationSql(migration));
  assert.deepEqual(await creatorColumn(db), expectedCreator);
  db.close();
});

test('upgrade keeps existing expenses, settings, defaults, and related rows unchanged with no creator', async () => {
  const db = createClient({ url: dbUrl('expense-creator-upgrade.db') });
  for (const migration of migrations.filter(name => name < MIGRATION)) await db.executeMultiple(await migrationSql(migration));
  await db.executeMultiple(`
    INSERT INTO "Organization" ("id","name","updatedAt") VALUES ('org-x','X',0),('org-y','Y',0);
    INSERT INTO "User" ("id","email","passwordHash") VALUES ('owner-x','owner-x@example.test','x');
    INSERT INTO "OrganizationMembership" ("userId","organizationId","role") VALUES ('owner-x','org-x','OWNER');
    INSERT INTO "Client" ("id","organizationId","name","reportingTimezone","updatedAt")
      VALUES ('cx','org-x','X','America/Denver',0),('cy','org-y','Y','UTC',0);
    INSERT INTO "Integration" ("id","clientId","platform","sourceAccountId","sourceTimezone","updatedAt")
      VALUES ('shop-x','cx','shopify','x.myshopify.com','America/Denver',0);
    INSERT INTO "Metric" ("id","integrationId","metricKey","granularity","periodStart","periodEnd","sourceKey","attributionKey","valueScaled","scale","unit","currency","isMock")
      VALUES ('m1','shop-x','net_sales','day',0,86400000,'day:2026-01-01','none',1234500000,6,'money','USD',0);
    INSERT INTO "ClientNote" ("id","clientId","type","title","body","startDate","createdBy","updatedAt")
      VALUES ('note-x','cx','PROMO','Sale','Body',0,'owner-x',0);
    INSERT INTO "ClientExpense" ("id","clientId","name","type","amount","startDate","endDate","createdAt","updatedAt") VALUES
      ('exp-old','cx','Retainer','FIXED_MONTHLY','100.00','2026-01-01','2026-02-28',1000,2000),
      ('exp-new','cx','Retainer','FIXED_MONTHLY','120.0000','2026-03-01',NULL,3000,3000),
      ('exp-pct','cx','Card fees','PER_ORDER_PERCENT','2.9','2026-01-01',NULL,4000,4000),
      ('exp-flat','cy','Pick and pack','PER_ORDER_FLAT','0.3','2025-12-31',NULL,5000,5000);
    INSERT INTO "ProductSetting" ("id","clientId","productKey","leadTimeDays","fallbackUnitCost","updatedAt") VALUES
      ('ps-1','cx','gid://shopify/ProductVariant/1',21,'4.25',0),
      ('ps-2','cx','12345',NULL,'0',0);
    INSERT INTO "ClientBusinessDefault" ("clientId","defaultLeadTimeDays","paybackWindowDays","currency","updatedAt")
      VALUES ('cx',14,90,'USD',0);
  `);
  const expenseColumns = '"id","clientId","name","type","amount","startDate","endDate","createdAt","updatedAt"';
  const snapshot = async () => ({
    expenses: await rows(db, `SELECT ${expenseColumns} FROM "ClientExpense" ORDER BY "id"`),
    settings: await rows(db, 'SELECT * FROM "ProductSetting" ORDER BY "id"'),
    defaults: await rows(db, 'SELECT * FROM "ClientBusinessDefault"'),
    notes: await rows(db, 'SELECT * FROM "ClientNote"'),
    metrics: await rows(db, 'SELECT * FROM "Metric"'),
    integrations: await rows(db, 'SELECT * FROM "Integration"'),
    expenseIndexes: (await rows(db, 'PRAGMA index_list("ClientExpense")')).map(index => index.name).sort(),
  });
  const before = await snapshot();
  assert.equal(before.expenses.length, 4);

  await db.executeMultiple(await migrationSql(MIGRATION));

  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await rows(db, 'SELECT "id" FROM "ClientExpense" WHERE "createdBy" IS NOT NULL'), []);
  assert.deepEqual(await creatorColumn(db), expectedCreator);
  assert.deepEqual(await rows(db, 'PRAGMA foreign_key_check'), []);
  db.close();
});
