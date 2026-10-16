import { clientQueries, clientMutations } from './client-resolvers.js';
import { shopifyQueries, shopifyMutations } from './shopify-resolvers.js';
import { metaQueries, metaMutations } from './meta-resolvers.js';
import { trendQueries } from './trends-resolvers.js';
import { organizationQueries, organizationMutations } from './organization-resolvers.js';
import { settingsQueries, settingsMutations } from './settings-resolvers.js';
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
import { getMetaAdsInsights } from './services/meta-ads.js';
import { admin } from './access.js';
import { seedDemoEnvironment } from './services/seed-data.js';

function needAuth(ctx: Context): string {
  if (!ctx.userId) throw new GraphQLError('Unauthorized', { extensions: { code: 'UNAUTHENTICATED' } });
  return ctx.userId;
}

function toUser(u: { id: string; email: string; createdAt: Date; role: string }) {
  return { id: u.id, email: u.email, role: u.role, createdAt: u.createdAt.toISOString() };
}

async function issueAuth(userId: string, email: string) {
  const accessToken = signAccessToken(userId);
  const { token, tokenHash } = newRefreshToken();
  const days = Number(process.env.JWT_REFRESH_TTL_DAYS ?? 7);
  await prisma.refreshToken.create({
    data: {
      tokenHash,
      userId,
      expiresAt: new Date(Date.now() + days * 86400_000),
    },
  });
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  void email;
  return { accessToken, refreshToken: token, user: toUser(user) };
}

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const resolvers = {
  Query: {
    ...clientQueries,
    ...shopifyQueries,
    ...metaQueries,
    ...trendQueries,
    ...organizationQueries,
    ...settingsQueries,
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
    metaAdsInsights: async (_: unknown, __: unknown, ctx: Context) => {
      needAuth(ctx);
      return getMetaAdsInsights();
    },
  },
  Mutation: {
    ...clientMutations,
    ...shopifyMutations,
    ...metaMutations,
    ...organizationMutations,
    ...settingsMutations,
    signup: async (_: unknown, args: { email: string; password: string }) => {
      if (!emailRe.test(args.email)) throw new GraphQLError('Invalid email');
      if (args.password.length < 8) throw new GraphQLError('Password min 8 chars');
      const exists = await prisma.user.findUnique({ where: { email: args.email } });
      if (exists) throw new GraphQLError('Email taken');
      // In production, signup only creates the first account (the operator then promotes it to admin)
      // unless ALLOW_PUBLIC_SIGNUP=true. Everyone after that is added by an admin.
      if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PUBLIC_SIGNUP !== 'true' && await prisma.user.count() > 0) {
        throw new GraphQLError('Sign-up is closed. Ask an admin for an account.', { extensions: { code: 'FORBIDDEN' } });
      }
      const user = await prisma.user.create({
        data: { role: 'USER', email: args.email, passwordHash: await hashPassword(args.password) },
      });
      return issueAuth(user.id, user.email);
    },
    login: async (_: unknown, args: { email: string; password: string }) => {
      const user = await prisma.user.findUnique({ where: { email: args.email } });
      if (!user || !(await verifyPassword(args.password, user.passwordHash))) {
        throw new GraphQLError('Invalid credentials', { extensions: { code: 'UNAUTHENTICATED' } });
      }
      return issueAuth(user.id, user.email);
    },
    refresh: async (_: unknown, args: { refreshToken: string }) => {
      const row = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(args.refreshToken) },
        include: { user: true },
      });
      if (!row || row.expiresAt < new Date()) throw new GraphQLError('Invalid refresh token');
      await prisma.refreshToken.delete({ where: { id: row.id } });
      return issueAuth(row.userId, row.user.email);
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
