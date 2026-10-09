import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';

if (process.env.NODE_ENV !== 'production') throw new Error('Production startup requires NODE_ENV=production');
if (Buffer.byteLength(process.env.JWT_SECRET ?? '') < 32) throw new Error('JWT_SECRET must be at least 32 random bytes');
if (Buffer.from(process.env.CREDENTIAL_ENCRYPTION_KEY ?? '', 'base64').length !== 32) {
  throw new Error('CREDENTIAL_ENCRYPTION_KEY must be 32 random bytes, base64-encoded');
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
