import { GraphQLError } from 'graphql';
import type { Prisma } from '../generated/client.js';
import { prisma } from './prisma.js';
import type { Context } from './context.js';

export function badInput(message: string): never {
  throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

export function boundedText(value: string, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    return badInput(field + ' must be nonempty and at most ' + max + ' characters');
  }
  return value.trim();
}

export function timezone(value: string): string {
  boundedText(value, 'timezone', 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(); }
  catch { return badInput('Invalid IANA timezone'); }
  return value;
}

export const platforms = ['shopify', 'meta_ads'] as const;
export function platform(value: string): string {
  if (!platforms.includes(value as typeof platforms[number])) return badInput('Unsupported platform');
  return value;
}

// Resolve authority on every operation, not from stale JWT role claims.
export async function actor(ctx: Context, db: Prisma.TransactionClient = prisma) {
  const user = ctx.userId
    ? await db.user.findUnique({ where: { id: ctx.userId }, select: { id: true, role: true } })
    : null;
  if (!user || !['USER', 'ADMIN'].includes(user.role)) {
    throw new GraphQLError('Unauthorized', { extensions: { code: 'UNAUTHENTICATED' } });
  }
  return user;
}

export async function admin(ctx: Context, db: Prisma.TransactionClient = prisma) {
  const user = await actor(ctx, db);
  if (user.role !== 'ADMIN') {
    throw new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN' } });
  }
  return user;
}

export function clientScope(user: Awaited<ReturnType<typeof actor>>): Prisma.ClientWhereInput {
  return user.role === 'ADMIN' ? {} : { memberships: { some: { userId: user.id } } };
}

export function forbidden(): never {
  throw new GraphQLError('Client or resource unavailable', { extensions: { code: 'FORBIDDEN' } });
}
