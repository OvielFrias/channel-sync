import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tempRoot = path.resolve(tmpdir());
const folder = mkdtempSync(path.join(tempRoot, 'channelsync-issue5-'));
try {
  // Exercise the normal deployment command on a fresh database as well as
  // the existing-data upgrade fixture in the integration suite.
  writeFileSync(path.join(folder, 'fresh.db'), '');
  const migration = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    stdio: 'inherit', env: { ...process.env, DATABASE_URL: 'file:' + path.join(folder, 'fresh.db').replaceAll('\\', '/') },
  });
  if (migration.error) throw migration.error;
  if (migration.status !== 0) throw new Error('Migration deploy failed');
  // Keep tests contributed by connector branches in the same test command.
  const connectorTests = readdirSync('src/services').filter(name => name.endsWith('.test.ts'))
    .map(name => 'src/services/' + name);
  const integrationTests = readdirSync('tests').filter(name => name.endsWith('.test.ts'))
    .map(name => 'tests/' + name);
  // SYNC_SCHEDULE=off keeps background first syncs out of tests that connect accounts;
  // the tests that cover first syncs turn them back on.
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...integrationTests, ...connectorTests], {
    stdio: 'inherit', env: { ...process.env, SYNC_SCHEDULE: 'off', ALLOW_DEMO_SEED: 'true', CHANNELSYNC_TEST_DIR: folder, DATABASE_URL: 'file:' + path.join(folder, 'fresh.db').replaceAll('\\', '/'), JWT_SECRET: 'test-only-secret-not-for-production' },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  // Clean only the exact directory we created, after SQLite's child process exits.
  const relative = path.relative(tempRoot, path.resolve(folder));
  if (!relative.startsWith('channelsync-issue5-') || relative.includes(path.sep) || path.isAbsolute(relative)) {
    throw new Error('Unexpected test cleanup path');
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
