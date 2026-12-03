import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Prepares the SQLite database the suite runs against: migrations, the demo
// seed, and the large performance dataset. Runs before the backend starts, so
// the server never has to migrate or seed while serving requests.
//
// Fresh by default. Set E2E_REUSE_DB=1 to keep an existing database between
// local runs (CI always starts clean).

const { backendDir, dbFile, tmpDir, backendEnv, networkGuard, blockedOutboundLog } = await import('../support/env.mjs');

const reuse = process.env.E2E_REUSE_DB === '1';
if (reuse && existsSync(dbFile)) {
  console.log(`[e2e] Reusing ${path.relative(process.cwd(), dbFile)} (E2E_REUSE_DB=1)`);
  process.exit(0);
}
if (!reuse) rmSync(dbFile, { force: true });
// A previous run's blocked-request log must not fail this one.
rmSync(blockedOutboundLog, { force: true });
mkdirSync(tmpDir, { recursive: true });

const env = backendEnv();

function runOnce(label, args) {
  console.log(`[e2e] ${label}`);
  const result = spawnSync(process.execPath, args, { cwd: backendDir, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** The demo seed imports every order in one transaction; a slow machine can hit its 15s limit. */
function runWithRetries(label, args, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (runOnce(attempt === 1 ? label : `${label} (attempt ${attempt})`, args) === 0) return;
  }
  throw new Error(`${label} failed after ${attempts} attempts`);
}

runOnce('Applying migrations (prisma migrate deploy)', ['node_modules/prisma/build/index.js', 'migrate', 'deploy']);
// Idempotent: every write is an upsert or a replace of that client's metric rows.
runWithRetries('Seeding the demo environment', [
  '--import', pathToFileURL(networkGuard).href,
  '--import', 'tsx',
  'scripts/seed-demo.ts',
]);
runOnce('Seeding the performance dataset (52 clients x 90 days)', [
  '--import', 'tsx',
  path.resolve(import.meta.dirname, 'seed-perf.ts'),
]);
runOnce('Seeding the sync fixture (one ad account with a placeholder token)', [
  '--import', 'tsx',
  path.resolve(import.meta.dirname, 'seed-sync.mjs'),
]);

console.log(`[e2e] Database ready at ${dbFile}`);
