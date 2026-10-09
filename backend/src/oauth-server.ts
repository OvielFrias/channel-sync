import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { buildAuthorizeUrl, completeInstall, isValidShopDomain, StoreNotRegisteredError } from './services/shopify-oauth.js';
import { completeMetaOAuth } from './services/meta-oauth.js';

// OAuth callbacks need plain HTTP redirects, which Apollo's GraphQL server does not
// serve. A small separate server keeps GraphQL untouched and means only this port
// has to be reachable from Shopify and Meta (e.g. through a tunnel). Routes are
// `/<provider>/<action>`, where the provider is `shopify` or `meta`.
const SHOPIFY_STATE_COOKIE = 'shopify_oauth_state';

type Route = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<void> | void;

function send(res: http.ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
}

function readCookie(req: http.IncomingMessage, name: string): string | undefined {
  return req.headers.cookie?.split(';').map(part => part.trim().split('='))
    .find(([key]) => key === name)?.[1];
}

const health: Route = (_req, res) => send(res, 200, 'ok');

const shopifyInstall: Route = async (_req, res, url) => {
  const shop = url.searchParams.get('shop') ?? '';
  if (!isValidShopDomain(shop)) return send(res, 400, 'Invalid shop domain');
  // The nonce is kept in an HttpOnly cookie, so the callback must come back to the same browser (CSRF guard).
  const state = randomBytes(16).toString('hex');
  res.writeHead(302, {
    Location: await buildAuthorizeUrl(shop, state),
    'Set-Cookie': `${SHOPIFY_STATE_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/shopify; Max-Age=600`,
  }).end();
};

const shopifyCallback: Route = async (req, res, url) => {
  const state = url.searchParams.get('state');
  if (!state || state !== readCookie(req, SHOPIFY_STATE_COOKIE)) return send(res, 403, 'Invalid or expired install state');
  res.setHeader('Set-Cookie', `${SHOPIFY_STATE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/shopify; Max-Age=0`);
  const shop = await completeInstall(url.searchParams);
  send(res, 200, `Connected ${shop}. You can close this tab.`);
};

const metaCallback: Route = async (_req, res, url) => {
  // Facebook sends the browser here; it goes straight on to the Settings page with a success or error flag.
  res.writeHead(302, { Location: await completeMetaOAuth(url.searchParams) }).end();
};

const routes: Record<string, Route> = {
  'GET /shopify/health': health,
  'GET /meta/health': health,
  'GET /shopify/install': shopifyInstall,
  'GET /shopify/callback': shopifyCallback,
  'GET /meta/callback': metaCallback,
};

export function createOAuthServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return send(res, 404, 'Not found');
    try {
      await route(req, res, url);
    } catch (error) {
      const provider = url.pathname.startsWith('/meta/') ? 'Meta' : 'Shopify';
      console.error(`${provider} OAuth request failed:`, error);
      if (error instanceof StoreNotRegisteredError) {
        return send(res, 404, "This store isn't registered yet. Run npm run shopify:register for it, then open the install link again.");
      }
      send(res, 400, `${provider} connection failed. Check the server log for details.`);
    }
  });
}
