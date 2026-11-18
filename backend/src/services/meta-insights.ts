import { prisma } from '../prisma.js';
import { badInput, managedOrganization, timezone } from '../access.js';
import { startFirstSync } from '../sync-scheduler.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import type { MetaDayValues } from './meta-metric-mapping.js';

// Pin the Graph API version so Meta schema changes arrive only when we bump it.
export const META_GRAPH_VERSION = 'v26.0';
const INSIGHT_FIELDS = 'spend,impressions,clicks,inline_link_clicks,reach,actions,action_values,account_currency';

interface MetaAction { action_type: string; value: string }
interface InsightRow {
  date_start: string; account_currency: string;
  spend?: string; impressions?: string; clicks?: string; inline_link_clicks?: string; reach?: string;
  actions?: MetaAction[]; action_values?: MetaAction[];
}
export interface MetaDay { date: string; currency: string; values: MetaDayValues }

function graphUrl(path: string, params: Record<string, string>): URL {
  const url = new URL(`https://graph.facebook.com/${META_GRAPH_VERSION}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url;
}

// The token travels in a header so it never lands in a URL or a log line.
async function graphGet<T>(url: URL | string, token: string): Promise<T> {
  const target = new URL(url);
  if (target.origin !== 'https://graph.facebook.com') throw new Error('Unexpected Meta API URL');
  target.searchParams.delete('access_token');
  const response = await fetch(target, { headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  const body = await response.json() as T & { error?: { message: string } };
  if (!response.ok || body.error) throw new Error('Meta request failed: ' + (body.error?.message?.replaceAll(token, '[redacted]') ?? 'HTTP ' + response.status));
  return body;
}

/** Every row of a paged Graph API list. */
async function graphPages<T>(first: URL, token: string): Promise<T[]> {
  const rows: T[] = [];
  let next: URL | string | undefined = first;
  while (next) {
    const page: { data: T[]; paging?: { next?: string } } = await graphGet(next, token);
    rows.push(...page.data);
    next = page.paging?.next;
  }
  return rows;
}

// Each organization's own token reads the ad accounts shared with it. There is no shared fallback.
async function organizationToken(organizationId: string): Promise<string> {
  const connection = await prisma.metaConnection.findUnique({ where: { organizationId } });
  if (!connection) throw new Error('Meta is not connected yet: an owner or admin must connect Meta for this organization in Settings');
  return decryptSecret(connection.encryptedAccessToken);
}

const actionValue = (list: MetaAction[] | undefined, type: string) => list?.find(action => action.action_type === type)?.value;

/**
 * Account-level daily insights for since..until (account dates, inclusive), following every page.
 * Results use the ad sets' own attribution settings, the same numbers Ads Manager shows by default.
 */
export async function fetchDailyInsights(integrationId: string, since: string, until: string): Promise<MetaDay[]> {
  const integration = await prisma.integration.findUniqueOrThrow({
    where: { id: integrationId }, include: { client: { select: { organizationId: true } } },
  });
  const rows = await graphPages<InsightRow>(graphUrl(`${integration.sourceAccountId}/insights`, {
    level: 'account', time_increment: '1', fields: INSIGHT_FIELDS,
    time_range: JSON.stringify({ since, until }), use_unified_attribution_setting: 'true',
  }), await organizationToken(integration.client.organizationId));
  return rows.map(row => ({ date: row.date_start, currency: row.account_currency, values: {
    spend: row.spend, impressions: row.impressions, clicks: row.clicks,
    linkClicks: row.inline_link_clicks, reach: row.reach,
    landingPageViews: actionValue(row.actions, 'landing_page_view'),
    contentViews: actionValue(row.actions, 'omni_view_content'),
    addsToCart: actionValue(row.actions, 'omni_add_to_cart'),
    checkoutsInitiated: actionValue(row.actions, 'omni_initiated_checkout'),
    conversions: actionValue(row.actions, 'omni_purchase'),
    conversionValue: actionValue(row.action_values, 'omni_purchase'),
  } }));
}

/**
 * Checks an organization's token with Meta, then stores it encrypted, replacing its earlier one.
 * `expiresAt` is null for system user tokens, which do not expire.
 */
export async function saveMetaToken(userId: string, organizationId: string, accessToken: string, expiresAt: Date | null = null) {
  const { name } = await graphGet<{ name: string }>(graphUrl('me', { fields: 'name' }), accessToken);
  const data = { encryptedAccessToken: encryptSecret(accessToken), name, expiresAt };
  const connection = await prisma.$transaction(async db => {
    // Membership may have changed while Meta verified the token.
    await managedOrganization({ userId }, organizationId, db);
    return db.metaConnection.upsert({
      where: { organizationId }, create: { organizationId, ...data }, update: data,
      select: { name: true, updatedAt: true, expiresAt: true },
    });
  });
  // Ad accounts linked before this token was saved sync now, not at the next daily run.
  const linked = await prisma.integration.findMany({
    where: { platform: 'meta_ads', client: { organizationId } }, select: { id: true },
  });
  void startFirstSync(linked.map(row => row.id));
  return connection;
}

/** Every ad account the organization's token can read, marked with the organization's client it is linked to. */
export async function listMetaAdAccounts(organizationId: string) {
  const accounts = await graphPages<{ id: string; name: string; currency: string; timezone_name: string }>(
    graphUrl('me/adaccounts', { fields: 'name,currency,timezone_name', limit: '100' }), await organizationToken(organizationId));
  // Links in other organizations stay hidden; linking such an account fails as already linked.
  const linked = new Map((await prisma.integration.findMany({
    where: { platform: 'meta_ads', sourceAccountId: { in: accounts.map(account => account.id) }, client: { organizationId } },
    select: { sourceAccountId: true, clientId: true },
  })).map(row => [row.sourceAccountId, row.clientId]));
  return accounts.map(account => ({ id: account.id, name: account.name, currency: account.currency,
    timezone: account.timezone_name, linkedClientId: linked.get(account.id) ?? null }));
}

/** Links an ad account the client's organization token can read to the client, with Meta's timezone and currency. */
export async function linkMetaAdAccount({ id: clientId, organizationId }: { id: string; organizationId: string }, adAccountId: string) {
  if (!/^act_\d+$/.test(adAccountId)) return badInput('Ad account ID must look like act_123456789');
  const account = await graphGet<{ currency: string; timezone_name: string }>(
    graphUrl(adAccountId, { fields: 'currency,timezone_name' }), await organizationToken(organizationId));
  const sourceTimezone = timezone(account.timezone_name);
  const where = { platform_sourceAccountId: { platform: 'meta_ads', sourceAccountId: adAccountId } };
  const existing = await prisma.integration.findUnique({ where });
  if (existing && existing.clientId !== clientId) return badInput('This ad account is already linked to another client');
  // Stored days are keyed in the account timezone, so it must never change under them.
  if (existing && existing.sourceTimezone !== sourceTimezone) {
    return badInput(`Integration timezone ${existing.sourceTimezone} does not match the ad account's ${sourceTimezone}`);
  }
  return prisma.integration.upsert({
    where, update: { currency: account.currency },
    create: { clientId, platform: 'meta_ads', sourceAccountId: adAccountId, sourceTimezone, currency: account.currency },
  });
}
