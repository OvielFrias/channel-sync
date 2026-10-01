import 'dotenv/config';
import path from 'node:path';
import { PrismaClient } from '../generated/client.js';
import { PrismaLibSQL } from '@prisma/adapter-libsql';

function resolveDbUrl(raw: string | undefined): string {
  const fallback = 'file:./prisma/dev.db';
  const v = raw ?? fallback;
  if (!v.startsWith('file:')) return v;
  const p = v.slice(5);
  if (p.startsWith('/') || p.startsWith(':memory:')) return v;
  return `file:${path.resolve(process.cwd(), p)}`;
}

const adapter = new PrismaLibSQL({
  url: resolveDbUrl(process.env.DATABASE_URL),
  // Scaled metric values may exceed JavaScript's safe integer range.
  intMode: 'bigint',
});

export const prisma = new PrismaClient({ adapter });
