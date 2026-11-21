import http from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  applyShopifyWebhook, buildAuthorizeUrl, completeInstall, isValidShopDomain,
  isValidShopifyWebhookHmac, ShopifyInstallError, shopifyDeliveryId, shopifyWebhookSecret, StoreNotRegisteredError,
} from './services/shopify-oauth.js';
import { completeMetaOAuth } from './services/meta-oauth.js';
import { frontendPublicUrl } from './services/public-url.js';

// Shopify's install flow and Facebook's login need plain HTTP redirects, which
// Apollo's standalone server cannot serve. A small separate server keeps GraphQL
// untouched and means only this port has to be reachable from Shopify and Meta.
const STATE_COOKIE = 'shopify_oauth_state';
const MAX_WEBHOOK_BYTES = 1024 * 1024;

function send(res: http.ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
}

function sendRedirect(res: http.ServerResponse, location: string) {
  res.writeHead(302, { Location: location }).end();
}

function connectionsRedirect(params: Record<string, string>): string | null {
  const base = frontendPublicUrl();
  return base ? `${base}/settings/connections?${new URLSearchParams(params)}` : null;
}

function readCookie(req: http.IncomingMessage, name: string): string | undefined {
  return req.headers.cookie?.split(';').map(part => part.trim().split('='))
    .find(([key]) => key === name)?.[1];
}

class WebhookTooLargeError extends Error {}

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_WEBHOOK_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => tooLarge ? reject(new WebhookTooLargeError()) : resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function header(req: http.IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function callbackFailure(res: http.ServerResponse, reason: string, status: number, text: string) {
  const location = connectionsRedirect({ shopify: 'error', reason });
  if (location) return sendRedirect(res, location);
  send(res, status, text);
}

async function handleWebhook(req: http.IncomingMessage, res: http.ServerResponse) {
  const length = Number(header(req, 'content-length') ?? 0);
  if (length > MAX_WEBHOOK_BYTES) {
    req.resume();
    return send(res, 413, 'Webhook body too large');
  }
  const shop = header(req, 'x-shopify-shop-domain') ?? '';
  if (!isValidShopDomain(shop)) return send(res, 200, 'ok');
  const topic = header(req, 'x-shopify-topic') ?? '';
  const secret = await shopifyWebhookSecret(shop, topic);
  // Unknown stores (and stores without any configured app) get a 200 without
  // revealing whether we know them.
  if (!secret) {
    req.resume();
    return send(res, 200, 'ok');
  }
  let rawBody: Buffer;
  try {
    rawBody = await readRawBody(req);
  } catch (error) {
    if (error instanceof WebhookTooLargeError) return send(res, 413, 'Webhook body too large');
    throw error;
  }
  if (!isValidShopifyWebhookHmac(rawBody, header(req, 'x-shopify-hmac-sha256'), secret)) {
    return send(res, 401, 'Invalid webhook signature');
  }
  const webhookId = header(req, 'x-shopify-webhook-id')?.trim();
  // Erasures are only applied with Shopify's delivery id (it keeps a retry from erasing a reinstalled store
  // or storing redacted IDs again), so one without it is refused rather than acknowledged as done.
  if ((topic === 'shop/redact' || topic === 'customers/redact') && !shopifyDeliveryId(webhookId)) return send(res, 400, 'Missing or invalid webhook id');
  await applyShopifyWebhook(shop, topic, rawBody, webhookId);
  send(res, 200, 'ok');
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  // Node accepts targets such as `//` or `http://[/` that URL cannot parse.
  if (!URL.canParse(req.url ?? '/', 'http://localhost')) return send(res, 400, 'Bad request');
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (req.method === 'GET' && (url.pathname === '/shopify/health' || url.pathname === '/meta/health')) {
      return send(res, 200, 'ok');
    }
    if (req.method === 'GET' && url.pathname === '/meta/callback') {
      // Facebook sends the browser here; it goes straight on to Settings with a success or error flag.
      try {
        return sendRedirect(res, await completeMetaOAuth(url.searchParams));
      } catch (error) {
        console.error('Meta OAuth request failed:', error);
        return send(res, 400, 'Meta connection failed. Check the server log for details.');
      }
    }
    if (req.method === 'POST' && url.pathname === '/shopify/webhooks') {
      try {
        return await handleWebhook(req, res);
      } catch (error) {
        console.error('Shopify webhook failed:', error);
        if (!res.headersSent) send(res, 500, 'Webhook failed');
        return;
      }
    }
    if (req.method === 'GET' && url.pathname === '/shopify/install') {
      const shop = url.searchParams.get('shop') ?? '';
      if (!isValidShopDomain(shop)) return send(res, 400, 'Invalid shop domain');
      // The nonce is kept in an HttpOnly cookie, so the callback must come back to the same browser (CSRF guard).
      const state = randomBytes(16).toString('hex');
      res.writeHead(302, {
        Location: await buildAuthorizeUrl(url.searchParams, state),
        'Set-Cookie': `${STATE_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/shopify; Max-Age=600`,
      }).end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/shopify/callback') {
      const state = url.searchParams.get('state');
      if (!state || state !== readCookie(req, STATE_COOKIE)) {
        return callbackFailure(res, 'invalid_state', 403, 'Invalid or expired install state');
      }
      res.setHeader('Set-Cookie', `${STATE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/shopify; Max-Age=0`);
      const shop = await completeInstall(url.searchParams);
      const location = connectionsRedirect({ shopify: 'connected', shop });
      if (location) return sendRedirect(res, location);
      return send(res, 200, `Connected ${shop}. You can close this tab.`);
    }
    send(res, 404, 'Not found');
  } catch (error) {
    console.error('Shopify request failed:', error);
    if (error instanceof StoreNotRegisteredError) {
      return callbackFailure(res, 'not_registered', 404,
        "This store isn't registered yet. Connect it from Settings > Connections, then open the install link again.");
    }
    if (error instanceof ShopifyInstallError) {
      return callbackFailure(res, error.reason, 400, 'Shopify connection failed. Check the server log for details.');
    }
    callbackFailure(res, 'failed', 400, 'Shopify connection failed. Check the server log for details.');
  }
}

export function createShopifyOAuthServer() {
  // callbackFailure can itself throw, so a rejected handler must never escape the listener.
  return http.createServer((req, res) => void handle(req, res).catch(error => {
    console.error('Shopify listener failed:', error instanceof Error ? error.message : 'unknown error');
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }));
}
