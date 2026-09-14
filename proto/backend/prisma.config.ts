import 'dotenv/config';
import path from 'node:path';
import { defineConfig } from 'prisma/config';

function dbUrl(): string {
  const raw = process.env.DATABASE_URL ?? 'file:./prisma/dev.db';
  if (!raw.startsWith('file:')) return raw;
  const p = raw.slice(5);
  if (p.startsWith('/') || p === ':memory:') return raw;
  return `file:${path.resolve(process.cwd(), p)}`;
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: dbUrl(),
  },
});
