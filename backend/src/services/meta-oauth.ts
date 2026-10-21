import { randomBytes } from 'node:crypto';
import { badInput } from '../access.js';
import { hashToken } from '../auth.js';
import { prisma } from '../prisma.js';
import { metaAppCredentials } from './app-settings.js';
import { META_GRAPH_VERSION, saveMetaToken } from './meta-insights.js';
import { apiPublicUrl, frontendPublicUrl, redirectUri } from './public-url.js';

export const META_SCOPES = 'ads_read,business_management';
const STATE_TTL_MS = 10 * 60_000;

// `state` has to survive a browser round trip to Facebook and back with no session cookie
// (the API and the web app can be on different hosts), so it is a random value stored with the
// admin who started the flow. Only its hash is kept, and the callback deletes it, so a state
// copied from browser history or a log cannot be used a second time.
export async function createMetaState(userId: string, now = Date.now()): Promise<string> {
  const state = randomBytes(32).toString('base64url');
  await prisma.$transaction([
    prisma.metaOAuthState.deleteMany({ where: { expiresAt: { lte: new Date(now) } } }),
    prisma.metaOAuthState.create({ data: { stateHash: hashToken(state), userId, expiresAt: new Date(now + STATE_TTL_MS) } }),
  ]);
  return state;
}

/** Uses up a state. True only if it was issued, unexpired, unused, and its admin is still an admin. */
export async function consumeMetaState(state: string | null, now = Date.now()): Promise<boolean> {
  if (!state) return false;
  const row = await prisma.metaOAuthState.findUnique({ where: { stateHash: hashToken(state) }, include: { user: true } });
  if (!row) return false;
  // Two callbacks racing with one state: only the one whose delete removes the row gets through.
  const { count } = await prisma.metaOAuthState.deleteMany({ where: { id: row.id } });
  return count === 1 && row.expiresAt.getTime() > now && row.user.role === 'ADMIN';
}

/** The Facebook login dialog URL for an admin to open. Needs the Meta app saved in Settings. */
export async function buildMetaAuthorizeUrl(userId: string): Promise<string> {
  const redirect = redirectUri('meta');
  if (!redirect) return badInput('Set API_PUBLIC_URL on the server before connecting Meta');
  const { appId } = await metaAppCredentials();
  return `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth?` + new URLSearchParams({
    client_id: appId, redirect_uri: redirect, state: await createMetaState(userId), scope: META_SCOPES, response_type: 'code',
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

  if (!await consumeMetaState(query.get('state'))) return fail('state');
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
