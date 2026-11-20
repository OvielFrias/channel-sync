import { clientQueries, clientMutations, integrationResolvers } from './client-resolvers.js';
import { shopifyQueries, shopifyMutations } from './shopify-resolvers.js';
import { metaQueries, metaMutations } from './meta-resolvers.js';
import { emailMutations, emailQueries } from './email-resolvers.js';
import { acceptInvite, accountByEmail, organizationQueries, organizationMutations, pendingInvite } from './organization-resolvers.js';
import { notificationQueries, notificationMutations } from './notification-resolvers.js';
import { stockAlertQueries, stockAlertMutations } from './stock-alert-resolvers.js';
import { settingsQueries, settingsMutations } from './settings-resolvers.js';
import { businessHealthFields, businessHealthQueries, businessHealthMutations } from './business-health-resolvers.js';
import { oauthQueries, oauthMutations } from './oauth-resolvers.js';
import { loginSucceeded, throttleLogin } from './rate-limit.js';
import { GraphQLError } from 'graphql';
import { prisma } from './prisma.js';
import {
  hashPassword,
  hashToken,
  newRefreshToken,
  signAccessToken,
  verifyPassword,
} from './auth.js';
import type { Context } from './context.js';
import { descriptiveStats, linearRegression, markovChain } from './services/math.js';
import { actor, admin, badInput, clientScope, emailRe } from './access.js';
import { seedDemoEnvironment } from './services/seed-data.js';
import { onboardingQueries, onboardingMutations } from './onboarding-resolvers.js';

function needAuth(ctx: Context): string {
  if (!ctx.userId) throw new GraphQLError('Unauthorized', { extensions: { code: 'UNAUTHENTICATED' } });
  return ctx.userId;
}

function toUser(u: { id: string; email: string; createdAt: Date; role: string }) {
  return { id: u.id, email: u.email, role: u.role, createdAt: u.createdAt.toISOString() };
}

async function issueAuth(userId: string, db: Pick<typeof prisma, 'refreshToken' | 'user'> = prisma, sessionId?: string) {
  const accessToken = signAccessToken(userId);
  const { token, tokenHash } = newRefreshToken();
  const days = Number(process.env.JWT_REFRESH_TTL_DAYS ?? 7);
  await db.refreshToken.create({
    data: {
      tokenHash,
      sessionId,
      userId,
      expiresAt: new Date(Date.now() + days * 86400_000),
    },
  });
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  return { accessToken, refreshToken: token, user: toUser(user) };
}

const REPLAY_GRACE_MS = 60_000;

// Open-alert counts for the Client type. One grouped query per request answers every client row,
// and the caller's client scope bounds it, so a row outside their authority counts as zero.
const openAlertCounts = new WeakMap<Context, Promise<Map<string, number>>>();
function openAlertCountFor(ctx: Context, clientId: string) {
  let pending = openAlertCounts.get(ctx);
  if (!pending) {
    pending = (async () => {
      const user = await actor(ctx);
      const groups = await prisma.notification.groupBy({
        by: ['clientId'],
        where: { resolvedAt: null, client: clientScope(user) },
        _count: { _all: true },
      });
      return new Map(groups.map(group => [group.clientId, group._count._all]));
    })();
    openAlertCounts.set(ctx, pending);
  }
  return pending.then(counts => counts.get(clientId) ?? 0);
}

export const resolvers = {
  Integration: integrationResolvers,
  ClientBusinessHealth: businessHealthFields,
  Client: {
    openAlertCount: (parent: { id: string }, _: unknown, ctx: Context) => openAlertCountFor(ctx, parent.id),
  },
  Query: {
    ...clientQueries,
    ...shopifyQueries,
    ...metaQueries,
    ...emailQueries,
    ...organizationQueries,
    ...settingsQueries,
    ...businessHealthQueries,
    ...notificationQueries,
    ...stockAlertQueries,
    ...oauthQueries,
    ...onboardingQueries,
    me: async (_: unknown, __: unknown, ctx: Context) => {
      if (!ctx.userId) return null;
      const u = await prisma.user.findUnique({ where: { id: ctx.userId } });
      return u ? toUser(u) : null;
    },
    datasets: async (_: unknown, __: unknown, ctx: Context) => {
      const uid = needAuth(ctx);
      const rows = await prisma.dataset.findMany({ where: { userId: uid }, orderBy: { createdAt: 'desc' } });
      return rows.map((d: { createdAt: Date }) => ({ ...d, createdAt: d.createdAt.toISOString() }));
    },
    jobs: async (_: unknown, __: unknown, ctx: Context) => {
      const uid = needAuth(ctx);
      const rows = await prisma.analysisJob.findMany({ where: { userId: uid }, orderBy: { createdAt: 'desc' }, take: 50 });
      return rows.map((j: { createdAt: Date }) => ({ ...j, createdAt: j.createdAt.toISOString() }));
    },
  },
  Mutation: {
    ...clientMutations,
    ...shopifyMutations,
    ...metaMutations,
    ...emailMutations,
    ...organizationMutations,
    ...settingsMutations,
    ...businessHealthMutations,
    ...notificationMutations,
    ...onboardingMutations,
    ...stockAlertMutations,
    ...oauthMutations,
    signup: async (_: unknown, args: { email: string; password: string }) => {
      if (!emailRe.test(args.email)) throw new GraphQLError('Invalid email');
      if (args.password.length < 8) throw new GraphQLError('Password min 8 chars');
      const exists = await prisma.user.findUnique({ where: { email: args.email } });
      if (exists) throw new GraphQLError('Email taken');
      // In production, signup only creates the first account (the operator then promotes it to admin)
      // unless ALLOW_PUBLIC_SIGNUP=true. Everyone after that is added by an admin.
      if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PUBLIC_SIGNUP !== 'true' && await prisma.user.count() > 0) {
        throw new GraphQLError('Account creation is invitation-only. Ask an organization admin for an invite.', {
          extensions: { code: 'FORBIDDEN' },
        });
      }
      const user = await prisma.user.create({
        data: { role: 'USER', email: args.email, passwordHash: await hashPassword(args.password) },
      });
      return issueAuth(user.id);
    },
    // The invite is the authorization, so this works while public signup is closed.
    signupWithInvite: async (_: unknown, args: { token: string; password: string }) => {
      if (args.password.length < 8) throw new GraphQLError('Password min 8 chars');
      const passwordHash = await hashPassword(args.password);
      return prisma.$transaction(async db => {
        const invite = await pendingInvite(db, args.token);
        if (!invite) return badInput('This invite link is invalid or has expired');
        if (await accountByEmail(db, invite.email)) return badInput('An account already exists for this email. Sign in to accept the invite.');
        const user = await db.user.create({ data: { role: 'USER', email: invite.email, passwordHash } });
        await acceptInvite(db, args.token, user);
        return issueAuth(user.id, db);
      });
    },
    login: async (_: unknown, args: { email: string; password: string }, ctx: Context) => {
      throttleLogin(args.email, ctx.ip);
      const user = await prisma.user.findUnique({ where: { email: args.email } });
      if (!user || !(await verifyPassword(args.password, user.passwordHash))) {
        throw new GraphQLError('Invalid credentials', { extensions: { code: 'UNAUTHENTICATED' } });
      }
      loginSucceeded(args.email);
      return issueAuth(user.id);
    },
    refresh: async (_: unknown, args: { refreshToken: string }) => {
      const result = await prisma.$transaction(async tx => {
        // Use tx for every query here: the libsql adapter serializes transactions.
        const now = new Date();
        const row = await tx.refreshToken.findUnique({ where: { tokenHash: hashToken(args.refreshToken) } });
        if (!row) return null;
        if (row.usedAt) {
          // Concurrent tabs lose quietly; a later replay revokes the session.
          // Return instead of throwing so replay revocation is committed.
          if (now.getTime() - row.usedAt.getTime() > REPLAY_GRACE_MS) {
            await tx.refreshToken.deleteMany({ where: { sessionId: row.sessionId } });
          }
          return null;
        }
        const consumed = await tx.refreshToken.updateMany({
          where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        });
        if (consumed.count !== 1) return null;
        await tx.refreshToken.deleteMany({ where: { sessionId: row.sessionId, expiresAt: { lte: now } } });
        return issueAuth(row.userId, tx, row.sessionId);
      });
      if (!result) throw new GraphQLError('Invalid refresh token', { extensions: { code: 'UNAUTHENTICATED' } });
      return result;
    },
    logout: async (_: unknown, args: { refreshToken?: string | null }) => {
      // Possession authorizes revoking this session even after access-token expiry.
      if (args.refreshToken) {
        await prisma.$transaction(async tx => {
          const row = await tx.refreshToken.findUnique({ where: { tokenHash: hashToken(args.refreshToken!) } });
          if (row) await tx.refreshToken.deleteMany({ where: { sessionId: row.sessionId } });
        });
      }
      return true;
    },
    createDataset: async (_: unknown, args: { name: string; dataJson: string }, ctx: Context) => {
      const uid = needAuth(ctx);
      JSON.parse(args.dataJson);
      const d = await prisma.dataset.create({ data: { userId: uid, name: args.name, dataJson: args.dataJson } });
      return { ...d, createdAt: d.createdAt.toISOString() };
    },
    runRegression: async (_: unknown, args: { x: number[]; y: number[] }, ctx: Context) => {
      const uid = needAuth(ctx);
      if (args.x.length !== args.y.length || args.x.length < 2) throw new GraphQLError('x and y min length 2, equal');
      const out = await linearRegression(args.x, args.y);
      await prisma.analysisJob.create({
        data: { userId: uid, type: 'REGRESSION', inputJson: JSON.stringify(args), outputJson: JSON.stringify(out) },
      });
      return out;
    },
    runStats: async (_: unknown, args: { values: number[] }, ctx: Context) => {
      const uid = needAuth(ctx);
      if (args.values.length === 0) throw new GraphQLError('values required');
      const out = await descriptiveStats(args.values);
      await prisma.analysisJob.create({
        data: { userId: uid, type: 'STATS', inputJson: JSON.stringify(args), outputJson: JSON.stringify(out) },
      });
      return out;
    },
    runMarkov: async (_: unknown, args: { sequence: string[] }, ctx: Context) => {
      const uid = needAuth(ctx);
      if (args.sequence.length < 2) throw new GraphQLError('sequence min 2');
      const out = markovChain(args.sequence);
      await prisma.analysisJob.create({
        data: { userId: uid, type: 'MARKOV', inputJson: JSON.stringify(args), outputJson: JSON.stringify(out) },
      });
      return { states: out.states, matrix: out.matrix, nextFromLast: JSON.stringify(out.nextFromLast) };
    },
    seedDemoData: async (_: unknown, __: unknown, ctx: Context) => {
      if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true') {
        throw new GraphQLError('Demo seeding is disabled', { extensions: { code: 'FORBIDDEN' } });
      }
      // An empty database is not permission to create a public known-password admin.
      await admin(ctx);
      await seedDemoEnvironment();
      return true;
    },
  },
};
