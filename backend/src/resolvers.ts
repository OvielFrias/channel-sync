import { clientQueries, clientMutations, integrationResolvers } from './client-resolvers.js';
import { shopifyQueries, shopifyMutations } from './shopify-resolvers.js';
import { metaQueries, metaMutations } from './meta-resolvers.js';
import { organizationQueries, organizationMutations } from './organization-resolvers.js';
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
import { admin } from './access.js';
import { seedDemoEnvironment } from './services/seed-data.js';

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

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REPLAY_GRACE_MS = 60_000;

export const resolvers = {
  Integration: integrationResolvers,
  Query: {
    ...clientQueries,
    ...shopifyQueries,
    ...metaQueries,
    ...organizationQueries,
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
    /// CFO Computation Queries (Phase 1: placeholders, Phase 2: real computations)
    computeStockRunway: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computeStockRunway',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    computeProfitPerOrder: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computeProfitPerOrder',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    computeFixedCosts: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computeFixedCosts',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    computeAdSpend: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computeAdSpend',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    computeBreakEvenRoAS: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computeBreakEvenRoAS',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    computeMaxAffordableCAC: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computeMaxAffordableCAC',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    computeCostCoverage: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computeCostCoverage',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    computePaymentFees: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: computePaymentFees',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
    getClientCurrency: async (_: unknown, args: { clientId: string }) => ({
      error: 'Endpoint not implemented yet',
      detail: 'CFO computation endpoint - placeholder for Phase 1: getClientCurrency',
      clientId: args.clientId,
      status: 'not_implemented',
    }),
  },
  Mutation: {
    ...clientMutations,
    ...shopifyMutations,
    ...metaMutations,
    ...organizationMutations,
    signup: async (_: unknown, args: { email: string; password: string }) => {
      if (!emailRe.test(args.email)) throw new GraphQLError('Invalid email');
      if (args.password.length < 8) throw new GraphQLError('Password min 8 chars');
      const exists = await prisma.user.findUnique({ where: { email: args.email } });
      if (exists) throw new GraphQLError('Email taken');
      const user = await prisma.user.create({
        data: { role: 'USER', email: args.email, passwordHash: await hashPassword(args.password) },
      });
      return issueAuth(user.id);
    },
    login: async (_: unknown, args: { email: string; password: string }) => {
      const user = await prisma.user.findUnique({ where: { email: args.email } });
      if (!user || !(await verifyPassword(args.password, user.passwordHash))) {
        throw new GraphQLError('Invalid credentials', { extensions: { code: 'UNAUTHENTICATED' } });
      }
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
