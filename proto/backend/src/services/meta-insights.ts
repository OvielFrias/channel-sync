import { prisma } from '../prisma.js';
import { timezone } from '../access.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import type { MetaDayValues } from './meta-metric-mapping.js';

// Pin the Graph API version so Meta schema changes arrive only when we bump it.
const META_GRAPH_VERSION = 'v26.0';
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

const actionValue = (list: MetaAction[] | undefined, type: string) => list?.find(action => action.action_type === type)?.value;

/**
 * Account-level daily insights for since..until (account dates, inclusive), following every page.
 * Results use the ad sets' own attribution settings, the same numbers Ads Manager shows by default.
 */
export async function fetchDailyInsights(integrationId: string, since: string, until: string): Promise<MetaDay[]> {
  const integration = await prisma.integration.findUniqueOrThrow({
    where: { id: integrationId }, include: { metaCredential: true },
  });
  if (!integration.metaCredential) throw new Error('Meta ad account is not connected yet: run meta:register first');
  const token = decryptSecret(integration.metaCredential.encryptedAccessToken);

  const days: MetaDay[] = [];
  let next: URL | string | undefined = graphUrl(`${integration.sourceAccountId}/insights`, {
    level: 'account', time_increment: '1', fields: INSIGHT_FIELDS,
    time_range: JSON.stringify({ since, until }), use_unified_attribution_setting: 'true',
  });
  while (next) {
    const page: { data: InsightRow[]; paging?: { next?: string } } = await graphGet(next, token);
    for (const row of page.data) {
      days.push({ date: row.date_start, currency: row.account_currency, values: {
        spend: row.spend, impressions: row.impressions, clicks: row.clicks,
        linkClicks: row.inline_link_clicks, reach: row.reach,
        landingPageViews: actionValue(row.actions, 'landing_page_view'),
        contentViews: actionValue(row.actions, 'omni_view_content'),
        addsToCart: actionValue(row.actions, 'omni_add_to_cart'),
        checkoutsInitiated: actionValue(row.actions, 'omni_initiated_checkout'),
        conversions: actionValue(row.actions, 'omni_purchase'),
        conversionValue: actionValue(row.action_values, 'omni_purchase'),
      } });
    }
    next = page.paging?.next;
  }
  return days;
}

/**
 * Checks the token against the ad account, then saves the account (timezone and currency
 * from Meta) and the encrypted token. Re-running for the same account replaces the token.
 */
export async function registerMetaAccount(input: { clientId: string; adAccountId: string; accessToken: string }) {
  if (!/^act_\d+$/.test(input.adAccountId)) throw new Error('Ad account ID must look like act_123456789');
  const account = await graphGet<{ name: string; currency: string; timezone_name: string }>(
    graphUrl(input.adAccountId, { fields: 'name,currency,timezone_name' }), input.accessToken);
  const sourceTimezone = timezone(account.timezone_name);
  const existing = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'meta_ads', sourceAccountId: input.adAccountId } },
  });
  if (existing && existing.clientId !== input.clientId) throw new Error('This ad account belongs to another client');
  // Stored days are keyed in the account timezone, so it must never change under them.
  if (existing && existing.sourceTimezone !== sourceTimezone) {
    throw new Error(`Integration timezone ${existing.sourceTimezone} does not match the ad account's ${sourceTimezone}`);
  }
  const encryptedAccessToken = encryptSecret(input.accessToken);
  const integration = await prisma.integration.upsert({
    where: { platform_sourceAccountId: { platform: 'meta_ads', sourceAccountId: input.adAccountId } },
    create: { clientId: input.clientId, platform: 'meta_ads', sourceAccountId: input.adAccountId,
      sourceTimezone, currency: account.currency, metaCredential: { create: { encryptedAccessToken } } },
    update: { currency: account.currency,
      metaCredential: { upsert: { create: { encryptedAccessToken }, update: { encryptedAccessToken } } } },
  });
  return { integrationId: integration.id, accountName: account.name };
}
