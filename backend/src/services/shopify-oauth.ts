import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '../prisma.js';
import { timezone } from '../access.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import { apiPublicUrl, redirectUri } from './public-url.js';
import { shopifyGraphql } from './shopify-orders.js';

// Read-only access: orders, products and inventory, and ShopifyQL reports (daily totals and sessions).
export const SHOPIFY_SCOPES = 'read_orders,read_products,read_inventory,read_reports';

export function isValidShopDomain(shop: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop);
}

/**
 * Accepts what people paste for a store ("my-store", "my-store.myshopify.com",
 * "https://my-store.myshopify.com/", "admin.shopify.com/store/my-store") and returns
 * "my-store.myshopify.com", or null when it is not a store address. The admin handle is
 * only a guess at the permanent domain; resolveStoreApp corrects it at install.
 */
export function normalizeShopDomain(input: string): string | null {
  const text = input.trim().toLowerCase().replace(/^https?:\/\//, '');
  const adminPath = /^admin\.shopify\.com\/store\/([^/?#]+)/.exec(text);
  const host = adminPath ? adminPath[1] : text.replace(/[/?#].*$/, '');
  const shop = host.endsWith('.myshopify.com') ? host : host + '.myshopify.com';
  return shop.length <= 100 && isValidShopDomain(shop) ? shop : null;
}

/** The values the Dev Dashboard app version needs. URLs are null until API_PUBLIC_URL is set. */
export function shopifySetupValues() {
  const base = apiPublicUrl();
  return { appUrl: base ? base + '/shopify/install' : null, redirectUrl: redirectUri('shopify'), scopes: SHOPIFY_SCOPES };
}

export function missingShopifyScopes(grantedScopes: string): string[] {
  // A write scope implies its read scope, so accept either.
  const granted = new Set(grantedScopes.split(',').map(scope => scope.trim()));
  return SHOPIFY_SCOPES.split(',').filter(read => !granted.has(read) && !granted.has(read.replace('read_', 'write_')));
}

/** Where a store is in the setup guide. Never reads or returns the secret or token themselves. */
export function shopifySetupStatus(credential: { encryptedAccessToken: string | null; grantedScopes: string | null } | null) {
  if (!credential) return 'awaiting_credentials';
  if (!credential.encryptedAccessToken) return 'awaiting_install';
  return missingShopifyScopes(credential.grantedScopes ?? '').length ? 'missing_scopes' : 'connected';
}

/** Install link to give the merchant (also the app's "App URL" in the Dev Dashboard). */
export function installUrl(shop: string): string {
  const base = apiPublicUrl();
  if (!base) throw new Error('API_PUBLIC_URL is not set');
  return new URL('/shopify/install?' + new URLSearchParams({ shop }), base).toString();
}

/** The install link was opened for a store nobody has registered yet. */
export class StoreNotRegisteredError extends Error {}

/** The merchant approved the install without every scope SHOPIFY_SCOPES asks for. */
export class MissingScopesError extends Error {}

// Each store has its own app, so credentials are looked up by shop domain.
async function findStoreApp(shop: string) {
  const integration = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    include: { shopifyCredential: true },
  });
  return integration?.enabled ? integration.shopifyCredential : null;
}

/**
 * Finds the app for a request Shopify signed. A store's admin address
 * (admin.shopify.com/store/<handle>) often differs from its permanent myshopify.com
 * domain, so a store can be registered under the wrong one. When the shop is unknown,
 * the setup still waiting for its install whose secret validates the signature is that
 * store's app: only Shopify and the app holder know the secret. That setup is moved to
 * the real domain. Unsigned requests, and connected stores, are only matched by domain.
 */
async function resolveStoreApp(query: URLSearchParams) {
  const shop = query.get('shop') ?? '';
  const known = await findStoreApp(shop);
  if (known) return known;
  if (query.get('hmac') && !await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } }, select: { id: true },
  })) {
    const waiting = await prisma.shopifyCredential.findMany({
      where: { encryptedAccessToken: null, integration: { platform: 'shopify', enabled: true } },
    });
    const matches = waiting.filter(credential => isValidShopifyHmac(query, decryptSecret(credential.encryptedClientSecret)));
    if (matches.length === 1) {
      const [credential] = matches;
      await prisma.integration.update({ where: { id: credential.integrationId }, data: { sourceAccountId: shop } });
      console.info(`Shopify setup ${credential.integrationId} moved to the store's permanent domain ${shop}`);
      return credential;
    }
  }
  throw new StoreNotRegisteredError('No enabled Shopify app is registered for ' + shop);
}

/**
 * Used by the in-app setup guide (registerShopifyStore, a client-manager-only GraphQL
 * mutation over HTTPS) and the operator CLI (scripts/register-shopify-app.ts). The client
 * secret is write-only: it is encrypted here, never returned by GraphQL and never logged.
 */
export async function registerShopifyApp(input: {
  clientId: string; shop: string; sourceTimezone: string; appClientId: string; appClientSecret: string;
}) {
  if (!isValidShopDomain(input.shop)) throw new Error('Shop must look like my-store.myshopify.com');
  return prisma.$transaction(async db => {
    const integration = await db.integration.upsert({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: input.shop } },
      create: { clientId: input.clientId, platform: 'shopify', sourceAccountId: input.shop, sourceTimezone: timezone(input.sourceTimezone) },
      update: {},
    });
    if (integration.clientId !== input.clientId) throw new Error(input.shop + ' already belongs to another client');
    const appCredentials = { clientId: input.appClientId, encryptedClientSecret: encryptSecret(input.appClientSecret) };
    // Re-registering a store (e.g. a rotated secret) clears the old token until the merchant re-installs.
    const credential = await db.shopifyCredential.upsert({
      where: { integrationId: integration.id },
      create: { integrationId: integration.id, ...appCredentials },
      update: { ...appCredentials, encryptedAccessToken: null, grantedScopes: null },
    });
    await db.integration.update({ where: { id: integration.id }, data: { credentialRef: credential.id } });
    return integration.id;
  });
}

/** `query` is the install request: just `shop` from our own link, or Shopify's signed launch parameters. */
export async function buildAuthorizeUrl(query: URLSearchParams, state: string): Promise<string> {
  const shop = query.get('shop') ?? '';
  const credential = await resolveStoreApp(query);
  const redirect = redirectUri('shopify');
  if (!redirect) throw new Error('API_PUBLIC_URL is not set');
  return `https://${shop}/admin/oauth/authorize?` + new URLSearchParams({
    client_id: credential.clientId, scope: SHOPIFY_SCOPES, redirect_uri: redirect, state,
  });
}

/** Shopify signs callback params with the app secret: sorted `key=value` pairs joined by `&`, minus `hmac`. */
export function isValidShopifyHmac(query: URLSearchParams, clientSecret: string): boolean {
  const received = Buffer.from(query.get('hmac') ?? '');
  const message = [...query].filter(([key]) => key !== 'hmac')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`).join('&');
  const expected = Buffer.from(createHmac('sha256', clientSecret).update(message).digest('hex'));
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/** Verifies the OAuth callback, trades the code for an offline token and stores it. The caller checks `state`. */
export async function completeInstall(query: URLSearchParams): Promise<string> {
  const shop = query.get('shop') ?? '';
  if (!isValidShopDomain(shop)) throw new Error('Invalid shop domain');
  const credential = await resolveStoreApp(query);
  const clientSecret = decryptSecret(credential.encryptedClientSecret);
  if (!isValidShopifyHmac(query, clientSecret)) throw new Error('Invalid Shopify signature');

  const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: credential.clientId, client_secret: clientSecret, code: query.get('code') ?? '' }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error('Shopify token exchange failed with HTTP ' + response.status);
  const { access_token: accessToken, scope } = await response.json() as { access_token: string; scope: string };
  // Keep the token even when scopes are missing, so the setup guide can say which ones to add.
  await prisma.shopifyCredential.update({
    where: { id: credential.id },
    data: { encryptedAccessToken: encryptSecret(accessToken), grantedScopes: scope },
  });
  const missing = missingShopifyScopes(scope);
  if (missing.length) throw new MissingScopesError('Store did not grant ' + missing.join(', '));
  await adoptShopSettings(credential.integrationId, shop);
  return shop;
}

/**
 * Daily boundaries must use the store's own timezone, so a fresh install takes the store's
 * timezone and currency from Shopify. Skipped once metrics exist, because changing the
 * timezone then would shift stored days. A failed lookup never fails the install.
 */
async function adoptShopSettings(integrationId: string, shop: string) {
  try {
    if (await prisma.metric.findFirst({ where: { integrationId }, select: { id: true } })) return;
    const data = await shopifyGraphql<{ shop: { ianaTimezone: string; currencyCode: string } }>(integrationId,
      '#graphql\n  query ShopSettings { shop { ianaTimezone currencyCode } }');
    await prisma.integration.update({
      where: { id: integrationId },
      data: { sourceTimezone: timezone(data.shop.ianaTimezone), currency: data.shop.currencyCode },
    });
  } catch (error) {
    console.error(`Could not read the timezone of ${shop}; keeping the registered one:`, error instanceof Error ? error.message : error);
  }
}
