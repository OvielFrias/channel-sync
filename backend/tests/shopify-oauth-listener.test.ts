import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createClient } from '@libsql/client';

const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'shopify-oauth-listener.db').replaceAll('\\', '/');
process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.API_PUBLIC_URL = 'https://api.example.test';
process.env.FRONTEND_ORIGIN = 'https://app.example.test';
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { createShopifyOAuthServer } = await import('../src/shopify-oauth-server.js');

const server = createShopifyOAuthServer();
let port = 0;

before(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
});

// fetch() normalises the target, so these have to go over a raw socket.
function rawRequest(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error(`timed out waiting for a response to ${target}`));
    });
    socket.on('connect', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
    socket.on('data', chunk => { data += chunk; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

test('malformed request targets get a 400 and do not take the process down', async () => {
  for (const target of ['//', '///', '//[/../shopify/health', 'http://[/meta/callback']) {
    assert.match(await rawRequest(target), /^HTTP\/1\.1 400 /, target);
  }
  const health = await fetch(`http://127.0.0.1:${port}/shopify/health`);
  assert.equal(health.status, 200);
});
