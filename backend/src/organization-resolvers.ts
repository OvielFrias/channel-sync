import { prisma } from './prisma.js';
import { Prisma } from '../generated/client.js';
import type { Context } from './context.js';
import { actor, badInput, boundedText, managedOrganization } from './access.js';

const roles = ['OWNER', 'ADMIN', 'ANALYST'] as const;
type OrganizationRole = typeof roles[number];

function organizationRole(value: string): OrganizationRole {
  if (!roles.includes(value as OrganizationRole)) return badInput('Unsupported organization role');
  return value as OrganizationRole;
}

/**
 * Client assignments grant reads only while the user is an ANALYST in the client's
 * organization. Leaving that state must revoke them, so a later re-add as ANALYST
 * starts with no grants instead of restoring an earlier tenure's clients.
 */
async function clearAssignments(db: Prisma.TransactionClient, userId: string, organizationId: string) {
  await db.clientMembership.deleteMany({ where: { userId, client: { organizationId } } });
}

async function lastOwnerGuard(db: Prisma.TransactionClient, organizationId: string) {
  const owners = await db.organizationMembership.count({ where: { organizationId, role: 'OWNER' } });
  if (owners <= 1) return badInput('An organization must keep at least one owner');
}

export const organizationQueries = {
  // The organizations the caller belongs to, with their own membership role, so the
  // UI can offer organization selection and hide management controls from ANALYSTs.
  organizations: async (_: unknown, __: unknown, ctx: Context) => {
    const user = await actor(ctx);
    const rows = await prisma.organization.findMany({
      where: { memberships: { some: { userId: user.id } } },
      include: {
        memberships: { where: { userId: user.id }, select: { role: true } },
        _count: { select: { memberships: true, clients: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(row => ({
      id: row.id, name: row.name, createdAt: row.createdAt.toISOString(),
      // The caller is a member of every row, so exactly one own membership exists.
      myRole: row.memberships[0]!.role,
      memberCount: row._count.memberships, clientCount: row._count.clients,
    }));
  },
  organizationMembers: async (_: unknown, args: { organizationId?: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const organization = await managedOrganization(ctx, args.organizationId, db);
      const members = await db.organizationMembership.findMany({
        where: { organizationId: organization.id },
        include: { user: { select: { email: true } } },
        orderBy: { createdAt: 'asc' },
      });
      // SQLite orders enums lexicographically; present OWNER, ADMIN, ANALYST for the UI.
      const rank: Record<OrganizationRole, number> = { OWNER: 0, ADMIN: 1, ANALYST: 2 };
      return members
        .sort((a, b) => rank[a.role] - rank[b.role] || a.createdAt.getTime() - b.createdAt.getTime())
        .map(member => ({
          userId: member.userId, email: member.user.email,
          role: member.role, createdAt: member.createdAt.toISOString(),
        }));
    }),
};

export const organizationMutations = {
  // Any signed-in user may create an organization and becomes its first OWNER.
  createOrganization: async (_: unknown, args: { name: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const name = boundedText(args.name, 'name');
      const organization = await db.organization.create({ data: { name } });
      await db.organizationMembership.create({
        data: { userId: user.id, organizationId: organization.id, role: 'OWNER' },
      });
      return {
        id: organization.id, name: organization.name, createdAt: organization.createdAt.toISOString(),
        myRole: 'OWNER' as const, memberCount: 1, clientCount: 0,
      };
    }),

  // Add a member by email, or change an existing member's role. Idempotent per role.
  setOrganizationMember: async (_: unknown, args: { organizationId?: string; email: string; role: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const organization = await managedOrganization(ctx, args.organizationId, db);
      const target = await db.user.findUnique({
        where: { email: args.email.trim() }, select: { id: true, email: true },
      });
      if (!target) return badInput('No account with that email address');
      const next = organizationRole(args.role);
      const key = { userId_organizationId: { userId: target.id, organizationId: organization.id } };
      const existing = await db.organizationMembership.findUnique({ where: key });
      if (existing?.role === 'OWNER' && next !== 'OWNER') await lastOwnerGuard(db, organization.id);
      const membership = await db.organizationMembership.upsert({
        where: key, create: { userId: target.id, organizationId: organization.id, role: next }, update: { role: next },
      });
      if (next !== 'ANALYST') await clearAssignments(db, target.id, organization.id);
      return {
        userId: membership.userId, email: target.email,
        role: membership.role, createdAt: membership.createdAt.toISOString(),
      };
    }),

  removeOrganizationMember: async (_: unknown, args: { organizationId?: string; userId: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const organization = await managedOrganization(ctx, args.organizationId, db);
      const key = { userId_organizationId: { userId: args.userId, organizationId: organization.id } };
      const existing = await db.organizationMembership.findUnique({ where: key });
      if (!existing) return badInput('That account is not a member of this organization');
      if (existing.role === 'OWNER') await lastOwnerGuard(db, organization.id);
      await db.organizationMembership.delete({ where: key });
      await clearAssignments(db, args.userId, organization.id);
      return true;
    }),
};
