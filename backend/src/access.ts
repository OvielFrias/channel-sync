import { GraphQLError } from 'graphql';
import type { Prisma } from '../generated/client.js';
import { prisma } from './prisma.js';
import type { Context } from './context.js';

export const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

// Inclusive YYYY-MM-DD day range for stored daily stats, at most 366 days apart.
export function dayRange(from: string, to: string): void {
  const fromMs = Date.parse(from + 'T00:00:00Z');
  const toMs = Date.parse(to + 'T00:00:00Z');
  const isDate = (text: string, ms: number) =>
    /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
  if (!isDate(from, fromMs) || !isDate(to, toMs) || fromMs > toMs || toMs - fromMs > 366 * 86_400_000) {
    badInput('from and to must be YYYY-MM-DD dates, from <= to, at most 366 days apart');
  }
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
  return { OR: [
    managedClientScope(user),
    {
      organization: { memberships: { some: { userId: user.id, role: 'ANALYST' } } },
      memberships: { some: { userId: user.id } },
    },
  ] };
}

// Platform ADMIN is an operator role, never an implicit cross-organization grant.
export function managedClientScope(user: Awaited<ReturnType<typeof actor>>): Prisma.ClientWhereInput {
  return { organization: { memberships: { some: { userId: user.id, role: { in: ['OWNER', 'ADMIN'] } } } } };
}

export async function managedClient(ctx: Context, clientId: string, db: Prisma.TransactionClient = prisma) {
  const user = await actor(ctx, db);
  const client = await db.client.findFirst({
    where: { id: clientId, ...managedClientScope(user) }, select: { id: true, organizationId: true },
  });
  if (!client) return forbidden();
  return client;
}

export async function managedOrganization(ctx: Context, organizationId?: string, db: Prisma.TransactionClient = prisma) {
  const user = await actor(ctx, db);
  const memberships = await db.organizationMembership.findMany({
    where: { userId: user.id, role: { in: ['OWNER', 'ADMIN'] }, ...(organizationId ? { organizationId } : {}) },
    select: { organizationId: true, role: true }, take: 2,
  });
  if (!memberships.length) return forbidden();
  // Keep single-organization callers working, but never guess between organizations.
  if (memberships.length > 1) return badInput('organizationId is required when managing multiple organizations');
  return { id: memberships[0].organizationId, role: memberships[0].role };
}

// Client reads cover one organization at a time. Naming an organization requires
// membership in it; omitting it works only for a member of exactly one organization.
export async function organizationClientScope(
  user: Awaited<ReturnType<typeof actor>>, organizationId?: string, db: Prisma.TransactionClient = prisma,
): Promise<Prisma.ClientWhereInput> {
  const memberships = await db.organizationMembership.findMany({
    where: { userId: user.id, ...(organizationId ? { organizationId } : {}) },
    select: { organizationId: true }, take: 2,
  });
  if (!memberships.length) return organizationId ? forbidden() : { id: { in: [] } };
  if (memberships.length > 1) return badInput('organizationId is required when you belong to multiple organizations');
  return { AND: [clientScope(user), { organizationId: memberships[0].organizationId }] };
}

export function forbidden(): never {
  throw new GraphQLError('Client or resource unavailable', { extensions: { code: 'FORBIDDEN' } });
}
