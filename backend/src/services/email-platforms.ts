import type { Prisma } from '../../generated/client.js';
import { badInput, forbidden } from '../access.js';
import { encryptSecret } from './secret-box.js';

export const emailPlatforms = ['klaviyo', 'omnisend'] as const;
export type EmailPlatform = typeof emailPlatforms[number];

// Pin the Klaviyo API revision so schema changes arrive only when we bump it.
export const KLAVIYO_REVISION = '2026-10-15';
const labels: Record<EmailPlatform, string> = { klaviyo: 'Klaviyo', omnisend: 'Omnisend' };

export interface EmailAccount { accountId: string; name: string; timezone: string; currency: string | null }

export function emailPlatform(value: string): EmailPlatform {
  if (!emailPlatforms.includes(value as EmailPlatform)) return badInput('Unsupported email platform');
  return value as EmailPlatform;
}

// Day boundaries fall back to UTC when the provider reports a zone Intl does not know.
function zoneOrUtc(zone: unknown): string {
  if (typeof zone !== 'string' || !zone) return 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(); return zone; } catch { return 'UTC'; }
}

// The key travels in a header so it never lands in a URL, and no error message repeats it.
async function providerGet(platform: EmailPlatform, url: string, headers: Record<string, string>): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { redirect: 'error', headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(10_000) });
  } catch {
    return badInput(`Could not reach ${labels[platform]}. Try again in a moment.`);
  }
  if (response.status === 401 || response.status === 403) {
    return badInput(`${labels[platform]} rejected this API key. Check that it is active and can read account details.`);
  }
  if (!response.ok) return badInput(`${labels[platform]} returned HTTP ${response.status}. Try again in a moment.`);
  return response.json();
}

/** Checks the key with the provider and returns the account it belongs to. */
export async function fetchEmailAccount(platform: EmailPlatform, apiKey: string): Promise<EmailAccount> {
  if (platform === 'klaviyo') {
    const body = await providerGet(platform, 'https://a.klaviyo.com/api/accounts', {
      Authorization: 'Klaviyo-API-Key ' + apiKey, revision: KLAVIYO_REVISION,
    }) as { data?: { id?: string; attributes?: { timezone?: string; preferred_currency?: string; contact_information?: { organization_name?: string } } }[] };
    const account = body.data?.[0];
    if (!account?.id) return badInput('Klaviyo did not return an account for this API key.');
    const attributes = account.attributes ?? {};
    return {
      accountId: account.id,
      name: attributes.contact_information?.organization_name || account.id,
      timezone: zoneOrUtc(attributes.timezone),
      currency: attributes.preferred_currency || null,
    };
  }
  const brand = await providerGet(platform, 'https://api.omnisend.com/v5/brands/current', { 'X-API-KEY': apiKey }) as {
    brandID?: string; name?: string; timezone?: string; currency?: string;
  };
  if (!brand.brandID) return badInput('Omnisend did not return a brand for this API key.');
  return { accountId: brand.brandID, name: brand.name || brand.brandID, timezone: zoneOrUtc(brand.timezone), currency: brand.currency || null };
}

/**
 * Binds the provider account to the client and stores the key encrypted. Reconnecting the
 * same account replaces the key; an account bound to another client is never taken over.
 */
export async function saveEmailAccount(db: Prisma.TransactionClient, input: {
  clientId: string; platform: EmailPlatform; apiKey: string; account: EmailAccount;
}): Promise<string> {
  const { account } = input;
  // One email platform per client. Reconnecting the same account (a new key) is still allowed.
  const other = await db.integration.findFirst({
    where: {
      clientId: input.clientId,
      platform: { in: [...emailPlatforms] },
      NOT: { platform: input.platform, sourceAccountId: account.accountId },
    },
    select: { platform: true },
  });
  if (other) {
    const name = other.platform === 'klaviyo' ? 'Klaviyo' : 'Omnisend';
    return badInput(`${name} is already connected for this client. Remove it before connecting another email account.`);
  }
  const integration = await db.integration.upsert({
    where: { platform_sourceAccountId: { platform: input.platform, sourceAccountId: account.accountId } },
    create: {
      clientId: input.clientId, platform: input.platform, sourceAccountId: account.accountId,
      sourceTimezone: account.timezone, currency: account.currency,
    },
    update: {},
  });
  if (integration.clientId !== input.clientId) return forbidden();
  const stored = { encryptedApiKey: encryptSecret(input.apiKey), accountName: account.name.slice(0, 200) };
  const credential = await db.emailCredential.upsert({
    where: { integrationId: integration.id },
    create: { integrationId: integration.id, ...stored },
    update: stored,
  });
  await db.integration.update({ where: { id: integration.id }, data: { credentialRef: credential.id } });
  return integration.id;
}
