import { prisma } from '../prisma.js';
import { badInput, timezone } from '../access.js';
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
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(30_000) });
  const body = await response.json() as T & { error?: { message: string } };
  if (!response.ok || body.error) throw new Error('Meta request failed: ' + (body.error?.message ?? 'HTTP ' + response.status));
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

// One agency system-user token reads every client ad account shared with the agency's Business portfolio.
async function agencyToken(): Promise<string> {
  const connection = await prisma.metaConnection.findUnique({ where: { id: 'agency' } });
  if (!connection) throw new Error('Meta is not connected yet: an admin must connect Meta in Settings');
  return decryptSecret(connection.encryptedAccessToken);
}

const actionValue = (list: MetaAction[] | undefined, type: string) => list?.find(action => action.action_type === type)?.value;

/**
 * Account-level daily insights for since..until (account dates, inclusive), following every page.
 * Results use the ad sets' own attribution settings, the same numbers Ads Manager shows by default.
 */
export async function fetchDailyInsights(integrationId: string, since: string, until: string): Promise<MetaDay[]> {
  const integration = await prisma.integration.findUniqueOrThrow({ where: { id: integrationId } });
  const rows = await graphPages<InsightRow>(graphUrl(`${integration.sourceAccountId}/insights`, {
    level: 'account', time_increment: '1', fields: INSIGHT_FIELDS,
    time_range: JSON.stringify({ since, until }), use_unified_attribution_setting: 'true',
  }), await agencyToken());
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
 * Checks the agency token with Meta, then stores it encrypted, replacing any earlier one.
 * `expiresAt` is null for system user tokens, which do not expire.
 */
export async function saveMetaToken(accessToken: string, expiresAt: Date | null = null) {
  const { name } = await graphGet<{ name: string }>(graphUrl('me', { fields: 'name' }), accessToken);
  const data = { encryptedAccessToken: encryptSecret(accessToken), name, expiresAt };
  return prisma.metaConnection.upsert({
    where: { id: 'agency' }, create: data, update: data,
    select: { name: true, updatedAt: true, expiresAt: true },
  });
}

/** Every ad account the agency token can read, each marked with the client it is already linked to. */
export async function listMetaAdAccounts() {
  const accounts = await graphPages<{ id: string; name: string; currency: string; timezone_name: string }>(
    graphUrl('me/adaccounts', { fields: 'name,currency,timezone_name', limit: '100' }), await agencyToken());
  const linked = new Map((await prisma.integration.findMany({
    where: { platform: 'meta_ads', sourceAccountId: { in: accounts.map(account => account.id) } },
    select: { sourceAccountId: true, clientId: true },
  })).map(row => [row.sourceAccountId, row.clientId]));
  return accounts.map(account => ({ id: account.id, name: account.name, currency: account.currency,
    timezone: account.timezone_name, linkedClientId: linked.get(account.id) ?? null }));
}

/** Links an ad account the agency token can read to one client, with Meta's timezone and currency. */
export async function linkMetaAdAccount(clientId: string, adAccountId: string) {
  if (!/^act_\d+$/.test(adAccountId)) return badInput('Ad account ID must look like act_123456789');
  const account = await graphGet<{ currency: string; timezone_name: string }>(
    graphUrl(adAccountId, { fields: 'currency,timezone_name' }), await agencyToken());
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
