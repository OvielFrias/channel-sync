import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { createClient } from '@libsql/client';

if (process.env.NODE_ENV !== 'production') throw new Error('Production startup requires NODE_ENV=production');
// MCP_DEV_TOKEN was a fixed bearer token MCP/run.sh sent before Claude sign-in existed. Nothing reads it
// now; refusing it keeps a leftover setting, or a bypass brought back later, out of production.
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
// MCP sign-in (backend/docs/mcp-oauth-keys.md). Apollo MCP compares the issuer byte for byte, so it is a bare origin.
const issuer = process.env.MCP_ISSUER_URL;
if (issuer && (!URL.canParse(issuer) || new URL(issuer).protocol !== 'https:' || new URL(issuer).origin !== issuer)) {
  throw new Error('MCP_ISSUER_URL must be an HTTPS origin with no path or trailing slash, such as https://api.example.com');
}
const mcpUrl = process.env.MCP_PUBLIC_URL;
if (mcpUrl && (!URL.canParse(mcpUrl) || new URL(mcpUrl).protocol !== 'https:')) {
  throw new Error('MCP_PUBLIC_URL must be an HTTPS URL such as https://api.example.com/mcp');
}
// A key that fails to load would leave Claude unable to sign in, so stop here instead.
for (const [name, load, type] of [
  ['MCP_OAUTH_SIGNING_KEY', createPrivateKey, 'pkcs8'], ['MCP_OAUTH_PREVIOUS_PUBLIC_KEY', createPublicKey, 'spki'],
]) {
  const value = process.env[name]?.trim();
  if (!value) continue;
  let key;
  // A private key may also be PKCS1 DER, which `openssl genpkey -outform DER` writes for RSA on OpenSSL 3.0.
  const der = Buffer.from(value, 'base64');
  for (const t of type === 'pkcs8' ? ['pkcs8', 'pkcs1'] : [type]) {
    try { key = load({ key: der, format: 'der', type: t }); break; } catch { key = undefined; }
  }
  if (key?.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) {
    throw new Error(`${name} must be a base64 ${type.toUpperCase()} DER RSA key of at least 2048 bits`);
  }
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
