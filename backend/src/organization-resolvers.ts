import { randomBytes } from 'node:crypto';
import { GraphQLError } from 'graphql';
import { prisma } from './prisma.js';
import { Prisma } from '../generated/client.js';
import type { Context } from './context.js';
import { hashToken } from './auth.js';
import { actor, badInput, boundedText, emailRe, forbidden, managedOrganization } from './access.js';
import { revokeUserGrants } from './oauth-server.js';

const INVITE_TTL_MS = 7 * 86_400_000;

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

// Only an owner may grant OWNER, or change or remove someone who is already an owner.
function ownerGuard(callerRole: OrganizationRole, ...roles: (OrganizationRole | undefined)[]) {
  if (roles.includes('OWNER') && callerRole !== 'OWNER') {
    throw new GraphQLError('Only an owner can manage owners', { extensions: { code: 'FORBIDDEN' } });
  }
}

// Shared by direct role changes and accepted invites, so both keep the same guards.
async function applyMembership(db: Prisma.TransactionClient, userId: string, organizationId: string, next: OrganizationRole) {
  const key = { userId_organizationId: { userId, organizationId } };
  const existing = await db.organizationMembership.findUnique({ where: key });
  if (existing?.role === 'OWNER' && next !== 'OWNER') await lastOwnerGuard(db, organizationId);
  const membership = await db.organizationMembership.upsert({
    where: key, create: { userId, organizationId, role: next }, update: { role: next },
  });
  if (next !== 'ANALYST') await clearAssignments(db, userId, organizationId);
  return membership;
}

// Emails are stored as typed, so invite matching compares them case-insensitively.
export async function accountByEmail(db: Prisma.TransactionClient, email: string) {
  const rows = await db.$queryRaw<{ id: string; email: string }[]>`
    SELECT id, email FROM User WHERE lower(email) = ${email.toLowerCase()} LIMIT 1`;
  return rows[0] ?? null;
}

export async function pendingInvite(db: Prisma.TransactionClient, token: string) {
  const invite = await db.organizationInvite.findUnique({
    where: { tokenHash: hashToken(token) }, include: { organization: { select: { name: true } } },
  });
  return invite && invite.expiresAt > new Date() ? invite : null;
}

/** Joins the account to the invite's organization and spends the invite. */
export async function acceptInvite(db: Prisma.TransactionClient, token: string, account: { id: string; email: string }) {
  const invite = await pendingInvite(db, token);
  if (!invite) return badInput('This invite link is invalid or has expired');
  if (account.email.toLowerCase() !== invite.email) {
    throw new GraphQLError('This invite was sent to a different email address', { extensions: { code: 'FORBIDDEN' } });
  }
  await db.organizationInvite.delete({ where: { id: invite.id } });
  await applyMembership(db, account.id, invite.organizationId, invite.role);
  return invite.organizationId;
}

function serializeInvite(invite: { id: string; email: string; role: OrganizationRole; expiresAt: Date; createdAt: Date }) {
  return {
    id: invite.id, email: invite.email, role: invite.role,
    expiresAt: invite.expiresAt.toISOString(), createdAt: invite.createdAt.toISOString(),
  };
}

const organizationInclude = (userId: string) => ({
  memberships: { where: { userId }, select: { role: true } },
  _count: { select: { memberships: true, clients: true } },
});

function serializeOrganization(row: {
  id: string; name: string; createdAt: Date;
  memberships: { role: OrganizationRole }[]; _count: { memberships: number; clients: number };
}) {
  return {
    id: row.id, name: row.name, createdAt: row.createdAt.toISOString(),
    // The caller is a member of every row, so exactly one own membership exists.
    myRole: row.memberships[0]!.role,
    memberCount: row._count.memberships, clientCount: row._count.clients,
  };
}

export const organizationQueries = {
  // The organizations the caller belongs to, with their own membership role, so the
  // UI can offer organization selection and hide management controls from ANALYSTs.
  organizations: async (_: unknown, __: unknown, ctx: Context) => {
    const user = await actor(ctx);
    const rows = await prisma.organization.findMany({
      where: { memberships: { some: { userId: user.id } } },
      include: organizationInclude(user.id),
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(serializeOrganization);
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
  // Pending, unexpired invites of an organization the caller manages.
  organizationInvites: async (_: unknown, args: { organizationId?: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const organization = await managedOrganization(ctx, args.organizationId, db);
      const invites = await db.organizationInvite.findMany({
        where: { organizationId: organization.id, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'asc' },
      });
      return invites.map(serializeInvite);
    }),
  // Public: holding the token is what lets the invite page show who it is for.
  invitation: async (_: unknown, args: { token: string }) => {
    const invite = await pendingInvite(prisma, args.token);
    if (!invite) return null;
    return {
      organizationName: invite.organization.name, email: invite.email, role: invite.role,
      expiresAt: invite.expiresAt.toISOString(), accountExists: !!await accountByEmail(prisma, invite.email),
    };
  },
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
      const current = await db.organizationMembership.findUnique({
        where: { userId_organizationId: { userId: target.id, organizationId: organization.id } }, select: { role: true },
      });
      ownerGuard(organization.role, next, current?.role);
      const membership = await applyMembership(db, target.id, organization.id, next);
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
      ownerGuard(organization.role, existing.role);
      if (existing.role === 'OWNER') await lastOwnerGuard(db, organization.id);
      await db.organizationMembership.delete({ where: key });
      await clearAssignments(db, args.userId, organization.id);
      // Claude connections end with the membership; the user can connect again from what remains.
      await revokeUserGrants(db, args.userId);
      return true;
    }),

  // Returns the one-time token once; only its hash is stored. The admin sends the link.
  createOrganizationInvite: async (_: unknown, args: { organizationId?: string; email: string; role: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const organization = await managedOrganization(ctx, args.organizationId, db);
      const email = args.email.trim().toLowerCase();
      if (!emailRe.test(email) || email.length > 254) return badInput('Enter a valid email address');
      const role = organizationRole(args.role);
      ownerGuard(organization.role, role);
      const account = await accountByEmail(db, email);
      if (account && await db.organizationMembership.findUnique({
        where: { userId_organizationId: { userId: account.id, organizationId: organization.id } },
      })) return badInput('That account is already a member of this organization');
      const token = randomBytes(32).toString('hex');
      const fields = { role, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + INVITE_TTL_MS), createdAt: new Date() };
      const invite = await db.organizationInvite.upsert({
        where: { organizationId_email: { organizationId: organization.id, email } },
        create: { organizationId: organization.id, email, ...fields }, update: fields,
      });
      return { invite: serializeInvite(invite), token };
    }),

  revokeOrganizationInvite: async (_: unknown, args: { id: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const invite = await db.organizationInvite.findUnique({ where: { id: args.id }, select: { organizationId: true } });
      if (!invite) return forbidden();
      await managedOrganization(ctx, invite.organizationId, db);
      await db.organizationInvite.delete({ where: { id: args.id } });
      return true;
    }),

  acceptOrganizationInvite: async (_: unknown, args: { token: string }, ctx: Context) =>
    prisma.$transaction(async db => {
      const user = await actor(ctx, db);
      const account = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { id: true, email: true } });
      const organizationId = await acceptInvite(db, args.token, account);
      return serializeOrganization(await db.organization.findUniqueOrThrow({
        where: { id: organizationId }, include: organizationInclude(user.id),
      }));
    }),
};
