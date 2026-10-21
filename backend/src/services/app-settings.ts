import { prisma } from '../prisma.js';
import { badInput, boundedText } from '../access.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import { redirectUri } from './public-url.js';

const SETTINGS_ID = 'instance';

/** What the settings screen may see. The secret is reported only as set or not. */
export async function readAppSettings() {
  const row = await prisma.appSetting.findUnique({ where: { id: SETTINGS_ID } });
  return { metaAppId: row?.metaAppId ?? null, hasMetaAppSecret: !!row?.encryptedMetaAppSecret, metaRedirectUri: redirectUri('meta') };
}

/** The saved Meta app credentials, decrypted for the OAuth flow only. */
export async function metaAppCredentials() {
  const row = await prisma.appSetting.findUnique({ where: { id: SETTINGS_ID } });
  if (!row?.metaAppId || !row.encryptedMetaAppSecret) return badInput('Save the Meta App ID and App Secret in Settings first');
  return { appId: row.metaAppId, appSecret: decryptSecret(row.encryptedMetaAppSecret) };
}

/** Saves the Meta app credentials. Without `appSecret` the stored secret is kept, unless the App ID changes. */
export async function saveMetaAppSettings(input: { appId: string; appSecret?: string | null }) {
  const appId = boundedText(input.appId, 'App ID', 40);
  if (!/^\d+$/.test(appId)) return badInput('App ID must be the numeric ID shown in the Meta app dashboard');
  const appSecret = input.appSecret == null ? undefined : boundedText(input.appSecret, 'App Secret', 200);

  const existing = await prisma.appSetting.findUnique({ where: { id: SETTINGS_ID } });
  // A secret belongs to one app, so keeping the old one under a new ID would break every login.
  if (!appSecret && existing?.metaAppId !== appId) return badInput('Enter the App Secret for this App ID');

  const data = { metaAppId: appId, ...(appSecret && { encryptedMetaAppSecret: encryptSecret(appSecret) }) };
  await prisma.appSetting.upsert({ where: { id: SETTINGS_ID }, create: { id: SETTINGS_ID, ...data }, update: data });
  return readAppSettings();
}
