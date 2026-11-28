import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { prisma } from '../prisma.js';
import { Prisma } from '../../generated/client.js';
import { timezone } from '../access.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import { apiPublicUrl } from './public-url.js';
import { startFirstSync } from '../sync-scheduler.js';
import { invalidateInventoryScans } from './shopify-inventory-scans.js';
import { invalidateBusinessHealthReads } from './client-business-health.js';
import { clientDataRemoved } from './client-data-revision.js';

/** After a store's token is cleared or its data erased: drop what was read from the old installation. */
function dropStoreReads(integrationId: string, clientId: string) {
  invalidateInventoryScans(integrationId);
  invalidateBusinessHealthReads(clientId);
}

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
  // From checkPendingErasure, run before the caller's transaction; needed only when an erasure is pending.
  erasureCheck?: ErasureCheck;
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
    // An erasure waiting on the old token is settled first, as Shopify confirmed it (checkPendingErasure).
    if (!sameApp && existing?.erasurePendingAt) await applyErasureCheck(tx, integration.id, integration.clientId, input.erasureCheck ?? null);
    const credential = await tx.shopifyCredential.upsert({
      where: { integrationId: integration.id },
      create: { integrationId: integration.id, ...appCredentials },
      // A new app drops the old token, and with it any uninstall or erasure check that was waiting on it.
      update: sameApp ? appCredentials : {
        ...appCredentials, encryptedAccessToken: null, grantedScopes: null, uninstallPendingAt: null, erasurePendingAt: null,
      },
    });
    await tx.integration.update({ where: { id: integration.id }, data: { credentialRef: credential.id } });
    return integration.id;
  };

  if (db) return register(db);
  const integrationId = await prisma.$transaction(register);
  dropStoreReads(integrationId, input.clientId);
  return integrationId;
}

/**
 * Whether registering these app credentials for a store would replace its app (and so its token). A
 * save that keeps the app needs no erasure check; registerShopifyApp decides again inside its transaction.
 */
export async function replacesStoreApp(shop: string, appClientId: string | null, appClientSecret: string | null): Promise<boolean> {
  const existing = await prisma.shopifyCredential.findFirst({
    where: { integration: { platform: 'shopify', sourceAccountId: shop } },
    select: { clientId: true, encryptedClientSecret: true },
  });
  if (!existing) return false;
  return !(existing.clientId === appClientId && (appClientId === null || storedSecretMatches(existing.encryptedClientSecret, appClientSecret)));
}

/** A deferred erasure checked with Shopify before the token it waits on is replaced. */
export type ErasureCheck = { token: string | null; erasurePendingAt: Date | null; erase: boolean } | null;

export class ErasureUnconfirmedError extends Error {
  constructor() { super('Shopify could not confirm whether the previous installation was removed. Try again in a few minutes.'); }
}

/**
 * Before a reinstall or an app change replaces a store's token, settles an erasure that waits on it the
 * same way reconcileUninstalls would: erase only if Shopify rejects the old token (401), drop the
 * erasure as stale if Shopify still accepts it. When Shopify gives no answer the erasure stays pending
 * and ErasureUnconfirmedError is thrown, so nothing is replaced. Runs outside any transaction; the
 * caller's transaction checks the credential still matches (assertErasureCheck).
 */
export async function checkPendingErasure(shop: string): Promise<ErasureCheck> {
  const credential = await prisma.shopifyCredential.findFirst({
    where: { integration: { platform: 'shopify', sourceAccountId: shop } },
    select: { encryptedAccessToken: true, erasurePendingAt: true },
  });
  if (!credential?.erasurePendingAt) return null;
  const token = credential.encryptedAccessToken;
  // With no token there is nothing to confirm against; as in reconcileUninstalls the erasure is dropped.
  if (!token) return { token, erasurePendingAt: credential.erasurePendingAt, erase: false };
  const installation = await shopifyShopQuery(shop, decryptSecret(token));
  if (installation.state === 'unknown') throw new ErasureUnconfirmedError();
  return { token, erasurePendingAt: credential.erasurePendingAt, erase: installation.state === 'revoked' };
}

/** Inside the replacing transaction: applies a checked erasure, or refuses if the credential changed since. */
async function applyErasureCheck(db: Prisma.TransactionClient, integrationId: string, clientId: string, check: ErasureCheck) {
  const current = await db.shopifyCredential.findUnique({ where: { integrationId }, select: { encryptedAccessToken: true, erasurePendingAt: true } });
  if (!current?.erasurePendingAt) return;
  if (!check || check.token !== current.encryptedAccessToken || check.erasurePendingAt?.getTime() !== current.erasurePendingAt.getTime()) {
    throw new ErasureUnconfirmedError();
  }
  if (check.erase) await eraseShop(db, integrationId, clientId);
  else console.warn('Dropping a deferred Shopify shop/redact: the previous token was not confirmed revoked');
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
  // Binds later app/uninstalled webhooks to this store (uninstalledShop). An install still completes without it.
  const shopifyShopId = (await shopifyShopQuery(shop, accessToken)).id ?? null;
  if (!shopifyShopId) console.warn('Shopify shop id unavailable at install; uninstall webhooks fall back to the shop domain');
  const where = {
    id: registration.id, clientId: registration.clientId, encryptedClientSecret: registration.encryptedClientSecret,
    integration: { id: registration.integrationId, platform: 'shopify', sourceAccountId: shop, enabled: true },
  };
  // An erasure still waiting on the old token is settled with Shopify before that token is replaced.
  let erasureCheck: ErasureCheck;
  try {
    erasureCheck = await checkPendingErasure(shop);
  } catch (error) {
    if (error instanceof ErasureUnconfirmedError) throw new ShopifyInstallError('failed', error.message);
    throw error;
  }
  const saved = await prisma.$transaction(async db => {
    const pending = await db.shopifyCredential.findFirst({ where: { ...where, erasurePendingAt: { not: null } }, select: { integration: { select: { clientId: true } } } });
    if (pending) await applyErasureCheck(db, registration.integrationId, pending.integration.clientId, erasureCheck);
    // A verified reinstall starts a new lifecycle: privacy webhooks apply again after a shop erasure.
    return db.shopifyCredential.updateMany({
      where,
      data: {
        encryptedAccessToken: encryptSecret(accessToken), grantedScopes: scope, shopErasedAt: null, uninstallPendingAt: null, erasurePendingAt: null,
        ...(shopifyShopId ? { shopifyShopId } : {}),
      },
    });
  });
  if (!saved.count) throw new ShopifyInstallError('failed', 'Store registration changed during installation. Restart the connection.');
  const { clientId } = await prisma.integration.findUniqueOrThrow({ where: { id: registration.integrationId }, select: { clientId: true } });
  dropStoreReads(registration.integrationId, clientId);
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

type PrivacyPayload = {
  shop_domain?: unknown;
  customer?: { id?: unknown } | null;
  orders_to_redact?: unknown;
  orders_requested?: unknown;
  data_request?: { id?: unknown } | null;
};

/**
 * Parses a signed webhook body, keeping every number as its exact source text. Shopify IDs can pass
 * Number.MAX_SAFE_INTEGER, and JSON.parse would round them before they could be checked.
 */
export function parseSignedJson(rawBody: Buffer | undefined): unknown {
  if (!rawBody) return null;
  try {
    return JSON.parse(rawBody.toString(), (_key, value, context?: { source?: string }) =>
      typeof value === 'number' && context?.source !== undefined ? context.source : value);
  } catch {
    return null;
  }
}

// Shopify sends numeric IDs, read as their source text by parseSignedJson; anything else is ignored.
function shopifyNumericId(value: unknown): string | null {
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) ? value : null;
}

/**
 * Shopify's X-Shopify-Webhook-Id as a receipt key, or null. Ids are UUIDs; anything else, including an
 * overlong id, is refused rather than shortened, so two deliveries never share a receipt.
 */
export function shopifyDeliveryId(value: string | null | undefined): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : null;
}

/**
 * Writes an id-only receipt, in one statement so concurrent deliveries cannot both pass. False when the
 * receipt already exists: that delivery or request was handled before.
 */
async function recordReceipt(db: Db | typeof prisma, shop: string, kind: 'delivery' | 'data_request', id: string, topic: string): Promise<boolean> {
  const createdAt = new Date();
  return await db.$executeRaw`INSERT OR IGNORE INTO "ShopifyWebhookDelivery" ("shop", "kind", "webhookId", "topic", "createdAt") VALUES (${shop}, ${kind}, ${id}, ${topic}, ${createdAt})` === 1;
}

function orderGids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.map(shopifyNumericId).filter((id): id is string => id !== null);
  return [...new Set(ids)].map(id => `gid://shopify/Order/${id}`);
}

// SQLite caps bound parameters per statement, so long ID lists are read and written in batches.
const ID_BATCH = 500;
function batches<T>(items: T[]): T[][] {
  return Array.from({ length: Math.ceil(items.length / ID_BATCH) }, (_, i) => items.slice(i * ID_BATCH, (i + 1) * ID_BATCH));
}

export const SHOPIFY_DATA_REQUEST_METRIC_TYPE = 'privacy';
export const SHOPIFY_DATA_REQUEST_METRIC_KEY = 'shopify_customer_data_request';

/** A data request alert's subjectKey: the store's integration and Shopify's request id. */
export const dataRequestKey = (integrationId: string, requestId: string) => integrationId + ':' + requestId;
export function parseDataRequestKey(key: string): { integrationId: string; requestId: string } | null {
  const match = /^([^:]+):(\d{1,20})$/.exec(key);
  return match ? { integrationId: match[1], requestId: match[2] } : null;
}

const has = (payload: PrivacyPayload, key: keyof PrivacyPayload) => Object.hasOwn(payload, key);

/**
 * The signed body as the payload for `topic`, or null. The body names its store (shop_domain) and
 * has a shape of its own per topic, and both are signed; the topic and shop headers are not. So a
 * signed body for one store or topic cannot be replayed as another, such as a customer request
 * re-sent as shop/redact.
 */
function privacyPayload(shop: string, topic: string, rawBody: Buffer | undefined): PrivacyPayload | null {
  const parsed = parseSignedJson(rawBody);
  const payload = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as PrivacyPayload : null;
  const shaped = payload && payload.shop_domain === shop && (
    topic === 'shop/redact'
      ? !has(payload, 'customer') && !has(payload, 'orders_to_redact') && !has(payload, 'orders_requested') && !has(payload, 'data_request')
      : topic === 'customers/redact'
        ? Array.isArray(payload.orders_to_redact) && !has(payload, 'orders_requested') && !has(payload, 'data_request')
        : Array.isArray(payload.orders_requested) && !!payload.data_request && !has(payload, 'orders_to_redact'));
  if (!shaped) {
    console.warn(`Ignoring Shopify ${topic} webhook whose signed body does not match its store and topic`);
    return null;
  }
  return payload;
}

/**
 * app/uninstalled sends the Shop resource, and stores on the platform app share one signing secret
 * while the shop header is unsigned. So the signed body must name this store: by the Shopify shop id
 * recorded at install or by the next order sync, or, until then, by an exact myshopify_domain. A
 * delivery naming neither (Shopify can send the domain as null) is ignored for a store with no
 * recorded id; Shopify revokes the token itself on uninstall, so the stored copy is only stale.
 */
function uninstalledShop(shop: string, rawBody: Buffer | undefined, recordedShopId: string | null): boolean {
  const parsed = parseSignedJson(rawBody);
  const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  // A privacy body re-sent under this topic is not an uninstall.
  const privacyKeys = ['shop_domain', 'customer', 'orders_to_redact', 'orders_requested', 'data_request'];
  if (!body || privacyKeys.some(key => Object.hasOwn(body, key))) {
    console.warn('Ignoring Shopify app/uninstalled webhook whose signed body is not a shop');
    return false;
  }
  const id = shopifyNumericId(body.id);
  // The Shop resource always carries its id.
  if (!id) {
    console.warn('Ignoring Shopify app/uninstalled webhook without a shop id');
    return false;
  }
  const domain = typeof body.myshopify_domain === 'string' ? body.myshopify_domain : null;
  const named = recordedShopId ? id === recordedShopId : domain === shop;
  if (!named || (domain !== null && domain !== shop)) {
    console.warn('Ignoring Shopify app/uninstalled webhook whose signed body names another store');
    return false;
  }
  return true;
}

type Db = Prisma.TransactionClient;

/**
 * Stored orders of this integration for a customer and/or a list of order IDs, leaving out redacted
 * orders. With `ownedBy`, an order named by ID is kept only when it is stored under exactly this
 * customer: one under a different customer is counted in `conflicts`, and one stored without a
 * customer is left out too (shopifyDataRequestReview lists it for a manager), so a data request never
 * returns an order that may be someone else's.
 */
async function matchingOrders(db: Db, integrationId: string, customerId: string | null, orderIds: string[], ownedBy = false) {
  const found = new Map<string, { id: string; shopifyId: string }>();
  let conflicts = 0;
  if (customerId) {
    for (const order of await db.shopifyOrder.findMany({ where: { integrationId, customerId, customerRedacted: false }, select: { id: true, shopifyId: true } })) {
      found.set(order.id, order);
    }
  }
  for (const batch of batches(orderIds)) {
    for (const order of await db.shopifyOrder.findMany({
      where: { integrationId, shopifyId: { in: batch }, customerRedacted: false }, select: { id: true, shopifyId: true, customerId: true },
    })) {
      if (ownedBy && (customerId === null || order.customerId !== customerId)) {
        if (!found.has(order.id) && order.customerId !== null) conflicts++;
        continue;
      }
      found.set(order.id, { id: order.id, shopifyId: order.shopifyId });
    }
  }
  return Object.assign([...found.values()], { conflicts });
}

/**
 * Erases what ChannelSync holds for a store: orders, metrics, markers, data requests and their alerts,
 * and the token. Keeps the app configuration for reconnection and sets shopErasedAt.
 */
async function eraseShop(db: Db, integrationId: string, clientId: string): Promise<number> {
  const integration = { id: integrationId, client: { id: clientId } };
  const requests = await db.shopifyDataRequest.findMany({ where: { integrationId: integration.id }, select: { requestId: true } });
  for (const batch of batches(requests.map(request => dataRequestKey(integration.id, request.requestId)))) {
    await db.notification.deleteMany({
      where: { clientId: integration.client.id, metricType: SHOPIFY_DATA_REQUEST_METRIC_TYPE, subjectKey: { in: batch } },
    });
  }
  const { count } = await db.metric.deleteMany({ where: { integrationId: integration.id } });
  await db.shopifyOrder.deleteMany({ where: { integrationId: integration.id } });
  await db.shopifyOrderSync.deleteMany({ where: { integrationId: integration.id } });
  await db.shopifyRedactedCustomer.deleteMany({ where: { integrationId: integration.id } });
  await db.shopifyRedactedOrder.deleteMany({ where: { integrationId: integration.id } });
  await db.shopifyDataRequest.deleteMany({ where: { integrationId: integration.id } });
  // The client's Business Health snapshot and alerts hold this store's sales, products and stock.
  await clientDataRemoved(db, [clientId]);
  invalidateBusinessHealthReads(clientId);
  // The marker holds no customer data. Until a verified reinstall clears it (completeInstall), late
  // or retried privacy deliveries for this store write nothing (shopErased).
  await db.shopifyCredential.updateMany({
    where: { integrationId: integration.id },
    data: { encryptedAccessToken: null, grantedScopes: null, shopErasedAt: new Date() },
  });
  return count;
}

/**
 * Applies Shopify privacy and app-lifecycle webhooks. Customer redaction removes the customer from
 * stored orders, remembers the customer and the named orders so later syncs leave them out, and
 * scrubs them from recorded data requests. A data request is recorded once per Shopify request and
 * raised as an alert, with no customer or order IDs in it, to the client's team; managers download
 * the export (shopifyDataRequestExport) and send it to the store owner. Shop redaction clears the
 * stored Shopify data, requests, their alerts and the token, keeping app configuration for
 * reconnection.
 */
export async function applyShopifyWebhook(shop: string, topic: string, rawBody?: Buffer, webhookId?: string): Promise<number> {
  const privacy = privacyTopics.has(topic);
  if (!privacy && topic !== 'app/uninstalled') return 0;
  const payload = privacy ? privacyPayload(shop, topic, rawBody) : null;
  if (privacy && !payload) return 0;

  const integration = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    select: {
      id: true, client: { select: { id: true, organizationId: true } },
      shopifyCredential: { select: { shopifyShopId: true, encryptedAccessToken: true } },
    },
  });
  if (!integration) {
    // A verified data request for a store not connected here is acknowledged too, so it leaves its
    // id-only receipt: a retry after the store connects must not create a request then.
    // The same holds for a customer redaction, by its delivery id.
    const requestId = topic === 'customers/data_request' ? shopifyNumericId(payload!.data_request?.id) : null;
    // And for a shop erasure: acknowledged now, its retry must not erase a store connected later.
    const deliveryId = topic === 'customers/redact' || topic === 'shop/redact' ? shopifyDeliveryId(webhookId) : null;
    if (requestId) await recordReceipt(prisma, shop, 'data_request', requestId, topic);
    else if (deliveryId) await recordReceipt(prisma, shop, 'delivery', deliveryId, topic);
    return 0;
  }
  if (topic === 'app/uninstalled' && !uninstalledShop(shop, rawBody, integration.shopifyCredential?.shopifyShopId ?? null)) return 0;

  if (topic === 'shop/redact') {
    const outcome = await prisma.$transaction(async db => {
      // Shopify retries a delivery with the same webhook id. One already applied is never applied again,
      // even after the store reinstalled, when it would erase the new installation's data. Shopify always
      // sends the id; without one the erasure could not be recognised on a retry, so it is not applied.
      const deliveryId = shopifyDeliveryId(webhookId);
      if (!deliveryId) {
        console.warn('Ignoring a Shopify shop/redact delivery without a valid webhook id');
        return { erased: 0, deferred: false, applied: false };
      }
      // Keyed by the store's domain, not the integration, so the record outlives removing and reconnecting the store.
      if (!await recordReceipt(db, shop, 'delivery', deliveryId, topic)) {
        console.warn('Ignoring a repeated Shopify shop/redact delivery');
        return { erased: 0, deferred: false, applied: false };
      }
      // The delivery id is not signed, so it alone cannot tell a stale erasure of an earlier installation
      // from one for the store as it is now. Shopify erases after an uninstall, which revokes the token:
      // with no token stored, the erasure applies now; with one, it waits until Shopify confirms that
      // token revoked (reconcileUninstalls), and a token Shopify still accepts means the erasure is stale.
      const credential = await db.shopifyCredential.findUnique({ where: { integrationId: integration.id }, select: { encryptedAccessToken: true } });
      if (credential?.encryptedAccessToken) {
        await db.shopifyCredential.update({ where: { integrationId: integration.id }, data: { erasurePendingAt: new Date() } });
        return { erased: 0, deferred: true, applied: false };
      }
      return { erased: await eraseShop(db, integration.id, integration.client.id), deferred: false, applied: true };
    });
    // Started once the marker is committed, so the check always sees it.
    if (outcome.deferred) scheduleUninstallChecks();
    // Only an erasure that was applied (and committed) stops scans; an ignored retry leaves a new installation's alone.
    if (outcome.applied) dropStoreReads(integration.id, integration.client.id);
    return outcome.erased;
  }

  if (topic === 'customers/redact') {
    const id = shopifyNumericId(payload!.customer?.id);
    const customerId = id ? `gid://shopify/Customer/${id}` : null;
    const orderIds = orderGids(payload!.orders_to_redact);
    if (!customerId && !orderIds.length) return 0;
    // Without Shopify's delivery id a retry could not be recognised, so the redaction is not applied
    // (the server refuses such a delivery before it gets here).
    const deliveryId = shopifyDeliveryId(webhookId);
    if (!deliveryId) {
      console.warn('Ignoring a Shopify customers/redact delivery without a valid webhook id');
      return 0;
    }
    return prisma.$transaction(async db => {
      // An id-only receipt per delivery (Shopify's webhook id) outlives erasure and reinstall, so a retry
      // of a redaction already handled never stores its customer or order IDs again. Written even while
      // the shop is erased, since that delivery is acknowledged too.
      if (!await recordReceipt(db, shop, 'delivery', deliveryId, topic)) return 0;
      // After a shop erasure nothing of this store is stored, and a late delivery must not add markers.
      if (await shopErased(db, integration.id)) return 0;
      if (customerId) {
        const key = { integrationId: integration.id, customerId };
        await db.shopifyRedactedCustomer.upsert({ where: { integrationId_customerId: key }, create: key, update: {} });
      }
      // The orders Shopify names are redacted whether or not they are synced yet.
      for (const batch of batches(orderIds)) {
        const rows = Prisma.join(batch.map(orderId => Prisma.sql`(${integration.id}, ${orderId})`));
        await db.$executeRaw`INSERT OR IGNORE INTO "ShopifyRedactedOrder" ("integrationId", "orderId") VALUES ${rows}`;
      }
      const orders = await matchingOrders(db, integration.id, customerId, orderIds);
      for (const batch of batches(orders.map(order => order.id))) {
        await db.shopifyOrder.updateMany({ where: { id: { in: batch } }, data: { customerId: null, customerRedacted: true } });
      }
      // A file downloaded before this redaction that held what it removed no longer matches the data,
      // so markShopifyDataRequestSent refuses it; files of other requests stay valid.
      // Recorded data requests keep no trace of the customer or these orders.
      const redactedOrders = new Set([...orderIds, ...orders.map(order => order.shopifyId)]);
      const requests = await db.shopifyDataRequest.findMany({ where: { integrationId: integration.id } });
      for (const request of requests) {
        const requested = JSON.parse(request.requestedOrderIds) as string[];
        const kept = requested.filter(orderId => !redactedOrders.has(orderId));
        const customerMatches = customerId !== null && request.customerId === customerId;
        // The request was for this customer, so every order it names is theirs, synced yet or not.
        if (customerMatches) kept.length = 0;
        if (customerMatches || kept.length !== requested.length) {
          await db.shopifyDataRequest.update({
            where: { integrationId_requestId: { integrationId: integration.id, requestId: request.requestId } },
            // The download is kept: markShopifyDataRequestSent rebuilds the file and refuses it only if
            // its content changed (an order already left out of it changes nothing).
            // The stored review list keeps no redacted order either.
            data: {
              customerId: customerMatches ? null : request.customerId, requestedOrderIds: JSON.stringify(kept),
              ...(request.exportReviewIds ? { exportReviewIds: JSON.stringify((JSON.parse(request.exportReviewIds) as string[]).filter(orderId => kept.includes(orderId))) } : {}),
            },
          });
        }
      }
      return orders.length;
    });
  }

  if (topic === 'customers/data_request') {
    const requestId = shopifyNumericId(payload!.data_request?.id);
    if (!requestId) {
      console.warn('Ignoring Shopify data request without a request id');
      return 0;
    }
    const id = shopifyNumericId(payload!.customer?.id);
    // Shopify can name the customer by email only. ChannelSync stores no emails, so such a request is
    // recorded for a manager to verify with the store owner, and releases no order data (the export
    // lists no orders without a customer id).
    const named = id ? `gid://shopify/Customer/${id}` : null;
    const key = dataRequestKey(integration.id, requestId);
    try {
      return await prisma.$transaction(async db => {
        // A receipt per store and request id, with no customer data, outlives erasure and reinstall, so a
        // retry of a request already acknowledged never brings its identifiers or alert back. It is written
        // even while the shop is erased, since that delivery is acknowledged too.
        if (!await recordReceipt(db, shop, 'data_request', requestId, topic)) return 0;
        if (await shopErased(db, integration.id)) return 0;
        // A customer or order already redacted is not stored again by a later request.
        const customerRedacted = !!named && !!await db.shopifyRedactedCustomer.findUnique({
          where: { integrationId_customerId: { integrationId: integration.id, customerId: named } },
        });
        const customerId = customerRedacted ? null : named;
        const requested: string[] = [];
        // A request for an erased or unidentified customer keeps none of the orders it names.
        for (const batch of customerId ? batches(orderGids(payload!.orders_requested)) : []) {
          // Named in an earlier redaction, or stored and redacted through its customer.
          const redacted = new Set([
            ...(await db.shopifyRedactedOrder.findMany({ where: { integrationId: integration.id, orderId: { in: batch } }, select: { orderId: true } }))
              .map(row => row.orderId),
            ...(await db.shopifyOrder.findMany({ where: { integrationId: integration.id, shopifyId: { in: batch }, customerRedacted: true }, select: { shopifyId: true } }))
              .map(row => row.shopifyId),
          ]);
          requested.push(...batch.filter(orderId => !redacted.has(orderId)));
        }
        const matched = customerId ? await matchingOrders(db, integration.id, customerId, requested, true) : Object.assign([], { conflicts: 0 });
        const held = matched.length;
        await db.shopifyDataRequest.create({
          data: { integrationId: integration.id, requestId, customerId, requestedOrderIds: JSON.stringify(requested), customerUnidentified: !named },
        });
        await db.notification.create({
          data: {
            organizationId: integration.client.organizationId,
            clientId: integration.client.id,
            severity: 'WARNING',
            title: 'Shopify customer data request',
            // No customer or order IDs here: alerts are listed to the whole client team.
            message: !named
              ? 'Shopify named this customer without a customer ID, so ChannelSync cannot tell which orders are theirs and the export lists none. '
                + 'Verify the request with the store owner and answer it within 30 days, then mark it sent.'
              : (held ? `ChannelSync stores ${held} of this customer's orders. ` : 'ChannelSync stores none of this customer\'s orders. ')
              + (matched.conflicts ? `${matched.conflicts} requested order${matched.conflicts === 1 ? ' is' : 's are'} stored under a different customer and left out; check with the store owner. ` : '')
              + 'A manager downloads the export from this alert, sends it to the store owner within 30 days of the request, then marks it sent.',
            metricType: SHOPIFY_DATA_REQUEST_METRIC_TYPE,
            metricKey: SHOPIFY_DATA_REQUEST_METRIC_KEY,
            subjectKey: key,
            currentValue: BigInt(held),
            valueScale: 0,
            sourceAt: new Date(),
            dedupeKey: 'shopify-data-request:' + key,
          },
        });
        return held;
      });
    } catch (error) {
      // Shopify retries deliveries; the first one already recorded this request.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      return 0;
    }
  }

  if (topic === 'app/uninstalled') {
    const token = integration.shopifyCredential?.encryptedAccessToken;
    if (!token) return 0;
    // Asking Shopify can take longer than its webhook deadline, so the check is recorded here and runs
    // after the delivery is acknowledged (reconcileUninstalls), with retries and again at startup.
    await prisma.shopifyCredential.updateMany({
      where: { integrationId: integration.id, encryptedAccessToken: token },
      data: { uninstallPendingAt: new Date() },
    });
    // The token is cleared, and scans stopped, once Shopify confirms the uninstall (reconcileUninstalls).
    scheduleUninstallChecks();
  }
  return 0;
}

// Delays between uninstall check attempts; the last repeats while any check is still pending.
const UNINSTALL_RETRY_MS = [0, 30_000, 5 * 60_000, 30 * 60_000];
const uninstallLoop: { timer?: NodeJS.Timeout; running: boolean; rerun: boolean } = { running: false, rerun: false };

/**
 * One loop settles pending uninstall checks: now, then on a capped backoff for as long as any stays
 * pending, so an unreachable Shopify or a 403 is retried. A request while a pass is running (a new
 * uninstall) makes the loop run again at once when that pass ends, instead of waiting out a backoff.
 * Called after an uninstall delivery and at startup.
 */
export function scheduleUninstallChecks() {
  if (uninstallLoop.running) {
    uninstallLoop.rerun = true;
    return;
  }
  runUninstallLoop(0);
}

function runUninstallLoop(attempt: number) {
  clearTimeout(uninstallLoop.timer);
  uninstallLoop.timer = setTimeout(async () => {
    uninstallLoop.running = true;
    try {
      await reconcileUninstalls();
    } catch (error) {
      console.error('Shopify uninstall check failed:', error instanceof Error ? error.message : error);
    }
    const pending = await prisma.shopifyCredential.count({ where: { OR: [{ uninstallPendingAt: { not: null } }, { erasurePendingAt: { not: null } }] } }).catch(() => 1);
    uninstallLoop.running = false;
    const rerun = uninstallLoop.rerun;
    uninstallLoop.rerun = false;
    if (rerun) runUninstallLoop(0);
    else if (pending) runUninstallLoop(attempt + 1);
  }, UNINSTALL_RETRY_MS[Math.min(attempt, UNINSTALL_RETRY_MS.length - 1)]).unref();
}

/**
 * Settles every pending app/uninstalled. An uninstall can arrive after the store reinstalled, and the
 * shop id survives a reinstall. Shopify revokes the token on uninstall, so a token Shopify rejects (401)
 * is cleared, and only that exact token; a token it accepts belongs to a newer installation and is
 * kept. Anything else leaves the check pending for the next attempt. Returns how many were settled.
 */
export async function reconcileUninstalls(): Promise<number> {
  const pending = await prisma.shopifyCredential.findMany({
    where: { OR: [{ uninstallPendingAt: { not: null } }, { erasurePendingAt: { not: null } }] },
    select: {
      integrationId: true, encryptedAccessToken: true, uninstallPendingAt: true, erasurePendingAt: true,
      integration: { select: { sourceAccountId: true, clientId: true } },
    },
  });
  let settled = 0;
  for (const credential of pending) {
    const token = credential.encryptedAccessToken;
    // The exact markers checked: an uninstall or erasure recorded while Shopify was being asked stays pending.
    const where = {
      integrationId: credential.integrationId, encryptedAccessToken: token,
      uninstallPendingAt: credential.uninstallPendingAt, erasurePendingAt: credential.erasurePendingAt,
    };
    // A revoked token is cleared (or the store erased): scans of that installation stop, results are dropped.
    const settle = async (revoked: boolean, confirmedByShopify: boolean) => {
      const count = await apply(revoked, confirmedByShopify);
      if (count && revoked) dropStoreReads(credential.integrationId, credential.integration.clientId);
      return count;
    };
    const apply = async (revoked: boolean, confirmedByShopify: boolean) => {
      if (revoked && confirmedByShopify && credential.erasurePendingAt) {
        // The installation the erasure was for is gone: erase, with the token, in one transaction.
        return prisma.$transaction(async db => {
          if (!(await db.shopifyCredential.updateMany({ where, data: { uninstallPendingAt: null, erasurePendingAt: null } })).count) return 0;
          await eraseShop(db, credential.integrationId, credential.integration.clientId);
          return 1;
        });
      }
      const data = revoked
        ? { encryptedAccessToken: null, grantedScopes: null, uninstallPendingAt: null, erasurePendingAt: null }
        : { uninstallPendingAt: null, erasurePendingAt: null };
      if (credential.erasurePendingAt) {
        console.warn(revoked
          ? 'Dropping a deferred Shopify shop/redact: the token was removed here, so Shopify cannot confirm the uninstall'
          : 'Ignoring a Shopify shop/redact: the store is installed again');
      }
      return (await prisma.shopifyCredential.updateMany({ where, data })).count;
    };
    if (!token) {
      // Nothing to ask Shopify with. A pending uninstall is moot; a deferred erasure needs a 401 and is dropped.
      settled += await settle(true, false);
      continue;
    }
    let installation: Awaited<ReturnType<typeof shopifyShopQuery>>;
    try {
      installation = await shopifyShopQuery(credential.integration.sourceAccountId, decryptSecret(token));
    } catch (error) {
      // One store's failure (say, a token that no longer decrypts) leaves its check pending and the rest go on.
      console.error('Shopify uninstall check failed for one store:', error instanceof Error ? error.message : error);
      continue;
    }
    if (installation.state === 'unknown') continue;
    if (installation.state === 'live' && credential.uninstallPendingAt) console.warn('Keeping the Shopify token after app/uninstalled: the store is installed again');
    settled += await settle(installation.state === 'revoked', true);
  }
  return settled;
}

async function shopErased(db: Db, integrationId: string): Promise<boolean> {
  const credential = await db.shopifyCredential.findUnique({ where: { integrationId }, select: { shopErasedAt: true } });
  if (credential?.shopErasedAt) console.warn('Ignoring a Shopify privacy webhook for a store whose data was erased');
  return !!credential?.shopErasedAt;
}

type StoredDataRequest = {
  integrationId: string; requestId: string; customerId: string | null; requestedOrderIds: string;
  customerUnidentified: boolean; createdAt: Date;
};

const exportJson = (value: unknown, space?: number) =>
  JSON.stringify(value, (_, each) => typeof each === 'bigint' ? each.toString() : each, space);
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
/** Rows sorted by their whole content, an order that does not depend on how they were stored. */
const canonical = <T>(rows: T[]) => rows.map(row => [exportJson(row), row] as const).sort((a, b) => compareText(a[0], b[0])).map(([, row]) => row);

/**
 * The file for one data request as stored now, and its revision: the same content gives the same
 * revision, and any change (a redaction, a sync that adds an order) gives another.
 */
async function dataRequestFile(db: Db, request: StoredDataRequest, shop: string): Promise<{ content: object; revision: string; ordersToReview: string[] }> {
  const { integrationId, requestId } = request;
  {
    // Without a customer id (named by email only, or redacted since) no order can be attributed to the request.
    const matched = request.customerId
      ? await matchingOrders(db, integrationId, request.customerId, JSON.parse(request.requestedOrderIds) as string[], true)
      : Object.assign([], { conflicts: 0 });
    const orders = [];
    for (const batch of batches(matched.map(order => order.id))) {
      orders.push(...await db.shopifyOrder.findMany({
        where: { id: { in: batch } },
        orderBy: { processedAt: 'asc' },
        select: {
          shopifyId: true, createdAt: true, processedAt: true, cancelledAt: true, test: true, currency: true,
          lines: { omit: { id: true, orderId: true } },
          refunds: { omit: { id: true, orderId: true }, include: { lines: { omit: { id: true, refundId: true, orderLineId: true } } } },
        },
      }));
    }
    // Order totals (with tax and shipping) and discounts are stored as metrics keyed by order, not on the order rows.
    const totals = new Map<string, { metricKey: string; value: string; currency: string }[]>();
    for (const batch of batches(orders.map(order => 'order:' + order.shopifyId.split('/').pop()))) {
      for (const metric of await db.metric.findMany({
        where: { integrationId, granularity: 'event', isMock: false, sourceKey: { in: batch } },
        orderBy: [{ sourceKey: 'asc' }, { metricKey: 'asc' }],
        select: { sourceKey: true, metricKey: true, valueScaled: true, scale: true, currency: true },
      })) {
        const list = totals.get(metric.sourceKey) ?? [];
        list.push({ metricKey: metric.metricKey, value: decimalString(metric.valueScaled, metric.scale), currency: metric.currency });
        totals.set(metric.sourceKey, list);
      }
    }
    // Refund amounts are stored as refund_amount metrics keyed by refund.
    const refundAmounts = new Map<string, { value: string; currency: string }>();
    const refundKeys = orders.flatMap(order => order.refunds.map(refund => 'refund:' + refund.shopifyId.split('/').pop()));
    for (const batch of batches(refundKeys)) {
      for (const metric of await db.metric.findMany({
        where: { integrationId, metricKey: 'refund_amount', isMock: false, sourceKey: { in: batch } },
        select: { sourceKey: true, valueScaled: true, scale: true, currency: true },
      })) refundAmounts.set(metric.sourceKey, { value: decimalString(metric.valueScaled, metric.scale), currency: metric.currency });
    }
    // Every array in a stable order, so the same stored records always give the same file and revision.
    // Refund amounts stored for these orders before their refund details were (the metrics sync saved the
    // amount, the order history sync has not stored the refund yet): listed by refund, without details.
    const detailed = new Set(refundKeys);
    const amountsOnly = new Map<string, { refundId: string; amount: { value: string; currency: string } }[]>();
    for (const batch of batches(orders.map(order => 'order:' + order.shopifyId.split('/').pop()))) {
      for (const metric of await db.metric.findMany({
        where: { integrationId, metricKey: 'refund_amount', isMock: false, parentKey: { in: batch } },
        select: { sourceKey: true, parentKey: true, valueScaled: true, scale: true, currency: true },
      })) {
        if (detailed.has(metric.sourceKey) || !metric.parentKey) continue;
        const list = amountsOnly.get(metric.parentKey) ?? [];
        list.push({ refundId: 'gid://shopify/Refund/' + metric.sourceKey.slice('refund:'.length), amount: { value: decimalString(metric.valueScaled, metric.scale), currency: metric.currency } });
        amountsOnly.set(metric.parentKey, list);
      }
    }
    const withTotals = orders.map(order => ({
      ...order,
      lines: canonical(order.lines),
      totals: canonical(totals.get('order:' + order.shopifyId.split('/').pop()) ?? []),
      refundAmountsWithoutDetails: canonical(amountsOnly.get('order:' + order.shopifyId.split('/').pop()) ?? []),
      refunds: [...order.refunds].sort((a, b) => compareText(a.shopifyId, b.shopifyId)).map(refund => ({
        ...refund, lines: canonical(refund.lines), amount: refundAmounts.get('refund:' + refund.shopifyId.split('/').pop()) ?? null,
      })),
    })).sort((a, b) => compareText(a.processedAt.toISOString(), b.processedAt.toISOString()) || compareText(a.shopifyId, b.shopifyId));
    const content = {
      shop, requestId, receivedAt: request.createdAt.toISOString(), customerId: request.customerId,
      note: 'Shopify order data stored by ChannelSync for this request. ChannelSync does not store customer names, emails or addresses.',
      orders: withTotals,
      ...(request.customerId ? {} : {
        verify: request.customerUnidentified
          ? 'Shopify named this customer without a customer ID. ChannelSync cannot attribute orders to them; confirm the request with the store owner.'
          : 'This customer\'s data was redacted, so ChannelSync holds no data it can attribute to them; tell the store owner.',
      }),
      ...(matched.conflicts ? { ordersLeftOut: `${matched.conflicts} requested order(s) are stored under a different customer and are not included.` } : {}),
    };
    const ordersToReview = [...await reviewOrders(db, request)].sort();
    return { content, ordersToReview, revision: createHash('sha256').update(exportJson(content)).digest('hex').slice(0, 32) };
  }
}

/**
 * Everything ChannelSync stores for one data request, as the JSON a manager sends the store owner.
 * Built from what is stored now, so data redacted since the request is not included. Downloading
 * records exportedAt and the file's revision; the request stays open until a manager marks it sent
 * (markShopifyDataRequestSent). Orders whose owner cannot be verified are never in the file
 * (shopifyDataRequestReview lists them for the manager).
 */
export async function shopifyDataRequestExport(integrationId: string, requestId: string): Promise<string> {
  return (await shopifyDataRequestDownload(integrationId, requestId))?.file ?? '';
}

/**
 * The file, its revision and the orders for the manager to review, read in one transaction, so the
 * review list always belongs to the file (a redaction cannot land between them).
 */
export async function shopifyDataRequestDownload(integrationId: string, requestId: string, authorize?: (db: Db) => Promise<unknown>) {
  return prisma.$transaction(async db => {
    // The caller's right to the request is checked in the same transaction that reads it.
    await authorize?.(db);
    const request = await db.shopifyDataRequest.findUnique({ where: { integrationId_requestId: { integrationId, requestId } } });
    if (!request) return null;
    // The store's domain as it is now, as markShopifyDataRequestSent reads it when it rebuilds the file.
    const { sourceAccountId: shop } = await db.integration.findUniqueOrThrow({ where: { id: integrationId }, select: { sourceAccountId: true } });
    const { content, revision: digest, ordersToReview } = await dataRequestFile(db, request, shop);
    // The content digest plus an id for this download: only the latest download can mark the request
    // sent, so a manager whose review list was replaced by a later download cannot use theirs.
    const revision = digest + '.' + randomBytes(8).toString('hex');
    await db.shopifyDataRequest.update({
      where: { integrationId_requestId: { integrationId, requestId } },
      data: { exportedAt: new Date(), exportRevision: revision, exportReviewIds: JSON.stringify(ordersToReview) },
    });
    return { file: exportJson({ ...content, exportRevision: revision }, 2), exportRevision: revision, ordersToReview };
  });
}

/**
 * Requested orders ChannelSync cannot confirm belong to the customer: held only as totals (their history
 * sync failed), or stored without a customer. For the manager only: they are not in the file, since
 * forwarding their IDs would confirm ChannelSync holds data for orders that may be someone else's.
 */
export async function shopifyDataRequestReview(integrationId: string, requestId: string): Promise<string[]> {
  return prisma.$transaction(async db => {
    const request = await db.shopifyDataRequest.findUnique({ where: { integrationId_requestId: { integrationId, requestId } } });
    return request ? reviewOrders(db, request) : [];
  });
}

async function reviewOrders(db: Db, request: StoredDataRequest): Promise<string[]> {
  const { integrationId } = request;
  {
    if (!request.customerId) return [];
    const needsReview: string[] = [];
    for (const batch of batches(JSON.parse(request.requestedOrderIds) as string[])) {
      const rows = await db.shopifyOrder.findMany({ where: { integrationId, shopifyId: { in: batch } }, select: { shopifyId: true, customerId: true, customerRedacted: true } });
      const stored = new Set([
        ...rows.map(row => row.shopifyId),
        ...(await db.shopifyRedactedOrder.findMany({ where: { integrationId, orderId: { in: batch } }, select: { orderId: true } })).map(row => row.orderId),
      ]);
      // Stored without a customer (and not redacted): ChannelSync cannot tell whose order it is.
      const customerless = new Set(rows.filter(row => row.customerId === null && !row.customerRedacted).map(row => row.shopifyId));
      const missing = batch.filter(orderId => !stored.has(orderId));
      // Held as the order's own totals, or as a refund of it (a refund metric names its order).
      const missingKeys = missing.map(orderId => 'order:' + orderId.split('/').pop());
      const withMetrics = new Set((await db.metric.findMany({
        where: { integrationId, isMock: false, OR: [{ sourceKey: { in: missingKeys } }, { parentKey: { in: missingKeys } }] },
        select: { sourceKey: true, parentKey: true },
      })).map(metric => metric.sourceKey.startsWith('order:') ? metric.sourceKey : metric.parentKey ?? ''));
      needsReview.push(...batch.filter(orderId => customerless.has(orderId) || (missing.includes(orderId) && withMetrics.has('order:' + orderId.split('/').pop()))));
    }
    return needsReview;
  }
}

/** A stored scaled integer as decimal text, e.g. 12345 at scale 2 is "123.45". */
function decimalString(scaled: bigint, scale: number): string {
  const negative = scaled < 0n;
  const digits = (negative ? -scaled : scaled).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale ? digits.slice(digits.length - scale).replace(/0+$/, '') : '';
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '');
}

/**
 * Records that a manager sent the export to the store owner, and resolves the request's alert.
 * exportRevision is the one in the file that was sent. It must be the latest download's and match the
 * file as it would be built now, so a file downloaded before a redaction, a later download or a sync
 * that changed the data cannot be the one marked sent. Returns false for an unknown request.
 */
export async function markShopifyDataRequestSent(integrationId: string, requestId: string, exportRevision: string, authorize?: (db: Db) => Promise<unknown>): Promise<boolean> {
  return prisma.$transaction(async db => {
    await authorize?.(db);
    const key = { integrationId_requestId: { integrationId, requestId } };
    const request = await db.shopifyDataRequest.findUnique({ where: key });
    if (!request) return false;
    if (!request.exportedAt || !request.exportRevision || request.exportRevision !== exportRevision) throw new ShopifyDataRequestNotExportedError();
    const { sourceAccountId: shop } = await db.integration.findUniqueOrThrow({ where: { id: integrationId }, select: { sourceAccountId: true } });
    // Throwing rolls the transaction back, so nothing is written here: the stored revision stays, and
    // keeps being refused for as long as the data differs from what it was built from.
    const current = await dataRequestFile(db, request, shop);
    if (current.revision !== exportRevision.split('.')[0]) throw new ShopifyDataRequestNotExportedError();
    // An order that joined the manager's review list since that download is something new to check.
    const reviewed = new Set(JSON.parse(request.exportReviewIds ?? '[]') as string[]);
    if (current.ordersToReview.some(orderId => !reviewed.has(orderId))) throw new ShopifyDataRequestNotExportedError();
    const now = new Date();
    if (!request.sentAt) await db.shopifyDataRequest.update({ where: key, data: { sentAt: now } });
    await db.notification.updateMany({
      where: { metricType: SHOPIFY_DATA_REQUEST_METRIC_TYPE, subjectKey: dataRequestKey(integrationId, requestId), resolvedAt: null },
      data: { resolvedAt: now },
    });
    return true;
  });
}

export class ShopifyDataRequestNotExportedError extends Error {
  constructor() { super('Download the latest export before marking the request sent'); }
}

/**
 * Asks Shopify which shop a token belongs to. 'live' with the numeric shop id when Shopify accepts the
 * token, 'revoked' on 401 (the token is no longer valid), 'unknown' for anything else, including 403,
 * which Shopify also returns for reasons other than an uninstall.
 */
export async function shopifyShopQuery(shop: string, accessToken: string): Promise<{ state: 'live' | 'revoked' | 'unknown'; id?: string }> {
  try {
    const response = await fetch(`https://${shop}/admin/api/2026-10/graphql.json`, {
      redirect: 'error', method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
      body: JSON.stringify({ query: '{ shop { id } }' }),
    });
    if (response.status === 401) return { state: 'revoked' };
    if (!response.ok) return { state: 'unknown' };
    const gid = ((await response.json()) as { data?: { shop?: { id?: unknown } } }).data?.shop?.id;
    const match = typeof gid === 'string' ? /^gid:\/\/shopify\/Shop\/([1-9]\d{0,19})$/.exec(gid) : null;
    return match ? { state: 'live', id: match[1] } : { state: 'unknown' };
  } catch {
    return { state: 'unknown' };
  }
}
