import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { buildAuthorizeUrl, completeInstall, isValidShopDomain, StoreNotRegisteredError } from './services/shopify-oauth.js';

// Shopify's install flow needs plain HTTP redirects, which Apollo's standalone
// server cannot serve. A small separate server keeps GraphQL untouched and means
// only this port has to be reachable from Shopify (e.g. through a tunnel).
const STATE_COOKIE = 'shopify_oauth_state';

function send(res: http.ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
}

function readCookie(req: http.IncomingMessage, name: string): string | undefined {
  return req.headers.cookie?.split(';').map(part => part.trim().split('='))
    .find(([key]) => key === name)?.[1];
}

export function createShopifyOAuthServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/shopify/health') return send(res, 200, 'ok');
      if (req.method === 'GET' && url.pathname === '/shopify/install') {
        const shop = url.searchParams.get('shop') ?? '';
        if (!isValidShopDomain(shop)) return send(res, 400, 'Invalid shop domain');
        // The nonce is kept in an HttpOnly cookie, so the callback must come back to the same browser (CSRF guard).
        const state = randomBytes(16).toString('hex');
        res.writeHead(302, {
          Location: await buildAuthorizeUrl(shop, state),
          'Set-Cookie': `${STATE_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/shopify; Max-Age=600`,
        }).end();
        return;
      }
      if (req.method === 'GET' && url.pathname === '/shopify/callback') {
        const state = url.searchParams.get('state');
        if (!state || state !== readCookie(req, STATE_COOKIE)) return send(res, 403, 'Invalid or expired install state');
        res.setHeader('Set-Cookie', `${STATE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/shopify; Max-Age=0`);
        const shop = await completeInstall(url.searchParams);
        return send(res, 200, `Connected ${shop}. You can close this tab.`);
      }
      send(res, 404, 'Not found');
    } catch (error) {
      console.error('Shopify OAuth request failed:', error);
      if (error instanceof StoreNotRegisteredError) {
        return send(res, 404, "This store isn't registered yet. Run npm run shopify:register for it, then open the install link again.");
      }
      send(res, 400, 'Shopify connection failed. Check the server log for details.');
    }
  });
}
