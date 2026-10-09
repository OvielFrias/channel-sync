import 'dotenv/config';
import path from 'node:path';
import { defineConfig } from 'prisma/config';

function dbUrl(): string {
  const raw = process.env.DATABASE_URL ?? 'file:./dev.db';
  if (!raw.startsWith('file:')) return raw;
  let p = raw.slice('file:'.length);
  if (p.startsWith('//')) p = p.slice(2);
  if (p === ':memory:') return raw;
  if (!path.isAbsolute(p)) {
    p = path.resolve(import.meta.dirname, 'prisma', p);
  }
  return `file://${p}`;
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: dbUrl(),
  },
});
