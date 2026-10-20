import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { badInput } from '../access.js';
import { jwtSecret } from '../auth.js';
import { metaAppCredentials } from './app-settings.js';
import { META_GRAPH_VERSION, saveMetaToken } from './meta-insights.js';
import { apiPublicUrl, frontendPublicUrl, redirectUri } from './public-url.js';

export const META_SCOPES = 'ads_read,business_management';
const STATE_TTL_MS = 10 * 60_000;

// `state` has to survive a browser round trip to Facebook and back with no session cookie
// (the API and the web app can be on different hosts), so it is signed instead of stored.
// A key derived from JWT_SECRET keeps a state from ever passing as an access token.
function stateMac(payload: string): Buffer {
  const key = createHmac('sha256', jwtSecret()).update('meta-oauth-state').digest();
  return createHmac('sha256', key).update(payload).digest();
}

export function signMetaState(now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ exp: now + STATE_TTL_MS, nonce: randomBytes(8).toString('hex') })).toString('base64url');
  return `${payload}.${stateMac(payload).toString('base64url')}`;
}

export function verifyMetaState(state: string | null, now = Date.now()): boolean {
  const [payload, mac, ...rest] = state?.split('.') ?? [];
  if (!payload || !mac || rest.length) return false;
  const received = Buffer.from(mac, 'base64url'), expected = stateMac(payload);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return false;
  try { return (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number }).exp! > now; }
  catch { return false; }
}

/** The Facebook login dialog URL for an admin to open. Needs the Meta app saved in Settings. */
export async function buildMetaAuthorizeUrl(): Promise<string> {
  const redirect = redirectUri('meta');
  if (!redirect) return badInput('Set API_PUBLIC_URL on the server before connecting Meta');
  const { appId } = await metaAppCredentials();
  return `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth?` + new URLSearchParams({
    client_id: appId, redirect_uri: redirect, state: signMetaState(), scope: META_SCOPES, response_type: 'code',
  });
}

interface TokenResponse { access_token?: string; expires_in?: number; error?: { message: string } }

// Secrets and tokens go in the POST body so they never land in a URL or a log line.
async function exchangeToken(params: Record<string, string>): Promise<{ token: string; expiresIn: number | null }> {
  const response = await fetch(`https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params), signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json() as TokenResponse;
  if (!response.ok || body.error || !body.access_token) {
    throw new Error('Meta token exchange failed: ' + (body.error?.message ?? 'HTTP ' + response.status));
  }
  return { token: body.access_token, expiresIn: body.expires_in ?? null };
}

/**
 * Handles Facebook's redirect back to /meta/callback and returns where to send the browser:
 * the Settings page with a `meta=connected` or `meta=error&reason=...` flag. Tokens never appear in it,
 * and nothing is stored unless every step succeeds.
 */
export async function completeMetaOAuth(query: URLSearchParams): Promise<string> {
  const base = frontendPublicUrl() ?? apiPublicUrl();
  if (!base) throw new Error('FRONTEND_ORIGIN or API_PUBLIC_URL must be set');
  const settings = `${base}/settings/connections`;
  const fail = (reason: 'state' | 'denied' | 'exchange') => `${settings}?meta=error&reason=${reason}`;

  if (!verifyMetaState(query.get('state'))) return fail('state');
  const code = query.get('code');
  if (query.get('error') || !code) return fail('denied');
  try {
    const { appId, appSecret } = await metaAppCredentials();
    const redirect = redirectUri('meta');
    if (!redirect) throw new Error('API_PUBLIC_URL is not set');
    const short = await exchangeToken({ client_id: appId, client_secret: appSecret, redirect_uri: redirect, code });
    const long = await exchangeToken({
      grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: short.token,
    });
    await saveMetaToken(long.token, long.expiresIn ? new Date(Date.now() + long.expiresIn * 1000) : null);
    return `${settings}?meta=connected`;
  } catch (error) {
    console.error('Meta OAuth callback failed:', error);
    return fail('exchange');
  }
}
