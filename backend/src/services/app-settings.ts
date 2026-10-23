import { prisma } from '../prisma.js';
import { badInput, boundedText } from '../access.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import { redirectUri } from './public-url.js';

const SETTINGS_ID = 'instance';

export interface AlertRules {
  roasDrop: number;
  merFloor: number;
  cpaCeiling: number;
  stockDays: number;
}

/** Matches the column defaults so a fresh install evaluates clients before anyone saves. */
export const DEFAULT_ALERT_RULES: AlertRules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };

const RULE_RANGES: Record<keyof AlertRules, readonly [number, number]> = {
  roasDrop: [1, 100],
  merFloor: [0.1, 20],
  cpaCeiling: [1, 100_000],
  stockDays: [1, 365],
};

function validateAlertRules(input: AlertRules): AlertRules {
  const rules = {} as AlertRules;
  for (const key of Object.keys(RULE_RANGES) as (keyof AlertRules)[]) {
    const value = input[key];
    const [min, max] = RULE_RANGES[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      return badInput(`${key} must be between ${min} and ${max}`);
    }
    rules[key] = value;
  }
  if (!Number.isInteger(input.stockDays)) return badInput('stockDays must be a whole number');
  return rules;
}

/** The agency's shared alert thresholds; every signed-in user may read them. */
export async function readAlertRules(): Promise<AlertRules> {
  const row = await prisma.appSetting.findUnique({
    where: { id: SETTINGS_ID },
    select: { roasDrop: true, merFloor: true, cpaCeiling: true, stockDays: true },
  });
  return row ?? DEFAULT_ALERT_RULES;
}

/** Saves the thresholds for everyone. The caller enforces the admin role. */
export async function saveAlertRules(input: AlertRules): Promise<AlertRules> {
  const rules = validateAlertRules(input);
  await prisma.appSetting.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID, ...rules },
    update: rules,
  });
  return rules;
}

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
