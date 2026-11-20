import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '../prisma.js';
import type { Prisma } from '../../generated/client.js';
import { timezone } from '../access.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import { apiPublicUrl } from './public-url.js';
import { startFirstSync } from '../sync-scheduler.js';

// Read-only access: orders, products and inventory, and ShopifyQL reports (daily totals and sessions).
export const SHOPIFY_SCOPES = 'read_orders,read_products,read_inventory,read_reports';
export const SHOPIFY_ALL_ORDERS_SCOPE = 'read_all_orders';

/** Off until Shopify approves read_all_orders for the app. */
export function requestsShopifyAllOrders(): boolean {
  return process.env.SHOPIFY_REQUEST_ALL_ORDERS?.trim() === 'true';
}

export function hasShopifyAllOrders(scopes: string | null): boolean {
  return scopes?.split(',').some(scope => scope.trim() === SHOPIFY_ALL_ORDERS_SCOPE) ?? false;
}

export function isValidShopDomain(shop: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop);
}

/** Accepts a full admin URL, a myshopify domain, or a bare handle. */
export function normalizeShopDomain(input: string): string {
  let shop = input.trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/, 1)[0]
    .replace(/\.+$/, '');
  if (shop && !shop.includes('.')) shop += '.myshopify.com';
  return shop;
}

function oauthBase(): string | null {
  return apiPublicUrl() ?? null;
}

function oauthUrl(path: string): string {
  const base = oauthBase();
  if (!base) throw new Error('API_PUBLIC_URL is not set');
  return base + path;
}

/** Admin-facing values to paste into the Shopify Dev Dashboard. Null without a public URL. */
export function shopifySetupInfo() {
  const base = oauthBase();
  return {
    platformAppConfigured: platformAppConfigured(),
    oauthPublicUrl: base,
    appUrl: base ? base + '/shopify/install' : null,
    redirectUrl: base ? base + '/shopify/callback' : null,
    webhookUrl: base ? base + '/shopify/webhooks' : null,
  };
}

/** The agency-wide public/unlisted app, configured once through env. */
export function platformAppConfigured(): boolean {
  return !!(process.env.SHOPIFY_APP_CLIENT_ID?.trim() && process.env.SHOPIFY_APP_CLIENT_SECRET?.trim());
}

/** Install link to give the merchant (also the app's "App URL" in the Dev Dashboard). */
export function installUrl(shop: string): string {
  return oauthUrl('/shopify/install?' + new URLSearchParams({ shop }));
}

/** The install link was opened for a store nobody has connected yet. */
export class StoreNotRegisteredError extends Error {}

export type ShopifyInstallReason = 'invalid_signature' | 'missing_scopes' | 'failed';
export class ShopifyInstallError extends Error {
  constructor(readonly reason: ShopifyInstallReason, message: string) {
    super(message);
  }
}

interface StoreApp {
  registration: StoredCredential;
  clientId: string;
  clientSecret: string;
}

type StoredCredential = { id: string; integrationId: string; clientId: string | null; encryptedClientSecret: string | null };

// Per-store custom app when present, otherwise the platform app. A credential row
// with both app fields null means the store uses the platform app.
async function findStoreApp(shop: string, includeDisabled = false): Promise<StoreApp> {
  const integration = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    include: { shopifyCredential: true },
  });
  if (!integration?.shopifyCredential || (!includeDisabled && !integration.enabled)) {
    throw new StoreNotRegisteredError('No enabled Shopify app is registered for ' + shop);
  }
  return storeApp(integration.shopifyCredential, shop);
}

/** The handle in Shopify's signed `host` parameter (base64 of "admin.shopify.com/store/<handle>"), or null. */
function adminHandle(query: URLSearchParams): string | null {
  const host = Buffer.from(query.get('host') ?? '', 'base64').toString('utf8');
  return /^admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)$/i.exec(host)?.[1].toLowerCase() ?? null;
}

/**
 * Finds the app for a request Shopify signed. A store's admin address
 * (admin.shopify.com/store/<handle>) often differs from its permanent myshopify.com
 * domain, so a store can be connected as <handle>.myshopify.com, and Shopify always
 * signs with the permanent one. When the shop is unknown, a store still waiting for
 * its install is moved to the real domain only if Shopify's signed `host` names its
 * handle and its own app secret validates the signature. Unsigned requests, connected
 * stores, and stores on the shared platform app are only matched by domain.
 */
async function resolveStoreApp(query: URLSearchParams): Promise<StoreApp> {
  const shop = query.get('shop') ?? '';
  try {
    return await findStoreApp(shop);
  } catch (error) {
    const handle = adminHandle(query);
    if (!(error instanceof StoreNotRegisteredError) || !query.get('hmac') || !handle) throw error;
    const taken = await prisma.integration.findUnique({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } }, select: { id: true },
    });
    if (taken) throw error;
    const waiting = await prisma.shopifyCredential.findMany({
      where: {
        encryptedAccessToken: null, clientId: { not: null }, encryptedClientSecret: { not: null },
        integration: { platform: 'shopify', enabled: true, sourceAccountId: `${handle}.myshopify.com` },
      },
    });
    const matches = waiting.filter(credential => {
      try {
        return isValidShopifyHmac(query, decryptSecret(credential.encryptedClientSecret!));
      } catch {
        return false;
      }
    });
    if (matches.length !== 1) throw error;
    const [credential] = matches;
    await prisma.integration.update({ where: { id: credential.integrationId }, data: { sourceAccountId: shop } });
    console.info(`Shopify store ${credential.integrationId} moved to its permanent domain ${shop}`);
    return storeApp(credential, shop);
  }
}

function storeApp(credential: StoredCredential, shop: string): StoreApp {
  if (credential.clientId && credential.encryptedClientSecret) {
    return {
      registration: credential,
      clientId: credential.clientId,
      clientSecret: decryptSecret(credential.encryptedClientSecret),
    };
  }
  if (credential.clientId || credential.encryptedClientSecret) {
    throw new StoreNotRegisteredError('Shopify app credentials are incomplete for ' + shop);
  }
  if (!platformAppConfigured()) {
    throw new StoreNotRegisteredError('No platform Shopify app is configured for ' + shop);
  }
  return {
    registration: credential,
    clientId: process.env.SHOPIFY_APP_CLIENT_ID!.trim(),
    clientSecret: process.env.SHOPIFY_APP_CLIENT_SECRET!.trim(),
  };
}

const privacyTopics = new Set(['shop/redact', 'customers/redact', 'customers/data_request']);

/** The app secret used to verify this store's webhooks, or null for an unknown store. */
export async function shopifyWebhookSecret(shop: string, topic: string): Promise<string | null> {
  const privacy = privacyTopics.has(topic);
  if (!privacy && topic !== 'app/uninstalled') return null;
  try {
    return (await findStoreApp(shop, privacy)).clientSecret;
  } catch (error) {
    // Shopify sends privacy webhooks for every store that installed the platform app, including
    // stores never connected here. They are still checked with the platform secret, so a forged
    // one gets a 401 and a genuine one is acknowledged with nothing to apply.
    if (error instanceof StoreNotRegisteredError) return privacy && platformAppConfigured() ? process.env.SHOPIFY_APP_CLIENT_SECRET!.trim() : null;
    throw error;
  }
}

function storedSecretMatches(encrypted: string | null, secret: string | null): boolean {
  if (!encrypted || !secret) return false;
  try {
    return decryptSecret(encrypted) === secret;
  } catch {
    // An unreadable stored secret cannot be assumed to match.
    return false;
  }
}

/**
 * Registers one store and its app credentials. Called by the admin mutation and
 * the optional scripts/register-shopify-app.ts operations tool.
 */
export async function registerShopifyApp(input: {
  clientId: string; shop: string; sourceTimezone: string;
  appClientId?: string | null; appClientSecret?: string | null;
}, db?: Prisma.TransactionClient) {
  if (!isValidShopDomain(input.shop)) throw new Error('Shop must look like my-store.myshopify.com');
  const appClientId = input.appClientId?.trim() || null;
  const appClientSecret = input.appClientSecret?.trim() || null;
  if (!!appClientId !== !!appClientSecret) {
    throw new Error('Provide both the Shopify app client ID and secret, or neither to use the platform app');
  }
  if (!appClientId && !platformAppConfigured()) {
    throw new StoreNotRegisteredError('No platform Shopify app is configured');
  }

  const register = async (tx: Prisma.TransactionClient) => {
    const integration = await tx.integration.upsert({
      where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: input.shop } },
      create: { clientId: input.clientId, platform: 'shopify', sourceAccountId: input.shop, sourceTimezone: timezone(input.sourceTimezone) },
      update: {},
    });
    if (integration.clientId !== input.clientId) throw new Error(input.shop + ' already belongs to another client');
    const existing = await tx.shopifyCredential.findUnique({ where: { integrationId: integration.id } });
    const sameApp = !!existing && existing.clientId === appClientId
      && (appClientId === null || storedSecretMatches(existing.encryptedClientSecret, appClientSecret));
    // Only a changed app identity invalidates the install; re-creating the link for
    // the same app must not silently disconnect a working store.
    const appCredentials = {
      clientId: appClientId,
      encryptedClientSecret: appClientSecret ? encryptSecret(appClientSecret) : null,
    };
    const credential = await tx.shopifyCredential.upsert({
      where: { integrationId: integration.id },
      create: { integrationId: integration.id, ...appCredentials },
      update: sameApp ? appCredentials : { ...appCredentials, encryptedAccessToken: null, grantedScopes: null },
    });
    await tx.integration.update({ where: { id: integration.id }, data: { credentialRef: credential.id } });
    return integration.id;
  };

  return db ? register(db) : prisma.$transaction(register);
}

/** `query` is the install request: just `shop` from our own link, or Shopify's signed launch parameters. */
export async function buildAuthorizeUrl(query: URLSearchParams, state: string): Promise<string> {
  const shop = query.get('shop') ?? '';
  const app = await resolveStoreApp(query);
  const scope = requestsShopifyAllOrders()
    ? SHOPIFY_SCOPES + ',' + SHOPIFY_ALL_ORDERS_SCOPE
    : SHOPIFY_SCOPES;
  return `https://${shop}/admin/oauth/authorize?` + new URLSearchParams({
    client_id: app.clientId, scope, redirect_uri: oauthUrl('/shopify/callback'), state,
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
  if (!isValidShopDomain(shop)) throw new ShopifyInstallError('failed', 'Invalid shop domain');
  const app = await resolveStoreApp(query);
  if (!isValidShopifyHmac(query, app.clientSecret)) {
    throw new ShopifyInstallError('invalid_signature', 'Invalid Shopify signature');
  }

  const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
    redirect: 'error',
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, code: query.get('code') ?? '' }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new ShopifyInstallError('failed', 'Shopify token exchange failed with HTTP ' + response.status);
  const { access_token: accessToken, scope } = await response.json() as { access_token: string; scope: string };
  // A write scope implies its read scope, so accept either.
  const granted = new Set(scope.split(','));
  const missing = SHOPIFY_SCOPES.split(',').filter(read => !granted.has(read) && !granted.has(read.replace('read_', 'write_')));
  if (missing.length) throw new ShopifyInstallError('missing_scopes', 'Store did not grant ' + missing.join(', '));
  // An operator may disable the store or replace its app while Shopify responds.
  const registration = app.registration;
  const saved = await prisma.shopifyCredential.updateMany({
    where: {
      id: registration.id, clientId: registration.clientId, encryptedClientSecret: registration.encryptedClientSecret,
      integration: { id: registration.integrationId, platform: 'shopify', sourceAccountId: shop, enabled: true },
    },
    data: { encryptedAccessToken: encryptSecret(accessToken), grantedScopes: scope },
  });
  if (!saved.count) throw new ShopifyInstallError('failed', 'Store registration changed during installation. Restart the connection.');
  void startFirstSync([registration.integrationId]);
  return shop;
}

/** Verifies a webhook body with the app secret: base64 HMAC-SHA256 of the raw bytes. */
export function isValidShopifyWebhookHmac(rawBody: Buffer, hmac: string | undefined, clientSecret: string): boolean {
  if (!hmac) return false;
  const received = Buffer.from(hmac);
  const expected = Buffer.from(createHmac('sha256', clientSecret).update(rawBody).digest('base64'));
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/**
 * Applies Shopify privacy and app-lifecycle webhooks. Customer IDs on orders
 * are removed on customer redaction. Shop redaction clears the stored Shopify
 * data and token while keeping app configuration available for reconnection.
 */
export async function applyShopifyWebhook(shop: string, topic: string, rawBody?: Buffer): Promise<number> {
  const privacy = privacyTopics.has(topic);
  if (!privacy && topic !== 'app/uninstalled') return 0;
  const payload = privacy && rawBody
    ? JSON.parse(rawBody.toString()) as { shop_domain?: unknown; customer?: { id?: number | string } } | null
    : null;
  if (payload?.shop_domain !== undefined && payload.shop_domain !== shop) {
    console.warn('Ignoring Shopify privacy webhook with mismatched shop domain');
    return 0;
  }
  if (topic === 'customers/data_request') return 0;

  const integration = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    select: { id: true },
  });
  if (!integration) return 0;

  if (topic === 'shop/redact') {
    const deleted = await prisma.$transaction(async db => {
      const { count } = await db.metric.deleteMany({ where: { integrationId: integration.id } });
      await db.shopifyOrder.deleteMany({ where: { integrationId: integration.id } });
      await db.shopifyOrderSync.deleteMany({ where: { integrationId: integration.id } });
      await db.shopifyRedactedCustomer.deleteMany({ where: { integrationId: integration.id } });
      await db.shopifyCredential.updateMany({
        where: { integrationId: integration.id },
        data: { encryptedAccessToken: null, grantedScopes: null },
      });
      return count;
    });
    return deleted;
  }

  if (topic === 'customers/redact') {
    const id = payload?.customer?.id;
    if ((typeof id === 'number' && Number.isSafeInteger(id)) || (typeof id === 'string' && /^\d+$/.test(id))) {
      const customerId = `gid://shopify/Customer/${id}`;
      const key = { integrationId: integration.id, customerId };
      const [, { count }] = await prisma.$transaction([
        prisma.shopifyRedactedCustomer.upsert({
          where: { integrationId_customerId: key }, create: key, update: {},
        }),
        prisma.shopifyOrder.updateMany({
          where: key, data: { customerId: null, customerRedacted: true },
        }),
      ]);
      return count;
    }
  }

  if (topic === 'app/uninstalled') {
    await prisma.shopifyCredential.updateMany({
      where: { integrationId: integration.id },
      data: { encryptedAccessToken: null, grantedScopes: null },
    });
  }
  return 0;
}
