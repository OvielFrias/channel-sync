/**
 * Backend performance and stress check for the GraphQL read paths the dashboard uses.
 *
 * Creates a temporary SQLite database, applies every migration the way scripts/test.mjs does, seeds
 * tiers of clients (10, 100 and 500 by default) with 90 days of daily metrics across Shopify, Meta
 * and email, plus alert rows, then times the main queries through the real Apollo server with an
 * admin context. Each query is warmed up and then measured over ~20 runs; p50 and p95 are reported
 * per tier and compared with a budget.
 *
 *   npm run test:perf
 *   PERF_TIERS=10,50 PERF_RUNS=10 PERF_JSON=/tmp/perf.json npm run test:perf
 *
 * Environment:
 *   PERF_TIERS        comma-separated client counts (default 10,100,500)
 *   PERF_RUNS         measured runs per query per tier (default 20)
 *   PERF_WARMUP       warm-up runs per query per tier (default 3)
 *   PERF_DAYS         days of daily metrics per client (default 90)
 *   PERF_JSON         path to write the results JSON (default: nothing is written)
 *   PERF_BUDGET_SCALE multiplier on every budget; below 1 tightens, above 1 loosens (default 1)
 *   PERF_KEEP         keep the temporary database instead of deleting it
 *
 * The budgets are deliberately generous: they exist to catch an order-of-magnitude regression (an
 * accidental N+1 or a lost index) on a shared CI runner, not to police milliseconds. Measurements
 * are also compared with the previous tier, so a superlinear jump fails even while it is inside the
 * absolute budget.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ApolloServer } from '@apollo/server';
import type { Context } from '../src/context.js';

interface TierResult {
  tier: number;
  clients: number;
  rows: number;
  seedMs: number;
  queries: Array<{ name: string; p50: number; p95: number; max: number; budgetMs: number; runs: number }>;
}

const tiers = (process.env.PERF_TIERS ?? '10,100,500')
  .split(',').map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value > 0);
const RUNS = Number(process.env.PERF_RUNS ?? 20);
const WARMUP = Number(process.env.PERF_WARMUP ?? 3);
const DAYS = Number(process.env.PERF_DAYS ?? 90);
const BUDGET_SCALE = Number(process.env.PERF_BUDGET_SCALE ?? 1);
const jsonPath = process.env.PERF_JSON;
const keepDatabase = process.env.PERF_KEEP === 'yes';

assert.ok(tiers.length > 0, 'PERF_TIERS must name at least one positive client count');
assert.ok(Number.isInteger(RUNS) && RUNS >= 3, 'PERF_RUNS must be an integer of at least 3');
assert.ok(Number.isInteger(WARMUP) && WARMUP >= 0, 'PERF_WARMUP must be a non-negative integer');
assert.ok(Number.isInteger(DAYS) && DAYS >= 1 && DAYS <= 366, 'PERF_DAYS must be 1..366');
assert.ok(Number.isFinite(BUDGET_SCALE) && BUDGET_SCALE > 0, 'PERF_BUDGET_SCALE must be positive');

/**
 * Per-query p95 budgets in milliseconds at the largest tier, before PERF_BUDGET_SCALE. They are
 * calibrated on a small CI runner for the 500-client tier with roughly a million metric rows; the
 * smaller tiers use a fraction of the budget because they do far less work.
 */
const BUDGETS: Record<string, { base: number; largest: number }> = {
  // The dashboard's first paint: every visible client summarised over 30 days. This is the slow
  // path, and the budget is set from measurement rather than from what it should cost: the query
  // loads every stored Meta and Shopify row in the 60-day comparison window (about 150k rows at
  // 500 clients) and the libsql adapter spends roughly 20-30 microseconds turning each row into an
  // object, so the floor is several seconds before our own code runs. The budget is generous enough
  // for a slow CI runner while still failing on a real regression, and the tier-to-tier check below
  // still catches per-client round trips. docs/testing/performance.md records the measurements.
  clientsOverview: { base: 1200, largest: 25_000 },
  // The overview's alert cards: unresolved alerts across the whole portfolio.
  stockAlerts: { base: 150, largest: 600 },
  notifications: { base: 150, largest: 600 },
  // One client's detail tab.
  clientOverview: { base: 250, largest: 800 },
  clientOverviewYear: { base: 300, largest: 1500 },
  // Supporting reads on the client page.
  clients: { base: 120, largest: 300 },
  integrations: { base: 120, largest: 300 },
  // A windowed portfolio read and the per-day channel read.
  metaDailyStats: { base: 120, largest: 500 },
  shopifyDailyStats: { base: 120, largest: 500 },
};
/** Budget for a tier, interpolated between the base and largest tiers on a log scale. */
function budgetFor(name: string, tier: number, largestTier: number) {
  const { base, largest } = BUDGETS[name]!;
  if (largestTier <= tiers[0]!) return largest;
  const progress = Math.log(Math.max(tier, 1) / Math.max(tiers[0]!, 1)) / Math.log(largestTier / Math.max(tiers[0]!, 1));
  const interpolated = base + (largest - base) * Math.max(0, Math.min(1, progress));
  return Math.round(interpolated * BUDGET_SCALE);
}

async function main() {
  const folder = mkdtempSync(path.join(tmpdir(), 'channelsync-perf-'));
  const databaseFile = path.join(folder, 'perf.db');
  writeFileSync(databaseFile, '');
  const databaseUrl = 'file:' + databaseFile.replaceAll('\\', '/');

  // The same deployment command the test runner and the server use.
  const migration = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    stdio: 'inherit', env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  if (migration.error) throw migration.error;
  assert.equal(migration.status, 0, 'Migration deploy failed');

  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    JWT_SECRET: 'perf-only-secret-not-for-production',
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64'),
    SYNC_SCHEDULE: 'off',
    ALLOW_DEMO_SEED: 'false',
    NODE_ENV: 'test',
  });
  const { prisma } = await import('../src/prisma.js');
  const { typeDefs } = await import('../src/schema.js');
  const { resolvers } = await import('../src/resolvers.js');
  const { signAccessToken } = await import('../src/auth.js');
  const { userIdFromAuthHeader } = await import('../src/context.js');
  const { seedPerfData } = await import('./perf-seed.js');

  const server = new ApolloServer<Context>({ typeDefs, resolvers });
  await server.start();
  const adminToken = signAccessToken('perf-admin');
  const results: TierResult[] = [];
  const failures: string[] = [];

  try {
    const largestTier = Math.max(...tiers);
    for (const tier of tiers) {
      // Each tier is a clean database so a smaller tier never measures rows left by a larger one.
      await prisma.$executeRawUnsafe('PRAGMA foreign_keys = OFF');
      for (const table of await tables(prisma)) await prisma.$executeRawUnsafe(`DELETE FROM "${table}"`);
      await prisma.$executeRawUnsafe('PRAGMA foreign_keys = ON');
      const seedStarted = Date.now();
      const { metricRows, ids } = await seedPerfData(prisma, { clients: tier, days: DAYS, adminId: 'perf-admin' });
      const seedMs = Date.now() - seedStarted;
      console.log(`\nSeeded ${tier} clients (${metricRows.toLocaleString()} metric rows) in ${(seedMs / 1000).toFixed(1)}s`);

      const queries = buildQueries(tier, ids);
      const measured: TierResult['queries'] = [];
      for (const query of queries) {
        const timings = await measure(async () => {
          const response = await server.executeOperation({ query: query.query, variables: query.variables }, {
            contextValue: { userId: userIdFromAuthHeader('Bearer ' + adminToken) },
          });
          assert.equal(response.body.kind, 'single');
          if (response.body.kind !== 'single') throw new Error('Expected a single GraphQL response');
          const result = response.body.singleResult;
          // A budget only means something if the query actually answered with data.
          assert.equal(result.errors, undefined, `${query.name} failed: ${JSON.stringify(result.errors?.[0]?.message)}`);
          query.check?.(result.data as Record<string, any>);
        }, WARMUP, RUNS);
        const budgetMs = budgetFor(query.name, tier, largestTier);
        measured.push({ name: query.name, ...timings, budgetMs, runs: RUNS });
        const state = timings.p95 > budgetMs ? 'OVER BUDGET' : 'ok';
        console.log(`  ${query.name.padEnd(20)} p50 ${fmt(timings.p50)}  p95 ${fmt(timings.p95)}  max ${fmt(timings.max)}  budget ${budgetMs}ms  ${state}`);
        if (timings.p95 > budgetMs) failures.push(`${query.name} at ${tier} clients: p95 ${fmt(timings.p95)} exceeds ${budgetMs}ms`);
      }
      results.push({ tier, clients: tier, rows: metricRows, seedMs, queries: measured });
    }

    // A superlinear jump between tiers points at an N+1 even when each tier is inside its budget.
    for (let i = 1; i < results.length; i++) {
      const previous = results[i - 1]!;
      const current = results[i]!;
      const growth = current.clients / previous.clients;
      for (const query of current.queries) {
        const before = previous.queries.find(candidate => candidate.name === query.name);
        if (!before || before.p95 < 5) continue;
        const factor = query.p95 / before.p95;
        // Allow generous headroom over linear growth, plus a fixed slack for timer noise.
        const allowed = growth * 2.5 + 2;
        if (factor > allowed) {
          failures.push(`${query.name} p95 grew ${factor.toFixed(1)}x for ${growth}x the clients `
            + `(${previous.clients} -> ${current.clients}), which suggests a per-client round trip`);
        }
      }
    }

    printTable(results);
    if (jsonPath) {
      writeFileSync(jsonPath, JSON.stringify({
        generatedAt: new Date().toISOString(), days: DAYS, runs: RUNS, warmup: WARMUP,
        budgets: BUDGETS, budgetScale: BUDGET_SCALE, tiers: results,
      }, null, 2) + '\n');
      console.log(`\nWrote ${jsonPath}`);
    }
    if (failures.length) {
      console.error('\nPerformance budget failures:');
      for (const failure of failures) console.error('  - ' + failure);
      process.exitCode = 1;
    } else {
      console.log('\nAll performance budgets met.');
    }
  } finally {
    await server.stop();
    await prisma.$disconnect();
    if (!keepDatabase) {
      const relative = path.relative(path.resolve(tmpdir()), path.resolve(folder));
      if (relative.startsWith('channelsync-perf-') && !relative.includes(path.sep) && !path.isAbsolute(relative)) {
        rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      }
    } else {
      console.log(`Kept the temporary database in ${folder}`);
    }
  }
}

/** Every application table, from the schema the migrations just built. */
async function tables(prisma: { $queryRawUnsafe: (sql: string) => Promise<unknown> }) {
  const rows = await prisma.$queryRawUnsafe(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name") as { name: string }[];
  return rows.map(row => row.name);
}

/** Runs a query WARMUP times without recording, then RUNS times, and returns the summary. */
async function measure(run: () => Promise<void>, warmup: number, runs: number) {
  for (let i = 0; i < warmup; i++) await run();
  const timings: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    await run();
    timings.push(performance.now() - started);
  }
  timings.sort((a, b) => a - b);
  const at = (quantile: number) => timings[Math.min(timings.length - 1, Math.floor(quantile * timings.length))]!;
  return {
    p50: Math.round(at(0.5) * 100) / 100,
    p95: Math.round(at(0.95) * 100) / 100,
    max: Math.round(timings[timings.length - 1]! * 100) / 100,
  };
}

const fmt = (value: number) => `${value.toFixed(1)}ms`;

/**
 * The dashboard's reads, with the same selections the frontend requests. A range inside the seeded
 * days keeps the query on stored rows; the year range exercises the long-window path.
 */
function buildQueries(tier: number, ids: { lastClientId: string; lastShopifyId: string; lastMetaId: string }) {
  // The seeded window ends yesterday, so these are always inside it.
  const to = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const yearFrom = new Date(Date.now() - 360 * 86_400_000).toISOString().slice(0, 10);

  const totals = `totals { spend revenue orders metaRevenue metaConversions impressions clicks sessions
    mer blendedCpa aov metaRoas ctr cpm conversionRate }
    previousTotals { spend revenue orders metaRevenue metaConversions impressions clicks sessions
    mer blendedCpa aov metaRoas ctr cpm conversionRate }`;

  return [
    {
      name: 'clients',
      query: `query { clients { id organizationId name reportingTimezone openAlertCount } }`,
      variables: {},
      // clients answers one page of at most 100 by default.
      check: (data: Record<string, any>) => assert.equal(data.clients.length, Math.min(100, tier)),
    },
    {
      name: 'clientsOverview',
      query: `query($from: String!, $to: String!) {
        clientsOverview(from: $from, to: $to) { clientId currency mixedCurrency isMock hasShopify hasMeta lastDataAt ${totals} }
      }`,
      variables: { from, to },
      // clientsOverview also pages at 500 clients (see the note in the report).
      check: (data: Record<string, any>) => assert.equal(data.clientsOverview.length, Math.min(500, tier)),
    },
    {
      name: 'stockAlerts',
      query: `query { stockAlerts { id clientId clientName title message severity subjectKey currentValue
        thresholdValue valueScale thresholdOperator sourceAt createdAt resolvedAt } }`,
      variables: {},
      check: (data: Record<string, any>) => assert.ok(data.stockAlerts.length > 0, 'the seeded alerts are listed'),
    },
    {
      name: 'notifications',
      query: `query($first: Int) { notifications(first: $first) { edges { cursor node { id clientId clientName
        severity title message metricType metricKey subjectKey currentValue previousValue thresholdValue valueScale
        currency thresholdOperator sourceAt createdAt resolvedAt read readAt dismissed destination { clientId path } } }
        pageInfo { hasNextPage endCursor } } notificationUnreadCount }`,
      variables: { first: 50 },
      // Two alerts per client; a small tier fills less than one page.
      check: (data: Record<string, any>) => assert.equal(data.notifications.edges.length, Math.min(50, tier * 2)),
    },
    {
      name: 'clientOverview',
      query: `query($clientId: ID!, $from: String!, $to: String!) {
        clientOverview(clientId: $clientId, from: $from, to: $to) {
          clientId currency mixedCurrency isMock hasShopify hasMeta hasEmail
          days { date spend revenue orders metaRevenue metaConversions impressions clicks sessions
            emailRevenue emailOrders emailSends }
          emailCampaigns { date name activityId }
          ${totals}
          channels { integrationId platform sourceAccountId spend revenue orders lastDataAt }
        }
      }`,
      variables: { clientId: ids.lastClientId, from, to },
      check: (data: Record<string, any>) => assert.equal(data.clientOverview.clientId, ids.lastClientId),
    },
    {
      name: 'clientOverviewYear',
      query: `query($clientId: ID!, $from: String!, $to: String!) {
        clientOverview(clientId: $clientId, from: $from, to: $to) { clientId ${totals} }
      }`,
      variables: { clientId: ids.lastClientId, from: yearFrom, to },
      check: (data: Record<string, any>) => assert.equal(data.clientOverview.clientId, ids.lastClientId),
    },
    {
      name: 'integrations',
      query: `query($clientId: ID!) { integrations(clientId: $clientId) { id clientId platform sourceAccountId
        sourceTimezone enabled connectionStatus installUrl accountName } }`,
      variables: { clientId: ids.lastClientId },
      check: (data: Record<string, any>) => assert.ok(data.integrations.length >= 3),
    },
    {
      name: 'metaDailyStats',
      query: `query($integrationId: ID!, $from: String!, $to: String!) {
        metaDailyStats(integrationId: $integrationId, from: $from, to: $to) { day currency isPartial spend
          conversions conversionValue roas cpa ctr cpm }
      }`,
      variables: { integrationId: ids.lastMetaId, from, to },
      check: (data: Record<string, any>) => assert.ok(data.metaDailyStats.length > 0),
    },
    {
      name: 'shopifyDailyStats',
      query: `query($integrationId: ID!, $from: String!, $to: String!) {
        shopifyDailyStats(integrationId: $integrationId, from: $from, to: $to) { day currency grossSales
          discounts returns netSales orders unitsSold sessions aov cvr }
      }`,
      variables: { integrationId: ids.lastShopifyId, from, to },
      check: (data: Record<string, any>) => assert.ok(data.shopifyDailyStats.length > 0),
    },
  ];
}

function printTable(results: TierResult[]) {
  const names = results[0]?.queries.map(query => query.name) ?? [];
  const columns = results.flatMap(result => [`${result.clients} p50`, `${result.clients} p95`]);
  const width = Math.max(20, ...columns.map(column => column.length));
  const header = 'query'.padEnd(20) + columns.map(column => column.padStart(width)).join('') + '  budget';
  console.log('\nResults (milliseconds)');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const name of names) {
    const cells = results.map(result => result.queries.find(query => query.name === name)!);
    const line = name.padEnd(20) + cells.map(cell => `${fmt(cell.p50)} / ${fmt(cell.p95)}`.padStart(width)).join('');
    console.log(line + `  <= ${cells[0]!.budgetMs}ms`);
  }
  console.log('\nEach column pair is p50 / p95 for that client tier.');
}

function readPreviousReport() {
  if (!jsonPath) return null;
  try { return JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown; } catch { return null; }
}
void readPreviousReport;

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
