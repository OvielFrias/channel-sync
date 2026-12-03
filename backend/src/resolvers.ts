import { randomBytes } from 'node:crypto';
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
import { addressKey, loginSucceeded, retryAfter, throttleLogin } from './rate-limit.js';
import { GraphQLError } from 'graphql';
import { prisma } from './prisma.js';
import { Prisma } from '../generated/client.js';
import {
  hashPassword,
  hashToken,
  newRefreshToken,
  signAccessToken,
  verifyPassword,
} from './auth.js';
import type { Context } from './context.js';
import {
  descriptiveStats, linearRegression, markovChain, mathInputProblem, MAX_DATASET_JSON_BYTES, MAX_DATASET_NAME_LENGTH,
} from './services/math.js';
import { actor, admin, badInput, clientScope, emailRe } from './access.js';
import { seedDemoEnvironment } from './services/seed-data.js';
import { onboardingQueries, onboardingMutations } from './onboarding-resolvers.js';
import { passwordResetEmailConfigured, passwordResetLink, sendPasswordResetEmail } from './services/password-reset-email.js';

function needAuth(ctx: Context): string {
  if (!ctx.userId) throw new GraphQLError('Unauthorized', { extensions: { code: 'UNAUTHENTICATED' } });
  return ctx.userId;
}

// Math Lab runs and saved datasets per user per minute; each one writes a row.
const MATH_RUNS_PER_MINUTE = 30;
// Saved datasets are bounded per user: a save at the limit is refused (never deleting one). The run
// history keeps only the newest jobs.
const MAX_SAVED_DATASETS = 100;
const KEEP_JOBS = 200;
const PASSWORD_RESET_TTL_MS = 30 * 60_000;
const PASSWORD_RESET_WINDOW_MS = 15 * 60_000;

function mathUser(ctx: Context, input: Parameters<typeof mathInputProblem>[0] = {}): string {
  const uid = needAuth(ctx);
  const problem = mathInputProblem(input);
  if (problem) badInput(problem);
  const wait = retryAfter('math:' + uid, MATH_RUNS_PER_MINUTE, 60_000);
  if (wait) {
    throw new GraphQLError(`Too many Math Lab runs. Try again in ${wait} seconds.`, { extensions: { code: 'TOO_MANY_REQUESTS' } });
  }
  return uid;
}

const NEWEST_FIRST = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

/**
 * Deletes a user's rows past the newest `keep`, newest by (createdAt, id). One statement over the
 * (userId, createdAt, id) index: the cutoff row is found and compared in SQL, so pruning never lists
 * old rows or moves their timestamps through JavaScript, however long the history is.
 */
function pruneNewest(db: Prisma.TransactionClient, table: 'AnalysisJob', userId: string, keep: number) {
  const name = Prisma.raw(`"${table}"`);
  return db.$executeRaw`DELETE FROM ${name} WHERE "userId" = ${userId} AND ("createdAt", "id") <= (
    SELECT "createdAt", "id" FROM ${name} WHERE "userId" = ${userId} ORDER BY "createdAt" DESC, "id" DESC LIMIT 1 OFFSET ${keep})`;
}

// The insert and the prune commit together; id breaks ties between rows created in the same millisecond.
async function recordJob(userId: string, type: string, input: unknown, output: unknown) {
  await prisma.$transaction(async db => {
    await db.analysisJob.create({ data: { userId, type, inputJson: JSON.stringify(input), outputJson: JSON.stringify(output) } });
    await pruneNewest(db, 'AnalysisJob', userId, KEEP_JOBS);
  });
}

/**
 * A Math Lab result must be a finite number: sums of huge but finite inputs (1e308 twice) overflow
 * to Infinity, and a GraphQL Float field cannot carry that back. Refusing says why instead of
 * failing the response with an internal error.
 */
function finiteResult<T extends object>(result: T): T {
  const infinite = Object.entries(result).filter(([, value]) => typeof value === 'number' && !Number.isFinite(value));
  if (infinite.length) {
    return badInput(`The result is not a finite number (${infinite.map(([key]) => key).join(', ')}). Use smaller values.`);
  }
  return result;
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
    datasets: async (_: unknown, args: { offset?: number | null; limit?: number | null }, ctx: Context) => {
      const uid = needAuth(ctx);
      const offset = args.offset ?? 0;
      const limit = args.limit ?? MAX_SAVED_DATASETS;
      if (!Number.isInteger(offset) || offset < 0) badInput('offset must be 0 or more');
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SAVED_DATASETS) badInput(`limit must be 1 to ${MAX_SAVED_DATASETS}`);
      const rows = await prisma.dataset.findMany({ where: { userId: uid }, orderBy: NEWEST_FIRST, skip: offset, take: limit });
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
      if (!emailRe.test(args.email)) throw badInput('Invalid email');
      if (args.password.length < 8) throw badInput('Password min 8 chars');
      const exists = await prisma.user.findUnique({ where: { email: args.email } });
      if (exists) throw badInput('Email taken');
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
      if (args.password.length < 8) throw badInput('Password min 8 chars');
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
    requestPasswordReset: async (_: unknown, args: { email: string }, ctx: Context) => {
      const email = args.email.trim().toLowerCase();
      const wait = (ctx.ip ? retryAfter(`password-reset:ip:${addressKey(ctx.ip)}`, 20, PASSWORD_RESET_WINDOW_MS) : 0)
        || retryAfter(`password-reset:email:${email.slice(0, 254)}`, 5, PASSWORD_RESET_WINDOW_MS);
      if (wait) {
        throw new GraphQLError(`Too many password reset requests. Try again in ${Math.ceil(wait / 60)} minutes.`, {
          extensions: { code: 'TOO_MANY_REQUESTS' },
        });
      }
      // Mis-typed addresses and unknown accounts receive the same successful response.
      if (!emailRe.test(email)) return true;
      if (process.env.NODE_ENV === 'production' && !passwordResetEmailConfigured()) {
        throw new GraphQLError('Password reset email is not configured on this server', {
          extensions: { code: 'INTERNAL_SERVER_ERROR' },
        });
      }
      try {
        passwordResetLink('0'.repeat(64));
      } catch {
        throw new GraphQLError('Password reset links are not configured on this server', {
          extensions: { code: 'INTERNAL_SERVER_ERROR' },
        });
      }

      const users = await prisma.$queryRaw<{ id: string; email: string }[]>`
        SELECT id, email FROM User WHERE lower(email) = ${email} LIMIT 1`;
      const user = users[0];
      if (!user) return true;

      const token = randomBytes(32).toString('hex');
      const tokenHash = hashToken(token);
      await prisma.$transaction(async tx => {
        await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
        await tx.passwordResetToken.create({
          data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS) },
        });
      });
      const link = passwordResetLink(token);
      if (!passwordResetEmailConfigured() && process.env.NODE_ENV !== 'production') {
        console.info(`Password reset link for ${user.email}: ${link}`);
        return true;
      }
      try {
        await sendPasswordResetEmail(user.email, link);
      } catch (error) {
        await prisma.passwordResetToken.deleteMany({ where: { tokenHash } });
        console.error('Unable to send password reset email:', error);
        // Keep the response indistinguishable from the unknown-account path.
      }
      return true;
    },
    resetPassword: async (_: unknown, args: { token: string; password: string }, ctx: Context) => {
      const wait = ctx.ip ? retryAfter(`password-reset-complete:${addressKey(ctx.ip)}`, 10, PASSWORD_RESET_WINDOW_MS) : 0;
      if (wait) {
        throw new GraphQLError(`Too many password reset attempts. Try again in ${Math.ceil(wait / 60)} minutes.`, {
          extensions: { code: 'TOO_MANY_REQUESTS' },
        });
      }
      if (args.password.length < 8) throw badInput('Password min 8 chars');
      if (!/^[a-f\d]{64}$/i.test(args.token)) return false;
      const now = new Date();
      const passwordHash = await hashPassword(args.password);
      return prisma.$transaction(async tx => {
        const reset = await tx.passwordResetToken.findUnique({ where: { tokenHash: hashToken(args.token) } });
        if (!reset || reset.expiresAt <= now) return false;
        const consumed = await tx.passwordResetToken.deleteMany({ where: { id: reset.id, expiresAt: { gt: now } } });
        if (consumed.count !== 1) return false;
        await tx.user.update({ where: { id: reset.userId }, data: { passwordHash } });
        await tx.refreshToken.deleteMany({ where: { userId: reset.userId } });
        await tx.passwordResetToken.deleteMany({ where: { userId: reset.userId } });
        return true;
      });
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
      const uid = mathUser(ctx);
      const name = args.name.trim();
      if (!name || name.length > MAX_DATASET_NAME_LENGTH) badInput(`Dataset names are 1 to ${MAX_DATASET_NAME_LENGTH} characters`);
      if (Buffer.byteLength(args.dataJson) > MAX_DATASET_JSON_BYTES) badInput(`Datasets can be at most ${MAX_DATASET_JSON_BYTES / 1024} KB`);
      try { JSON.parse(args.dataJson); } catch { badInput('Dataset data must be JSON'); }
      const d = await prisma.$transaction(async db => {
        if (await db.dataset.count({ where: { userId: uid } }) >= MAX_SAVED_DATASETS) {
          badInput(`You can keep ${MAX_SAVED_DATASETS} saved datasets. Delete one to save another.`);
        }
        return db.dataset.create({ data: { userId: uid, name, dataJson: args.dataJson } });
      });
      return { ...d, createdAt: d.createdAt.toISOString() };
    },
    deleteDataset: async (_: unknown, args: { id: string }, ctx: Context) => {
      const uid = needAuth(ctx);
      return (await prisma.dataset.deleteMany({ where: { id: args.id, userId: uid } })).count > 0;
    },
    runRegression: async (_: unknown, args: { x: number[]; y: number[] }, ctx: Context) => {
      const uid = mathUser(ctx, { values: args.x });
      if (args.x.length !== args.y.length || args.x.length < 2) throw badInput('x and y min length 2, equal');
      const out = finiteResult(await linearRegression(args.x, args.y));
      await recordJob(uid, 'REGRESSION', args, out);
      return out;
    },
    runStats: async (_: unknown, args: { values: number[] }, ctx: Context) => {
      const uid = mathUser(ctx, { values: args.values });
      if (args.values.length === 0) throw badInput('values required');
      const out = finiteResult(await descriptiveStats(args.values));
      await recordJob(uid, 'STATS', args, out);
      return out;
    },
    runMarkov: async (_: unknown, args: { sequence: string[] }, ctx: Context) => {
      const uid = mathUser(ctx, { sequence: args.sequence });
      if (args.sequence.length < 2) throw badInput('sequence min 2');
      const out = markovChain(args.sequence);
      await recordJob(uid, 'MARKOV', args, out);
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
