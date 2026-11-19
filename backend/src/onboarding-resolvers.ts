import { GraphQLError } from 'graphql';
import type { Context } from './context.js';
import { prisma } from './prisma.js';

const TUTORIAL_VERSION = 1;

function needAuth(ctx: Context): string {
  if (!ctx.userId) {
    throw new GraphQLError('Unauthorized', { extensions: { code: 'UNAUTHENTICATED' } });
  }
  return ctx.userId;
}

function serialize(row: {
  tutorialVersion: number;
  dismissedAt: Date | null;
  completedAt: Date | null;
  restartedAt: Date | null;
  lastStep: number;
}) {
  return {
    tutorialVersion: row.tutorialVersion,
    dismissedAt: row.dismissedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    restartedAt: row.restartedAt?.toISOString() ?? null,
    lastStep: row.lastStep,
  };
}

export const onboardingQueries = {
  onboardingState: async (_: unknown, __: unknown, ctx: Context) => {
    const userId = needAuth(ctx);
    const row = await prisma.userOnboarding.upsert({
      where: { userId },
      create: { userId, tutorialVersion: TUTORIAL_VERSION },
      update: {},
    });
    return serialize(row);
  },
};

export const onboardingMutations = {
  updateOnboarding: async (_: unknown, args: {
    dismissed?: boolean | null;
    completed?: boolean | null;
    restart?: boolean | null;
    lastStep?: number | null;
  }, ctx: Context) => {
    const userId = needAuth(ctx);
    const now = new Date();
    const lastStep = args.lastStep == null ? undefined : Math.max(0, Math.min(99, args.lastStep));
    const row = await prisma.userOnboarding.upsert({
      where: { userId },
      create: {
        userId,
        tutorialVersion: TUTORIAL_VERSION,
        dismissedAt: args.dismissed ? now : null,
        completedAt: args.completed ? now : null,
        restartedAt: args.restart ? now : null,
        lastStep: lastStep ?? 0,
      },
      update: {
        tutorialVersion: TUTORIAL_VERSION,
        ...(args.dismissed != null ? { dismissedAt: args.dismissed ? now : null } : {}),
        ...(args.completed != null ? { completedAt: args.completed ? now : null } : {}),
        ...(args.restart ? { restartedAt: now, dismissedAt: null, completedAt: null, lastStep: 0 } : {}),
        ...(args.restart ? {} : lastStep == null ? {} : { lastStep }),
      },
    });
    return serialize(row);
  },
};
