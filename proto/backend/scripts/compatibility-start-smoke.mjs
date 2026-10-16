import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
const tempRoot = path.resolve(tmpdir());
const folder = mkdtempSync(path.join(tempRoot, 'channelsync-compatibility-'));
let child;
try {
  const db = path.join(folder, 'smoke.db');
  writeFileSync(db, '');
  const env = { ...process.env, DATABASE_URL: 'file:' + db.replaceAll('\\', '/'), JWT_SECRET: 'compatibility-smoke-only', PORT: '0' };
  const migration = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env, stdio: 'inherit' });
  if (migration.status !== 0) throw new Error('Smoke migration failed');
  const pkg = JSON.parse(await (await import('node:fs/promises')).readFile('package.json', 'utf8'));
  if (pkg.scripts.start !== 'node dist/src/index.js') throw new Error('Unexpected npm start target');
  child = spawn(process.execPath, ['dist/src/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', data => process.stderr.write(data));
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 60000);
    let output = '';
    child.stdout.on('data', data => {
      output += data; process.stdout.write(data);
      const match = output.match(/API ready at (http:\/\/\S+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('exit', code => { clearTimeout(timeout); reject(new Error('Server exited: ' + code)); });
  });
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '{ __schema { queryType { fields { name } } } }' }), signal: AbortSignal.timeout(10000) });
  const result = await response.json();
  const fields = result.data?.__schema.queryType.fields.map(field => field.name) ?? [];
  if (result.errors || !['metaAdsInsights', 'clients', 'integrations', 'metrics'].every(name => fields.includes(name))) throw new Error('Combined queries missing from compiled server');
  console.log('PASS: compiled npm start target serves both PRs over HTTP');
} finally {
  if (child && child.exitCode === null) {
    const stopped = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await stopped;
  }
  const relative = path.relative(tempRoot, path.resolve(folder));
  if (!relative.startsWith('channelsync-compatibility-') || relative.includes(path.sep) || path.isAbsolute(relative)) throw new Error('Unexpected cleanup path');
  rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}