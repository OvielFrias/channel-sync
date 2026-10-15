import 'dotenv/config';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '../generated/client.js';
import { PrismaLibSQL } from '@prisma/adapter-libsql';

function resolveDbUrl(raw: string | undefined): string {
  const fallback = 'file:./dev.db';
  const v = raw ?? fallback;
  if (!v.startsWith('file:')) return v;
  let p = v.slice('file:'.length);
  if (p.startsWith('//')) p = p.slice(2);
  if (p.startsWith(':memory:')) return v;
  if (!path.isAbsolute(p)) {
    // Prisma CLI resolves SQLite file: URLs relative to the schema directory.
    p = path.resolve(import.meta.dirname, '../prisma', p);
  }
  return pathToFileURL(p).href;
}

const adapter = new PrismaLibSQL({
  url: resolveDbUrl(process.env.DATABASE_URL),
  // Scaled metric values may exceed JavaScript's safe integer range.
  intMode: 'bigint',
});

export const prisma = new PrismaClient({ adapter });
