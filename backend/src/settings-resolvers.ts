import type { Context } from './context.js';
import { actor, admin } from './access.js';
import { prisma } from './prisma.js';
import { readAlertRules, readAppSettings, saveAlertRules, saveMetaAppSettings, type AlertRules } from './services/app-settings.js';

// Settings belong to the install, not an organization, so only a platform admin may read or change them.
export const settingsQueries = {
  appSettings: async (_: unknown, __: unknown, ctx: Context) => {
    await admin(ctx);
    return readAppSettings();
  },
  // Thresholds shape every page's "needs attention" status, so the whole agency reads one set.
  alertRules: async (_: unknown, __: unknown, ctx: Context) => {
    await actor(ctx);
    return readAlertRules();
  },
  // The admin directory behind Access & roles, including each user's client assignments.
  users: async (_: unknown, __: unknown, ctx: Context) => {
    await admin(ctx);
    const rows = await prisma.user.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        email: true,
        role: true,
        memberships: { select: { clientId: true }, orderBy: { clientId: 'asc' } },
      },
    });
    return rows.map(row => ({
      id: row.id,
      email: row.email,
      role: row.role,
      clientIds: row.memberships.map(membership => membership.clientId),
    }));
  },
};

export const settingsMutations = {
  updateMetaAppSettings: async (_: unknown, args: { appId: string; appSecret?: string | null }, ctx: Context) => {
    await admin(ctx);
    return saveMetaAppSettings(args);
  },
  updateAlertRules: async (_: unknown, args: { input: AlertRules }, ctx: Context) => {
    await admin(ctx);
    return saveAlertRules(args.input);
  },
};
