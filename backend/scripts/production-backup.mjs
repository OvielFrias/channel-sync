import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createClient } from '@libsql/client';

if (!process.argv[2]) throw new Error('Usage: node scripts/production-backup.mjs <new-backup-file>');
process.umask(0o077);
const destination = path.resolve(process.argv[2]);
await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
const db = createClient({ url: process.env.DATABASE_URL });
try {
  // SQLite snapshots committed WAL data; VACUUM INTO refuses a nonempty target.
  await db.execute({ sql: 'VACUUM INTO ?', args: [destination] });
} finally { db.close(); }
console.log('Database backup created.');
