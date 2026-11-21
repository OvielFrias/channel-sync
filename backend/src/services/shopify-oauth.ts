import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '../prisma.js';
import { Prisma } from '../../generated/client.js';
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
  // Binds later app/uninstalled webhooks to this store (uninstalledShop). An install still completes without it.
  const shopifyShopId = await fetchShopId(shop, accessToken);
  if (!shopifyShopId) console.warn('Shopify shop id unavailable at install; uninstall webhooks fall back to the shop domain');
  const saved = await prisma.shopifyCredential.updateMany({
    where: {
      id: registration.id, clientId: registration.clientId, encryptedClientSecret: registration.encryptedClientSecret,
      integration: { id: registration.integrationId, platform: 'shopify', sourceAccountId: shop, enabled: true },
    },
    data: { encryptedAccessToken: encryptSecret(accessToken), grantedScopes: scope, ...(shopifyShopId ? { shopifyShopId } : {}) },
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
 * orders. With `ownedBy`, an order named by ID that is stored under a different customer, or under
 * any customer when the request names none, is left out and counted in `conflicts`, so a data
 * request never returns another customer's order.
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
      if (ownedBy && order.customerId !== null && order.customerId !== customerId) {
        if (!found.has(order.id)) conflicts++;
        continue;
      }
      found.set(order.id, { id: order.id, shopifyId: order.shopifyId });
    }
  }
  return Object.assign([...found.values()], { conflicts });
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
export async function applyShopifyWebhook(shop: string, topic: string, rawBody?: Buffer): Promise<number> {
  const privacy = privacyTopics.has(topic);
  if (!privacy && topic !== 'app/uninstalled') return 0;
  const payload = privacy ? privacyPayload(shop, topic, rawBody) : null;
  if (privacy && !payload) return 0;

  const integration = await prisma.integration.findUnique({
    where: { platform_sourceAccountId: { platform: 'shopify', sourceAccountId: shop } },
    select: { id: true, client: { select: { id: true, organizationId: true } }, shopifyCredential: { select: { shopifyShopId: true } } },
  });
  if (!integration) return 0;
  if (topic === 'app/uninstalled' && !uninstalledShop(shop, rawBody, integration.shopifyCredential?.shopifyShopId ?? null)) return 0;

  if (topic === 'shop/redact') {
    const deleted = await prisma.$transaction(async db => {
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
      await db.shopifyCredential.updateMany({
        where: { integrationId: integration.id },
        data: { encryptedAccessToken: null, grantedScopes: null },
      });
      return count;
    });
    return deleted;
  }

  if (topic === 'customers/redact') {
    const id = shopifyNumericId(payload!.customer?.id);
    const customerId = id ? `gid://shopify/Customer/${id}` : null;
    const orderIds = orderGids(payload!.orders_to_redact);
    if (!customerId && !orderIds.length) return 0;
    return prisma.$transaction(async db => {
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
            data: { customerId: customerMatches ? null : request.customerId, requestedOrderIds: JSON.stringify(kept) },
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
    // Shopify always names the customer; without one, ownership of the named orders cannot be checked.
    if (!id) {
      console.warn('Ignoring Shopify data request without a customer id');
      return 0;
    }
    const named = `gid://shopify/Customer/${id}`;
    const key = dataRequestKey(integration.id, requestId);
    try {
      return await prisma.$transaction(async db => {
        // A customer or order already redacted is not stored again by a later request.
        const customerRedacted = !!await db.shopifyRedactedCustomer.findUnique({
          where: { integrationId_customerId: { integrationId: integration.id, customerId: named } },
        });
        const customerId = customerRedacted ? null : named;
        const requested: string[] = [];
        // A request for an erased customer keeps none of the orders it names: they are that customer's.
        for (const batch of customerRedacted ? [] : batches(orderGids(payload!.orders_requested))) {
          // Named in an earlier redaction, or stored and redacted through its customer.
          const redacted = new Set([
            ...(await db.shopifyRedactedOrder.findMany({ where: { integrationId: integration.id, orderId: { in: batch } }, select: { orderId: true } }))
              .map(row => row.orderId),
            ...(await db.shopifyOrder.findMany({ where: { integrationId: integration.id, shopifyId: { in: batch }, customerRedacted: true }, select: { shopifyId: true } }))
              .map(row => row.shopifyId),
          ]);
          requested.push(...batch.filter(orderId => !redacted.has(orderId)));
        }
        const matched = await matchingOrders(db, integration.id, customerId, requested, true);
        const held = matched.length;
        await db.shopifyDataRequest.create({
          data: { integrationId: integration.id, requestId, customerId, requestedOrderIds: JSON.stringify(requested) },
        });
        await db.notification.create({
          data: {
            organizationId: integration.client.organizationId,
            clientId: integration.client.id,
            severity: 'WARNING',
            title: 'Shopify customer data request',
            // No customer or order IDs here: alerts are listed to the whole client team.
            message: (held ? `ChannelSync stores ${held} of this customer's orders. ` : 'ChannelSync stores none of this customer\'s orders. ')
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
    await prisma.shopifyCredential.updateMany({
      where: { integrationId: integration.id },
      data: { encryptedAccessToken: null, grantedScopes: null },
    });
  }
  return 0;
}

/**
 * Everything ChannelSync stores for one data request, as the JSON a manager sends the store owner.
 * Built from what is stored now, so data redacted since the request is not included. Downloading
 * records exportedAt only; the request stays open until a manager marks it sent
 * (markShopifyDataRequestSent).
 */
export async function shopifyDataRequestExport(integrationId: string, requestId: string, shop: string): Promise<string> {
  return prisma.$transaction(async db => {
    const request = await db.shopifyDataRequest.findUnique({ where: { integrationId_requestId: { integrationId, requestId } } });
    if (!request) return '';
    const matched = await matchingOrders(db, integrationId, request.customerId, JSON.parse(request.requestedOrderIds) as string[], true);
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
    await db.shopifyDataRequest.update({ where: { integrationId_requestId: { integrationId, requestId } }, data: { exportedAt: new Date() } });
    return JSON.stringify({
      shop, requestId, receivedAt: request.createdAt.toISOString(), customerId: request.customerId,
      note: 'Shopify order data stored by ChannelSync for this request. ChannelSync does not store customer names, emails or addresses.',
      orders,
      ...(matched.conflicts ? { ordersLeftOut: `${matched.conflicts} requested order(s) are stored under a different customer and are not included.` } : {}),
    }, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2);
  });
}

/**
 * Records that a manager sent the export to the store owner, and resolves the request's alert.
 * Refused until an export has been downloaded. Returns false for an unknown request.
 */
export async function markShopifyDataRequestSent(integrationId: string, requestId: string): Promise<boolean> {
  return prisma.$transaction(async db => {
    const key = { integrationId_requestId: { integrationId, requestId } };
    const request = await db.shopifyDataRequest.findUnique({ where: key });
    if (!request) return false;
    if (!request.exportedAt) throw new ShopifyDataRequestNotExportedError();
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
  constructor() { super('Download the export before marking the request sent'); }
}

/** The store's numeric Shopify id, read with the new token at install. Null when Shopify does not answer. */
async function fetchShopId(shop: string, accessToken: string): Promise<string | null> {
  try {
    const response = await fetch(`https://${shop}/admin/api/2026-10/graphql.json`, {
      redirect: 'error', method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
      body: JSON.stringify({ query: '{ shop { id } }' }),
    });
    if (!response.ok) return null;
    const gid = ((await response.json()) as { data?: { shop?: { id?: unknown } } }).data?.shop?.id;
    const match = typeof gid === 'string' ? /^gid:\/\/shopify\/Shop\/([1-9]\d{0,19})$/.exec(gid) : null;
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
