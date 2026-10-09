import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '../prisma.js';
import { timezone } from '../access.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import { apiPublicUrl, redirectUri } from './public-url.js';

// Read-only access: orders, products and inventory, and ShopifyQL reports (daily totals and sessions).
export const SHOPIFY_SCOPES = 'read_orders,read_products,read_inventory,read_reports';

export function isValidShopDomain(shop: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop);
}

/** Install link to give the merchant (also the app's "App URL" in the Dev Dashboard). */
export function installUrl(shop: string): string {
  const base = apiPublicUrl();
  if (!base) throw new Error('API_PUBLIC_URL is not set');
  return new URL('/shopify/install?' + new URLSearchParams({ shop }), base).toString();
}

/** The install link was opened for a store nobody has run `shopify:register` for yet. */
export class StoreNotRegisteredError extends Error {}

// Each store has its own app, so credentials are looked up by shop domain.
async function findStoreApp(shop: string) {
  const integration = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    include: { shopifyCredential: true },
  });
  if (!integration?.enabled || !integration.shopifyCredential) {
    throw new StoreNotRegisteredError('No enabled Shopify app is registered for ' + shop);
  }
  return integration.shopifyCredential;
}

/**
 * Local operator workflow only (scripts/register-shopify-app.ts). Never route
 * this through GraphQL: the client secret must not travel through public inputs.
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

export async function buildAuthorizeUrl(shop: string, state: string): Promise<string> {
  const credential = await findStoreApp(shop);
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
  const credential = await findStoreApp(shop);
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
  // A write scope implies its read scope, so accept either.
  const granted = new Set(scope.split(','));
  const missing = SHOPIFY_SCOPES.split(',').filter(read => !granted.has(read) && !granted.has(read.replace('read_', 'write_')));
  if (missing.length) throw new Error('Store did not grant ' + missing.join(', '));
  await prisma.shopifyCredential.update({
    where: { id: credential.id },
    data: { encryptedAccessToken: encryptSecret(accessToken), grantedScopes: scope },
  });
  return shop;
}
