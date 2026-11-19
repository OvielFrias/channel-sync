import type http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '../generated/client.js';
import { prisma } from './prisma.js';
import { hashToken, MCP_ACCESS_TTL_SECONDS, MCP_SCOPE, mcpJwks, mcpOAuth, signMcpAccessToken, verifyMcpAccessToken } from './auth.js';
import { clientIp, retryAfter } from './rate-limit.js';
import { frontendPublicUrl } from './services/public-url.js';

// The backend is the OAuth 2.1 authorization server for MCP sign-in: authorization code with
// PKCE S256, public clients from dynamic registration, rotating refresh tokens. Apollo MCP
// checks the access tokens and forwards them to GraphQL (context.ts).

const CODE_TTL_MS = 60_000;
// Long enough to sign in to the app and read the consent page.
const REQUEST_TTL_MS = 10 * 60_000;
// Used codes stay a day so a late second use still revokes what the first one issued.
const CODE_RETENTION_MS = 86_400_000;
// Registration is open, so a client nobody has connected is deleted a day after it registered.
const UNUSED_CLIENT_TTL_MS = 86_400_000;
const REFRESH_IDLE_MS = 14 * 86_400_000;
const GRANT_TTL_MS = 30 * 86_400_000;
const MAX_BODY_BYTES = 16 * 1024;
const CLAUDE_CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };
// The completion URL carries the approval's secret: keep it out of caches, frames and Referer headers.
const PAGE_HEADERS = {
  ...NO_STORE, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
};

class OAuthError extends Error {
  constructor(readonly code: string, description: string, readonly status = 400, readonly retryAfter = 0) {
    super(description);
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
}

// Per caller address only. A client_id is public (it is in every authorize URL), so a count per
// client would let anyone hold another client at 429; tokens are 256-bit and need no guess limit.
function throttle(req: http.IncomingMessage, endpoint: string, perMinute: number) {
  const wait = retryAfter(`${endpoint}:ip:${clientIp(req)}`, perMinute, 60_000);
  if (wait) throw new OAuthError('too_many_requests', 'Too many requests. Try again shortly.', 429, wait);
}

// Claude.ai registers and refreshes from Anthropic's shared addresses, so these two can be raised.
function limitFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Deletes rows the unauthenticated endpoints created once nothing can use them. */
async function prune(now: number) {
  await prisma.oAuthCode.deleteMany({ where: { OR: [
    { expiresAt: { lt: new Date(now - CODE_RETENTION_MS) } },
    // A request nobody approved has nothing to revoke later.
    { codeHash: null, expiresAt: { lt: new Date(now) } },
  ] } });
  await prisma.oAuthClient.deleteMany({
    where: { connectedAt: null, createdAt: { lt: new Date(now - UNUSED_CLIENT_TTL_MS) }, codes: { none: {} } },
  });
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new OAuthError('invalid_request', 'Request body too large', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const readForm = async (req: http.IncomingMessage) => new URLSearchParams(await readBody(req));

/** `uri` with the given query parameters added; null values are left out. */
export function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(uri);
  for (const [name, value] of Object.entries(params)) if (value != null) url.searchParams.set(name, value);
  return url.toString();
}

// Checked on the raw string, so no other spelling of a loopback host (0x7f.1, 2130706433, a
// backslash before @, trailing whitespace) gets through URL normalization. No `.` or `..` path
// segments either, so the raw string and the normalized path are one spelling.
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}(?!.*\/\.\.?(\/|$))(\/[A-Za-z0-9._~\/-]*)?$/;

/** A loopback redirect for native apps such as Claude Code (RFC 8252 7.3), or null. */
function loopback(uri: string): URL | null {
  if (!LOOPBACK.test(uri) || !URL.canParse(uri)) return null;
  const url = new URL(uri);
  return url.port ? url : null;
}

function allowedRedirect(uri: unknown): uri is string {
  return typeof uri === 'string' && uri.length <= 500 && (CLAUDE_CALLBACKS.includes(uri) || loopback(uri) !== null);
}

/** Exact match, except that a loopback redirect may use any port. */
function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  const a = loopback(registered);
  const b = loopback(requested);
  return !!a && !!b && a.hostname === b.hostname && a.pathname === b.pathname;
}

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const expected = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const actual = Buffer.from(challenge);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Ends every connection of a user: access tokens fail the grant check, refresh tokens are deleted,
 * and codes approved but not yet exchanged are deleted so none turns into a new connection.
 */
export async function revokeUserGrants(db: Prisma.TransactionClient, userId: string) {
  await db.oAuthCode.deleteMany({ where: { userId } });
  await db.oAuthGrant.deleteMany({ where: { userId } });
}

function metadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: issuer + '/oauth/authorize',
    token_endpoint: issuer + '/oauth/token',
    registration_endpoint: issuer + '/oauth/register',
    revocation_endpoint: issuer + '/oauth/revoke',
    jwks_uri: issuer + '/oauth/jwks',
    scopes_supported: [MCP_SCOPE],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
  };
}

// RFC 7591. Registering only records the name and redirect URIs; the user still approves every sign-in.
async function register(req: http.IncomingMessage, res: http.ServerResponse) {
  throttle(req, 'register', limitFromEnv('MCP_OAUTH_REGISTER_PER_MINUTE', 10));
  let body: Record<string, unknown>;
  try { body = JSON.parse(await readBody(req)); } catch { throw new OAuthError('invalid_client_metadata', 'Body must be JSON'); }
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(allowedRedirect)) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be the Claude callback or http://127.0.0.1 or http://localhost with a port');
  }
  const only = (value: unknown, allowed: string[]) =>
    value === undefined || (Array.isArray(value) && value.every(item => allowed.includes(item)));
  if (!(body.token_endpoint_auth_method === undefined || body.token_endpoint_auth_method === 'none')
    || !only(body.grant_types, ['authorization_code', 'refresh_token']) || !only(body.response_types, ['code'])) {
    throw new OAuthError('invalid_client_metadata', 'Only public clients using the authorization code flow can register');
  }
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : 'Unnamed app';
  const client = await prisma.oAuthClient.create({ data: { name, redirectUris: JSON.stringify(uris) } });
  await prune(Date.now());
  sendJson(res, 201, {
    client_id: client.id, client_name: name, redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
  });
}

// The consent page is on the app's domain, so the approval itself cannot see a cookie of the API's.
// /oauth/authorize sets this one instead, and /oauth/complete gives the code only to a browser that
// has it: a consent link sent to someone else gets them an error page, not the sender a code.
// __Host- needs Path=/, so the narrower Path=/oauth is only used without HTTPS.
function consentCookieName(requestId: string): string {
  return `${process.env.NODE_ENV === 'production' ? '__Host-' : ''}mcp_consent_${requestId}`;
}

function consentCookie(requestId: string, value: string, maxAgeSeconds: number): string {
  const secure = process.env.NODE_ENV === 'production';
  return `${consentCookieName(requestId)}=${value}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}; ${secure ? 'Secure; Path=/' : 'Path=/oauth'}`;
}

function readCookie(req: http.IncomingMessage, name: string): string {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return '';
}

async function authorize(req: http.IncomingMessage, res: http.ServerResponse, url: URL, issuer: string, audience: string) {
  const params = url.searchParams;
  const clientId = params.get('client_id') ?? '';
  throttle(req, 'authorize', 30);
  const client = clientId ? await prisma.oAuthClient.findUnique({ where: { id: clientId } }) : null;
  const redirectUri = params.get('redirect_uri') ?? '';
  // Problems with the client or redirect are answered here: nothing goes to an address it did not register.
  if (!client) throw new OAuthError('invalid_client', 'Unknown client_id. Remove the connector in Claude and add it again.');
  if (!(JSON.parse(client.redirectUris) as string[]).some(registered => redirectMatches(registered, redirectUri))) {
    throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client');
  }
  const state = params.get('state');
  const fail = (error: string, description: string) => res.writeHead(302, {
    Location: withParams(redirectUri, { error, error_description: description, state, iss: issuer }),
  }).end();
  const challenge = params.get('code_challenge') ?? '';
  const scope = params.get('scope');
  if (params.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
  if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  }
  if (!state || state.length > 500) return fail('invalid_request', 'state is required');
  if (params.get('resource') !== audience) return fail('invalid_target', 'resource must be ' + audience);
  if (scope && scope.split(' ').some(item => item !== MCP_SCOPE)) return fail('invalid_scope', 'The only scope is ' + MCP_SCOPE);
  const now = Date.now();
  const nonce = randomBytes(32).toString('base64url');
  const request = await prisma.oAuthCode.create({
    data: {
      id: randomBytes(18).toString('base64url'), clientId, redirectUri, codeChallenge: challenge, state,
      resource: audience, scope: MCP_SCOPE, browserHash: hashToken(nonce), expiresAt: new Date(now + REQUEST_TTL_MS),
    },
  });
  // After the insert, so the new request keeps an old, unused client from being pruned under it.
  await prune(now);
  // The user signs in, if needed, and decides on the app's own consent page.
  res.writeHead(302, {
    Location: `${frontendPublicUrl() ?? issuer}/consent?request=${request.id}`,
    'Set-Cookie': consentCookie(request.id, nonce, REQUEST_TTL_MS / 1000),
  }).end();
}

const NOT_FINISHED = '<!doctype html><meta charset="utf-8"><title>Sign-in not finished</title>'
  + '<p>This sign-in could not be finished in this browser, and nothing was connected. Do not send this page\'s '
  + 'address to anyone; start connecting again from Claude, and approve it in the browser that Claude opens.</p>';

// The browser lands here after Allow on the consent page. The code is issued only if it carries the
// cookie of the browser that started the request and the approval's one-time secret.
async function complete(req: http.IncomingMessage, res: http.ServerResponse, url: URL, issuer: string) {
  throttle(req, 'complete', 30);
  const id = url.searchParams.get('request') ?? '';
  const nonce = readCookie(req, consentCookieName(id));
  const approval = url.searchParams.get('approval') ?? '';
  const now = new Date();
  const approved = { id, userId: { not: null }, codeHash: null, expiresAt: { gt: now }, approvalHash: hashToken(approval) };
  const where = { ...approved, browserHash: hashToken(nonce) };
  const request = nonce && approval ? await prisma.oAuthCode.findFirst({ where }) : null;
  const code = randomBytes(32).toString('base64url');
  const issued = request && await prisma.oAuthCode.updateMany({
    where, data: { codeHash: hashToken(code), expiresAt: new Date(now.getTime() + CODE_TTL_MS) },
  });
  if (!request || issued?.count !== 1) {
    // The real secret without this browser's cookie means the completion URL left the browser that
    // started the request. End the request, so whoever does hold the cookie cannot finish it with that URL.
    if (approval) await prisma.oAuthCode.deleteMany({ where: approved });
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', ...PAGE_HEADERS }).end(NOT_FINISHED);
    return;
  }
  res.writeHead(302, {
    Location: withParams(request.redirectUri, { code, state: request.state, iss: issuer }),
    'Set-Cookie': consentCookie(id, '', 0), ...PAGE_HEADERS,
  }).end();
}

type Grant = { id: string; userId: string; clientId: string; expiresAt: Date };

async function issueTokens(db: Prisma.TransactionClient, grant: Grant, now: Date) {
  const refreshToken = randomBytes(32).toString('base64url');
  await db.oAuthRefreshToken.create({
    data: {
      grantId: grant.id, tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Math.min(now.getTime() + REFRESH_IDLE_MS, grant.expiresAt.getTime())),
    },
  });
  return {
    access_token: signMcpAccessToken({ userId: grant.userId, clientId: grant.clientId, grantId: grant.id }),
    token_type: 'Bearer', expires_in: MCP_ACCESS_TTL_SECONDS, refresh_token: refreshToken, scope: MCP_SCOPE,
  };
}

// Each branch returns null rather than throwing so a revocation inside the transaction commits.
function exchangeCode(form: URLSearchParams, clientId: string, audience: string) {
  return prisma.$transaction(async db => {
    const now = new Date();
    const row = await db.oAuthCode.findUnique({ where: { codeHash: hashToken(form.get('code') ?? '') } });
    if (!row) return null;
    if (row.usedAt) {
      // A code used twice has leaked: revoke whatever the first use issued.
      if (row.grantId) await db.oAuthGrant.deleteMany({ where: { id: row.grantId } });
      return null;
    }
    // One attempt per code, right or wrong.
    const consumed = await db.oAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
    if (consumed.count !== 1 || !row.userId || row.expiresAt <= now || row.clientId !== clientId || row.resource !== audience
      || row.redirectUri !== form.get('redirect_uri') || !pkceMatches(form.get('code_verifier') ?? '', row.codeChallenge)) return null;
    const grant = await db.oAuthGrant.create({
      data: { userId: row.userId, clientId, scope: row.scope, expiresAt: new Date(now.getTime() + GRANT_TTL_MS), lastUsedAt: now },
    });
    await db.oAuthCode.update({ where: { id: row.id }, data: { grantId: grant.id } });
    await db.oAuthClient.updateMany({ where: { id: clientId, connectedAt: null }, data: { connectedAt: now } });
    return issueTokens(db, grant, now);
  });
}

function rotateRefreshToken(form: URLSearchParams, clientId: string) {
  return prisma.$transaction(async db => {
    const now = new Date();
    const row = await db.oAuthRefreshToken.findUnique({
      where: { tokenHash: hashToken(form.get('refresh_token') ?? '') }, include: { grant: true },
    });
    if (!row || row.grant.clientId !== clientId) return null;
    if (row.usedAt) {
      // Two parties hold this token: end the connection for both.
      await db.oAuthGrant.deleteMany({ where: { id: row.grantId } });
      return null;
    }
    if (row.expiresAt <= now || row.grant.expiresAt <= now) return null;
    const consumed = await db.oAuthRefreshToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
    if (consumed.count !== 1) return null;
    await db.oAuthRefreshToken.deleteMany({ where: { grantId: row.grantId, expiresAt: { lte: now } } });
    await db.oAuthGrant.update({ where: { id: row.grantId }, data: { lastUsedAt: now } });
    return issueTokens(db, row.grant, now);
  });
}


async function token(req: http.IncomingMessage, res: http.ServerResponse, audience: string) {
  const form = await readForm(req);
  throttle(req, 'token', limitFromEnv('MCP_OAUTH_TOKEN_PER_MINUTE', 60));
  const clientId = form.get('client_id') ?? '';
  const resource = form.get('resource');
  const scope = form.get('scope');
  if (resource !== null && resource !== audience) throw new OAuthError('invalid_target', 'resource must be ' + audience);
  if (scope && scope.split(' ').some(item => item !== MCP_SCOPE)) throw new OAuthError('invalid_scope', 'The only scope is ' + MCP_SCOPE);
  const grantType = form.get('grant_type');
  if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
    throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
  }
  const tokens = grantType === 'authorization_code' ? await exchangeCode(form, clientId, audience) : await rotateRefreshToken(form, clientId);
  if (!tokens) throw new OAuthError('invalid_grant', 'The code or refresh token is invalid, expired or already used');
  sendJson(res, 200, tokens, NO_STORE);
}

// RFC 7009: holding a token is enough to end its connection. Unknown tokens still get 200.
async function revoke(req: http.IncomingMessage, res: http.ServerResponse) {
  const form = await readForm(req);
  throttle(req, 'revoke', 30);
  const value = form.get('token') ?? '';
  const refresh = await prisma.oAuthRefreshToken.findUnique({ where: { tokenHash: hashToken(value) }, select: { grantId: true } });
  const grantId = refresh?.grantId ?? verifyMcpAccessToken(value)?.grantId;
  if (grantId) await prisma.oAuthGrant.deleteMany({ where: { id: grantId } });
  res.writeHead(200, NO_STORE).end();
}

let reportedOff = false;

/** Serves the OAuth endpoints. Returns false for any other request, which GraphQL then handles. */
export async function handleOAuthRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const route = `${req.method} ${url.pathname}`;
  if (![
    'GET /.well-known/oauth-authorization-server', 'GET /oauth/jwks', 'POST /oauth/register',
    'GET /oauth/authorize', 'GET /oauth/complete', 'POST /oauth/token', 'POST /oauth/revoke',
  ].includes(route)) return false;
  const tokenRoute = route === 'POST /oauth/token' || route === 'POST /oauth/revoke';
  try {
    const config = mcpOAuth();
    if (!config) {
      if (!reportedOff) console.log('MCP sign-in is off: set MCP_OAUTH_SIGNING_KEY and API_PUBLIC_URL or MCP_ISSUER_URL to enable it.');
      reportedOff = true;
      sendJson(res, 404, { error: 'not_found' });
      return true;
    }
    if (route === 'GET /.well-known/oauth-authorization-server') sendJson(res, 200, metadata(config.issuer));
    else if (route === 'GET /oauth/jwks') sendJson(res, 200, mcpJwks(config.key));
    else if (route === 'POST /oauth/register') await register(req, res);
    else if (route === 'GET /oauth/authorize') await authorize(req, res, url, config.issuer, config.audience);
    else if (route === 'GET /oauth/complete') await complete(req, res, url, config.issuer);
    else if (route === 'POST /oauth/token') await token(req, res, config.audience);
    else await revoke(req, res);
  } catch (error) {
    if (res.headersSent) return true;
    if (!(error instanceof OAuthError)) {
      console.error('OAuth request failed:', error instanceof Error ? error.message : 'unknown error');
      sendJson(res, 500, { error: 'server_error' }, tokenRoute ? NO_STORE : {});
      return true;
    }
    sendJson(res, error.status, { error: error.code, error_description: error.message }, {
      ...(tokenRoute ? NO_STORE : {}), ...(error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {}),
    });
  }
  return true;
}
