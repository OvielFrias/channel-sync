import type { Context } from './context.js';
import { admin } from './access.js';
import { readAppSettings, saveMetaAppSettings } from './services/app-settings.js';

// Settings belong to the install, not an organization, so only a platform admin may read or change them.
export const settingsQueries = {
  appSettings: async (_: unknown, __: unknown, ctx: Context) => {
    await admin(ctx);
    return readAppSettings();
  },
};

export const settingsMutations = {
  updateMetaAppSettings: async (_: unknown, args: { appId: string; appSecret?: string | null }, ctx: Context) => {
    await admin(ctx);
    return saveMetaAppSettings(args);
  },
};
