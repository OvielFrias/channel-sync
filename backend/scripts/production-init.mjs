import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';

if (process.env.NODE_ENV !== 'production') throw new Error('Production startup requires NODE_ENV=production');
// MCP/run.sh sends MCP_DEV_TOKEN as a fixed bearer token; that bypass must never reach production.
if (process.env.MCP_DEV_TOKEN) throw new Error('MCP_DEV_TOKEN is a local development bypass and must not be set in production');
if (Buffer.byteLength(process.env.JWT_SECRET ?? '') < 32) throw new Error('JWT_SECRET must be at least 32 random bytes');
if (Buffer.from(process.env.CREDENTIAL_ENCRYPTION_KEY ?? '', 'base64').length !== 32) {
  throw new Error('CREDENTIAL_ENCRYPTION_KEY must be 32 random bytes, base64-encoded');
}
// Both are bare origins: OAuth redirect URIs and CORS are built from them. Meta only accepts HTTPS redirect URIs.
const apiUrl = process.env.API_PUBLIC_URL || process.env.SHOPIFY_OAUTH_PUBLIC_URL;
if (apiUrl && (!URL.canParse(apiUrl) || new URL(apiUrl).protocol !== 'https:' || new URL(apiUrl).pathname !== '/')) {
  throw new Error('API_PUBLIC_URL must be an HTTPS origin such as https://api.example.com (no path)');
}
const webOrigin = process.env.FRONTEND_ORIGIN;
if (webOrigin && (!URL.canParse(webOrigin) || new URL(webOrigin).origin !== webOrigin.replace(/\/+$/, ''))) {
  throw new Error('FRONTEND_ORIGIN must be an origin such as https://app.example.com (no path)');
}
const url = process.env.DATABASE_URL ?? '';
if (!url.startsWith('file:') || !path.isAbsolute(url.slice(5))) {
  throw new Error('Production DATABASE_URL must be an absolute SQLite file path');
}
const database = url.slice(5);
await mkdir(path.dirname(database), { recursive: true, mode: 0o700 });
try { await writeFile(database, '', { flag: 'wx', mode: 0o600 }); }
catch (error) { if (error.code !== 'EEXIST') throw error; }
const db = createClient({ url });
try {
  const result = await db.execute('PRAGMA journal_mode=WAL');
  if (result.rows[0]?.journal_mode !== 'wal') throw new Error('SQLite WAL could not be enabled');
} finally { db.close(); }
console.log('Production database ready (WAL enabled).');
