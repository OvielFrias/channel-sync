import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';

// How each connector copes with a throttled or failing provider. A 429 with Retry-After and a 5xx
// must neither crash the process nor leave a half-written sync behind: the stored rows are compared
// before and after each failing run, so a partial write fails the test.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'sync-failures.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { encryptSecret } = await import('../src/services/secret-box.js');
const { addDays, localMidnightInstant, storeDate } = await import('../src/services/shopify-daily.js');
const { syncEmailReportsFor } = await import('../src/services/email-reports.js');
const { syncMetaInsightsFor } = await import('../src/meta-resolvers.js');
const { syncShopifyDailyMetricsFor, syncShopifyOrdersFor } = await import('../src/shopify-resolvers.js');
const { KLAVIYO_REVISION } = await import('../src/services/email-platforms.js');

const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await prisma.$disconnect(); });

await prisma.user.create({ data: { id: 'owner', email: 'owner@example.test', passwordHash: 'x' } });
await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
await prisma.organizationMembership.create({ data: { userId: 'owner', organizationId: 'org', role: 'OWNER' } });
await prisma.client.create({ data: { id: 'client', organizationId: 'org', name: 'Failures', reportingTimezone: 'UTC' } });
await prisma.metaConnection.create({ data: {
  organizationId: 'org', encryptedAccessToken: encryptSecret('meta-token'), name: 'Reader' } });
await prisma.integration.createMany({ data: [
  { id: 'shop', clientId: 'client', platform: 'shopify', sourceAccountId: 'failures.myshopify.com',
    sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'meta', clientId: 'client', platform: 'meta_ads', sourceAccountId: 'act_failures',
    sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'klaviyo', clientId: 'client', platform: 'klaviyo', sourceAccountId: 'KLV_FAIL',
    sourceTimezone: 'UTC', currency: 'USD' },
  { id: 'omnisend', clientId: 'client', platform: 'omnisend', sourceAccountId: 'omni-fail',
    sourceTimezone: 'UTC', currency: 'USD' },
] });
await prisma.shopifyCredential.create({ data: {
  integrationId: 'shop', encryptedAccessToken: encryptSecret('shpat_fail') } });
const KLAVIYO_KEY = 'pk_test_failures';
const OMNISEND_KEY = 'omni-failures';
await prisma.emailCredential.createMany({ data: [
  { integrationId: 'klaviyo', encryptedApiKey: encryptSecret(KLAVIYO_KEY), accountName: 'Klaviyo Fail' },
  { integrationId: 'omnisend', encryptedApiKey: encryptSecret(OMNISEND_KEY), accountName: 'Omnisend Fail' },
] });

const today = storeDate(Date.now(), 'UTC');
const dayOne = addDays(today, -2);
const dayTwo = addDays(today, -1);
const shop = await prisma.integration.findUniqueOrThrow({ where: { id: 'shop' } });
const meta = await prisma.integration.findUniqueOrThrow({ where: { id: 'meta' } });
const klaviyo = await prisma.integration.findUniqueOrThrow({ where: { id: 'klaviyo' } });
const omnisend = await prisma.integration.findUniqueOrThrow({ where: { id: 'omnisend' } });

const raw = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
after(() => raw.close());
/** Row counts and a digest of all metric and email rows, ignoring the write-time column. */
async function snapshot(tables: string[]) {
  const results = await raw.batch(tables.map(table => `SELECT * FROM "${table}"`), 'read');
  return Object.fromEntries(results.map(({ columns, rows }, index) => {
    const values = rows.map(row => JSON.stringify(columns
      .filter(column => column !== 'importedAt')
      .map(column => {
        const value = row[column];
        return value instanceof ArrayBuffer ? ['blob', Buffer.from(value).toString('base64')] : value === null ? null : [typeof value, String(value)];
      }))).sort();
    return [tables[index], { count: rows.length, digest: createHash('sha256').update(JSON.stringify(values)).digest('hex') }];
  }));
}
const TABLES = ['Metric', 'EmailActivity', 'BusinessHealthMetaSync', 'ShopifyOrder'];
async function assertNothingWritten<T>(before: Awaited<ReturnType<typeof snapshot>>, run: () => Promise<T>) {
  await run();
  const tables = Object.keys(before);
  const after = await snapshot(tables);
  for (const table of tables) {
    assert.equal(after[table]!.count, before[table]!.count, `${table} gained rows`);
    assert.equal(after[table]!.digest, before[table]!.digest, `${table} rows changed`);
  }
}

// ---- Shopify ----

type ShopifyResponder = (query: string, call: number) => Response | object;
function stubShopify(respond: ShopifyResponder) {
  let call = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'failures.myshopify.com');
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    const result = respond(query, call++);
    return result instanceof Response ? result : Response.json({ data: result });
  }) as typeof fetch;
}
const dailyRows = { data: undefined, shop: { currencyCode: 'USD' },
  sales: { parseErrors: [], tableData: { rows: [
    { day: dayOne, gross_sales: '100.00', discounts: '0.00', net_returns: '0.00', net_sales: '100.00', orders: '1', net_items_sold: '1' },
  ] } },
  traffic: { parseErrors: [], tableData: { rows: [{ day: dayOne, sessions: '10' }] } } };

test('a Shopify 5xx fails the sync with a clear message and stores nothing', async () => {
  const before = await snapshot(TABLES);
  stubShopify(() => new Response('upstream boom', { status: 500 }));
  await assert.rejects(syncShopifyDailyMetricsFor(shop, 2), (error: Error) => {
    assert.match(error.message, /^Shopify request failed with HTTP 500$/);
    // The response body is never echoed, so provider text cannot leak into logs.
    assert.doesNotMatch(error.message, /boom/);
    return true;
  });
  await assertNothingWritten(before, async () => {});

  // The connection is still usable: the same integration syncs once Shopify recovers.
  stubShopify(query => query.includes('DailyStats') ? dailyRows
    : { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } });
  const recovered = await syncShopifyDailyMetricsFor(shop, 2);
  assert.equal(recovered.daysSynced, 1);
  // Six sales columns plus sessions for the one closed day.
  assert.equal(await prisma.metric.count({ where: { integrationId: 'shop' } }), 7);
});

test('a Shopify GraphQL THROTTLED error fails the sync without writing any rows', async () => {
  await prisma.metric.deleteMany({ where: { integrationId: 'shop' } });
  const throttled = () => Response.json({ data: null, errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] });
  const before = await snapshot(TABLES);
  let attempts = 0;
  stubShopify(() => { attempts++; return throttled(); });
  // The daily and order syncs surface Shopify's own message; only the inventory scan waits out a
  // throttle on its cost budget, and this path does not retry.
  await assert.rejects(syncShopifyDailyMetricsFor(shop, 2), /Shopify query failed: Throttled/);
  assert.equal(attempts, 1);
  await assertNothingWritten(before, async () => {});

  attempts = 0;
  await assert.rejects(syncShopifyOrdersFor(shop, 7), /Shopify query failed: Throttled/);
  assert.equal(attempts, 1);
  await assertNothingWritten(before, async () => {});
});

test('a Shopify 429 with Retry-After is not retried for a plain request but leaves nothing behind', async () => {
  const before = await snapshot(TABLES);
  stubShopify(() => new Response('', { status: 429, headers: { 'Retry-After': '2' } }));
  await assert.rejects(syncShopifyDailyMetricsFor(shop, 2), /Shopify request failed with HTTP 429/);
  await assertNothingWritten(before, async () => {});
});

// ---- Meta ----

function stubMeta(respond: (call: number) => Response | object) {
  let call = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'graph.facebook.com');
    const result = respond(call++);
    return result instanceof Response ? result : Response.json(result);
  }) as typeof fetch;
}

test('a Meta 5xx fails the sync with a clear message and leaves the stored days alone', async () => {
  const before = await snapshot(['Metric', 'EmailActivity', 'ShopifyOrder']);
  stubMeta(() => new Response('{"error":{"message":"Internal"}}', { status: 500, headers: { 'content-type': 'application/json' } }));
  await assert.rejects(syncMetaInsightsFor(meta, 2, false), /Meta request failed: Internal/);
  await assertNothingWritten(before, async () => {});

  // The coverage snapshot records the failed run, so Business Health does not read the gap as zero.
  const coverage = await prisma.businessHealthMetaSync.findUniqueOrThrow({ where: { integrationId: 'meta' } });
  assert.equal(coverage.succeeded, false);
  assert.deepEqual(JSON.parse(JSON.stringify(coverage.days)), {});

  // Recovering stores the days and clears the failed flag.
  stubMeta(() => ({ data: [{ date_start: dayOne, account_currency: 'USD', spend: '10.00', impressions: '100', clicks: '5' }] }));
  assert.equal(await syncMetaInsightsFor(meta, 2, false), 3);
  assert.equal((await prisma.businessHealthMetaSync.findUniqueOrThrow({ where: { integrationId: 'meta' } })).succeeded, true);
});

test('a Meta gateway error with no JSON body still fails the sync without writing rows', async () => {
  await prisma.metric.deleteMany({ where: { integrationId: 'meta' } });
  await prisma.businessHealthMetaSync.deleteMany({ where: { integrationId: 'meta' } });
  const before = await snapshot(['Metric', 'EmailActivity', 'ShopifyOrder']);
  // A gateway often answers with an HTML or empty body. The sync must still fail rather than
  // import an empty day set; the message is whatever the body parse produced.
  stubMeta(() => new Response('', { status: 502 }));
  await assert.rejects(syncMetaInsightsFor(meta, 2, false));
  await assertNothingWritten(before, async () => {});
  assert.equal(await prisma.businessHealthMetaSync.findUniqueOrThrow({ where: { integrationId: 'meta' } }).then(row => row.succeeded), false);
  assert.equal(await prisma.metric.count({ where: { integrationId: 'meta' } }), 0);
});

// ---- Klaviyo ----

function stubKlaviyo(respond: (path: string, call: number) => Response | object) {
  let call = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'a.klaviyo.com');
    assert.equal(new Headers(init?.headers).get('revision'), KLAVIYO_REVISION);
    const result = respond(url.pathname, call++);
    return result instanceof Response ? result : Response.json(result);
  }) as typeof fetch;
}
const klaviyoAggregate = {
  data: { type: 'metric-aggregate', attributes: { dates: [localMidnightInstant(dayOne, 'UTC').replace('.000Z', '+00:00')],
    data: [{ dimensions: ['email'], measurements: { sum_value: [12.5], count: [1] } }] } },
};

test('a Klaviyo 429 honours Retry-After and completes; a lasting 429 fails with a rate-limit message', async () => {
  await prisma.metric.deleteMany({ where: { integrationId: 'klaviyo' } });
  // First report request is throttled with a zero-second wait, then succeeds.
  let throttled = true;
  stubKlaviyo(path => {
    if (path === '/api/metrics') return { data: [{ type: 'metric', id: 'PO', attributes: { name: 'Placed Order' } }] };
    if (path === '/api/metric-aggregates') return klaviyoAggregate;
    if (path === '/api/campaign-values-reports' || path === '/api/flow-values-reports') {
      if (path === '/api/campaign-values-reports' && throttled) {
        throttled = false;
        return new Response('{"errors":[{"detail":"Throttled"}]}', { status: 429, headers: { 'Retry-After': '0' } });
      }
      return { data: { attributes: { results: [] } } };
    }
    assert.fail('unexpected ' + path);
  });
  const result = await syncEmailReportsFor(klaviyo, 2);
  // Two daily totals for each of the two closed days.
  assert.equal(result.metricsImported, 4);
  assert.equal(result.days, 2);

  // A throttle that never clears fails the sync, names the status, and leaves the stored rows as they were.
  const before = await snapshot(TABLES);
  stubKlaviyo(path => {
    if (path === '/api/metrics') return { data: [{ type: 'metric', id: 'PO', attributes: { name: 'Placed Order' } }] };
    if (path === '/api/metric-aggregates') return klaviyoAggregate;
    return new Response('{"errors":[{"detail":"Throttled"}]}', { status: 429, headers: { 'Retry-After': '0' } });
  });
  await assert.rejects(syncEmailReportsFor(klaviyo, 2), (error: Error) => {
    assert.match(error.message, /Klaviyo POST \/api\/campaign-values-reports returned HTTP 429 \(rate limited\)/);
    assert.ok(!error.message.includes(KLAVIYO_KEY));
    return true;
  });
  await assertNothingWritten(before, async () => {});
});

test('a Klaviyo 5xx during the report read stores nothing and reports the status', async () => {
  const before = await snapshot(TABLES);
  stubKlaviyo(path => {
    if (path === '/api/metrics') return { data: [{ type: 'metric', id: 'PO', attributes: { name: 'Placed Order' } }] };
    if (path === '/api/metric-aggregates') return new Response('', { status: 500 });
    assert.fail('unexpected ' + path);
  });
  await assert.rejects(syncEmailReportsFor(klaviyo, 2), /Klaviyo POST \/api\/metric-aggregates returned HTTP 500$/);
  await assertNothingWritten(before, async () => {});
});

// ---- Omnisend ----

test('an Omnisend 429 is retried once and then fails without writing anything', async () => {
  await prisma.metric.deleteMany({ where: { integrationId: 'omnisend' } });
  const before = await snapshot(TABLES);
  let calls = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'api.omnisend.com');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Omnisend-API-Key ' + OMNISEND_KEY);
    calls++;
    return Response.json({ error: 'Too Many Requests' }, { status: 429, headers: { 'Retry-After': '0' } });
  }) as typeof fetch;
  await assert.rejects(syncEmailReportsFor(omnisend, 2), (error: Error) => {
    assert.match(error.message, /Omnisend POST \/api\/analytics\/reports returned HTTP 429 \(rate limited\)/);
    return true;
  });
  // One retry, so two requests, and no third.
  assert.equal(calls, 2);
  await assertNothingWritten(before, async () => {});

  // An Omnisend 5xx is not retried and leaves the stored rows alone too.
  calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return Response.json({ error: 'Server exploded' }, { status: 503 });
  }) as typeof fetch;
  await assert.rejects(syncEmailReportsFor(omnisend, 2), /Omnisend POST \/api\/analytics\/reports returned HTTP 503: Server exploded/);
  assert.equal(calls, 1);
  await assertNothingWritten(before, async () => {});
});

test('a provider 429 that asks for a wait longer than a minute fails at once instead of sleeping', async () => {
  const started = Date.now();
  globalThis.fetch = (async () => Response.json({ errors: [{ detail: 'Throttled' }] },
    { status: 429, headers: { 'Retry-After': '3600' } })) as typeof fetch;
  await assert.rejects(syncEmailReportsFor(klaviyo, 2), /returned HTTP 429 \(rate limited\)/);
  // No retry is attempted: the caller is told now rather than after an hour.
  assert.ok(Date.now() - started < 5_000);
});
