import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';

// The stock-alert migration on an empty database and on one written before it existed: the
// rule table is new, and existing alerts keep their meaning (unresolved, no series subject).
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
const MIGRATION = '20261028000000_stock_alert_rules';
const migrations = (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort();
const BUSINESS_HEALTH_MIGRATION = migrations.find(name => name.endsWith('_business_health_alert_rules'))!;
const migrationSql = (name: string) => readFile(`prisma/migrations/${name}/migration.sql`, 'utf8');
const dbUrl = (name: string) => 'file:' + path.join(folder, name).replaceAll('\\', '/');
type Db = ReturnType<typeof createClient>;
const rows = async (db: Db, query: string) => (await db.execute(query)).rows.map(row => ({ ...row }));

const ruleColumns = async (db: Db) => (await rows(db, 'PRAGMA table_info("StockAlertRule")'))
  .map(column => [column.name, column.type, Number(column.notnull), column.dflt_value ?? null]);
const notificationColumns = async (db: Db) => (await rows(db, 'PRAGMA table_info("Notification")')).map(column => column.name);

test('a fresh deployment creates the rule table and the new alert columns', async () => {
  const db = createClient({ url: dbUrl('stock-alerts-fresh.db') });
  for (const migration of migrations) await db.executeMultiple(await migrationSql(migration));

  assert.deepEqual(await ruleColumns(db), [
    ['id', 'TEXT', 1, null],
    ['clientId', 'TEXT', 1, null],
    ['productKey', 'TEXT', 1, "''"],
    ['type', 'TEXT', 1, "'STOCK_UNITS'"],
    ['thresholdUnits', 'INTEGER', 0, null],
    ['enabled', 'BOOLEAN', 1, 'true'],
    ['createdAt', 'DATETIME', 1, 'CURRENT_TIMESTAMP'],
    ['updatedAt', 'DATETIME', 1, null],
  ]);
  const indexes = (await rows(db, 'PRAGMA index_list("StockAlertRule")')) as Array<Record<string, unknown>>;
  assert.ok(indexes.some(index => Number(index.unique) === 1));
  assert.deepEqual((await rows(db, 'PRAGMA foreign_key_list("StockAlertRule")'))
    .map(fk => [fk.table, fk.from, fk.to, fk.on_delete]), [['Client', 'clientId', 'id', 'CASCADE']]);

  const columns = await notificationColumns(db);
  assert.ok(columns.includes('subjectKey'));
  assert.ok(columns.includes('resolvedAt'));
  db.close();
});

test('upgrading keeps existing alerts open and unspecific, and adds no rules', async () => {
  const db = createClient({ url: dbUrl('stock-alerts-upgrade.db') });
  for (const migration of migrations.filter(name => name < MIGRATION)) await db.executeMultiple(await migrationSql(migration));
  await db.executeMultiple(`
    INSERT INTO "Organization" ("id","name","updatedAt") VALUES ('org-x','X',0);
    INSERT INTO "Client" ("id","organizationId","name","reportingTimezone","updatedAt")
      VALUES ('cx','org-x','X','UTC',0);
    INSERT INTO "Notification" ("id","organizationId","clientId","severity","title","message","metricType",
      "metricKey","currentValue","valueScale","dedupeKey","sourceAt","createdAt","updatedAt")
      VALUES ('n-old','org-x','cx','WARNING','Spend high','Spend is above target','ad_spend','spend',
        9007199254740993,6,'ad_spend:2026-10-20',1000,1000,1000);
  `);

  await db.executeMultiple(await migrationSql(MIGRATION));

  const [alert] = await rows(db, `SELECT "title", "resolvedAt", "subjectKey", CAST("currentValue" AS TEXT) AS "currentValue"
    FROM "Notification" WHERE "id" = 'n-old'`);
  assert.equal(alert!.title, 'Spend high');
  // The scaled value survives the round trip unchanged.
  assert.equal(alert!.currentValue, '9007199254740993');
  // Existing rows stay visible as open alerts with no series subject.
  assert.equal(alert!.resolvedAt, null);
  assert.equal(alert!.subjectKey, null);
  assert.deepEqual(await rows(db, 'SELECT "id" FROM "StockAlertRule"'), []);
  db.close();
});

test('the rule identity includes the type and preserves existing thresholds on upgrade', async () => {
  const db = createClient({ url: dbUrl('stock-alerts-identity.db') });
  for (const migration of migrations.filter(name => name < BUSINESS_HEALTH_MIGRATION)) {
    await db.executeMultiple(await migrationSql(migration));
  }
  await db.executeMultiple(`
    INSERT INTO "Organization" ("id","name","updatedAt") VALUES ('org-x','X',0);
    INSERT INTO "Client" ("id","organizationId","name","reportingTimezone","updatedAt")
      VALUES ('cx','org-x','X','UTC',0),('cy','org-x','Y','UTC',0);
    INSERT INTO "StockAlertRule" ("id","clientId","productKey","thresholdUnits","updatedAt")
      VALUES ('r1','cx','',5,0),('r2','cx','gid://shopify/Product/1',9,0);
  `);
  await db.executeMultiple(await migrationSql(BUSINESS_HEALTH_MIGRATION));
  assert.deepEqual(await rows(db, 'SELECT "id","type","thresholdUnits" FROM "StockAlertRule" ORDER BY "id"'), [
    { id: 'r1', type: 'STOCK_UNITS', thresholdUnits: 5 },
    { id: 'r2', type: 'STOCK_UNITS', thresholdUnits: 9 },
  ]);
  await db.executeMultiple(`
    INSERT INTO "StockAlertRule" ("id","clientId","type","updatedAt")
      VALUES ('runway','cx','STOCK_RUNWAY',0),('roas','cx','BREAK_EVEN_ROAS',0);
  `);

  await assert.rejects(
    db.execute('INSERT INTO "StockAlertRule" ("id","clientId","productKey","thresholdUnits","updatedAt") VALUES (\'r3\',\'cx\',\'\',7,0)'),
    /UNIQUE/,
  );
  // Another client may use the same key.
  await db.execute('INSERT INTO "StockAlertRule" ("id","clientId","productKey","thresholdUnits","updatedAt") VALUES (\'r4\',\'cy\',\'\',7,0)');
  assert.equal((await rows(db, 'SELECT "id" FROM "StockAlertRule"')).length, 5);

  // Deleting the client takes its rules with it.
  await db.execute('DELETE FROM "Client" WHERE "id" = \'cx\'');
  assert.deepEqual((await rows(db, 'SELECT "id" FROM "StockAlertRule"')).map(row => row.id), ['r4']);
  db.close();
});
