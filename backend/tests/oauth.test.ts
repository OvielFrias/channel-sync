import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createHash, createHmac, createPublicKey, generateKeyPairSync, randomBytes, type JsonWebKey } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';
import jwt from 'jsonwebtoken';
import type { Context } from '../src/context.js';

// This file plays Claude against the real HTTP server: register, authorize with PKCE, consent
// as a signed-in user, exchange the code, call GraphQL, refresh, and every refusal in between.
const folder = process.env.CHANNELSYNC_TEST_DIR;
if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'oauth.db').replaceAll('\\', '/');
process.env.FRONTEND_ORIGIN = 'https://app.example.test';
// A key made for this run only, so the test can also sign tokens the server must refuse.
const signing = generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.MCP_OAUTH_SIGNING_KEY = signing.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

// Everything written to stdout or stderr (console included) while the server runs, scanned at the end.
const output: string[] = [];
const writes = { out: process.stdout.write, err: process.stderr.write };
for (const [stream, original] of [[process.stdout, writes.out], [process.stderr, writes.err]] as const) {
  stream.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
    output.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return original.call(stream, chunk, ...rest);
  }) as typeof stream.write;
}
const secrets = new Set<string>();
const keep = (value: string) => { secrets.add(value); return value; };

const sql = createClient({ url: process.env.DATABASE_URL });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../src/prisma.js');
const { typeDefs } = await import('../src/schema.js');
const { resolvers } = await import('../src/resolvers.js');
const { startGraphQLServer } = await import('../src/graphql-server.js');
const { hashPassword, hashToken, signAccessToken } = await import('../src/auth.js');
const { MAX_OAUTH_CLIENTS, MAX_OAUTH_CODES } = await import('../src/oauth-server.js');

const server = new ApolloServer<Context>({ typeDefs, resolvers });
const { url } = await startGraphQLServer(server, 0);
const base = url.replace(/\/$/, '');
const MCP_URL = base + '/mcp';
process.env.MCP_ISSUER_URL = base;
process.env.MCP_PUBLIC_URL = MCP_URL;
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
after(async () => {
  process.stdout.write = writes.out;
  process.stderr.write = writes.err;
  await server.stop();
  await prisma.$disconnect();
});

const PASSWORD = keep(randomBytes(12).toString('base64url'));
await prisma.user.createMany({ data: [
  { id: 'alice', email: 'alice@example.test', passwordHash: await hashPassword(PASSWORD) },
  { id: 'bob', email: 'bob@example.test', passwordHash: 'x' },
  { id: 'owner', email: 'owner@example.test', passwordHash: 'x' },
] });
await prisma.organization.create({ data: { id: 'org', name: 'Agency' } });
await prisma.organizationMembership.createMany({ data: [
  { userId: 'owner', organizationId: 'org', role: 'OWNER' },
  { userId: 'alice', organizationId: 'org', role: 'ANALYST' },
] });

// Each request comes from its own address so per-address limits only bite in the rate-limit test.
let requests = 0;
const nextAddress = () => `10.0.${Math.floor(++requests / 250)}.${requests % 250}`;
function call(pathname: string, init: RequestInit & { ip?: string } = {}) {
  return fetch(base + pathname, {
    redirect: 'manual', ...init, headers: { 'x-forwarded-for': init.ip ?? nextAddress(), ...init.headers as Record<string, string> },
  });
}
const form = (fields: Record<string, string>, ip?: string) => ({
  method: 'POST', ip, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
});
type Result = { data?: Record<string, any>; errors?: { message: string; extensions?: { code?: string } }[] };
async function graphql(query: string, variables: Record<string, unknown> = {}, token?: string, ip?: string): Promise<Result> {
  const response = await call('/', {
    method: 'POST', ip, body: JSON.stringify({ query, variables }),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
  });
  return await response.json() as Result;
}
const me = async (token: string): Promise<string | null> => (await graphql('{ me { id } }', {}, token)).data?.me?.id ?? null;
const errorCode = (result: Result) => result.errors?.[0]?.extensions?.code;

const login = await graphql('mutation($email: String!, $password: String!) { login(email: $email, password: $password) { accessToken } }',
  { email: 'alice@example.test', password: PASSWORD });
const aliceApp = keep(login.data!.login.accessToken);

function pkce() {
  const verifier = keep(randomBytes(32).toString('base64url'));
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

function register(redirectUris: unknown = [CLAUDE_CALLBACK], extra: Record<string, unknown> = {}, ip?: string) {
  return call('/oauth/register', {
    method: 'POST', ip, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: redirectUris, token_endpoint_auth_method: 'none', ...extra }),
  });
}
async function newClient(redirectUris?: string[]): Promise<string> {
  const response = await register(redirectUris);
  assert.equal(response.status, 201);
  return (await response.json()).client_id;
}

function authorizeUrl(clientId: string, challenge: string, overrides: Record<string, string | null> = {}) {
  const params = {
    response_type: 'code', client_id: clientId, redirect_uri: CLAUDE_CALLBACK, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'state-123', resource: MCP_URL, scope: 'mcp', ...overrides,
  };
  return '/oauth/authorize?' + new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== null));
}
// The consent cookie /oauth/authorize set in the browser that started each request, by request id.
const browsers = new Map<string, string>();
const cookieName = (cookie: string) => cookie.split('=')[0];
const cookieNonce = (cookie: string) => cookie.split('.').at(-1)!;
const expiredCookie = (cookie: string) =>
  `${cookieName(cookie)}=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/oauth`;
/** Authorizes and returns the consent request id the browser is sent to. */
async function requestId(clientId: string, challenge: string, overrides?: Record<string, string>): Promise<string> {
  const response = await call(authorizeUrl(clientId, challenge, overrides));
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location')!);
  assert.equal(location.origin + location.pathname, 'https://app.example.test/consent');
  const id = location.searchParams.get('request')!;
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  keep(cookieNonce(cookie));
  browsers.set(id, cookie);
  return id;
}

const VIEW = 'query($id: ID!) { oauthAuthorizationRequest(id: $id) { clientName redirectHost scopes expiresAt consentToken } }';
const APPROVE = 'mutation($id: ID!, $token: String!) { approveOAuthAuthorization(id: $id, consentToken: $token) }';
const DENY = 'mutation($id: ID!, $token: String!) { denyOAuthAuthorization(id: $id, consentToken: $token) }';
/** Alice allows on the consent page; returns the completion URL the page sends the browser to. */
async function allow(id: string): Promise<URL> {
  const consentToken = keep((await graphql(VIEW, { id }, aliceApp)).data!.oauthAuthorizationRequest.consentToken);
  const completion = new URL((await graphql(APPROVE, { id, token: consentToken }, aliceApp)).data!.approveOAuthAuthorization);
  keep(completion.searchParams.get('approval')!);
  return completion;
}
/** A browser, with the given Cookie header or none, opening the completion URL. */
const complete = (completion: URL, cookie?: string) => call(completion.pathname + completion.search, cookie ? { headers: { cookie } } : {});
/** Alice allows, and the browser that started the request completes it; returns Claude's callback with the code. */
async function approve(id: string): Promise<URL> {
  const response = await complete(await allow(id), browsers.get(id));
  assert.equal(response.status, 302);
  const back = new URL(response.headers.get('location')!);
  keep(back.searchParams.get('code')!);
  return back;
}

async function tokenRequest(fields: Record<string, string>, ip?: string) {
  const response = await call('/oauth/token', form(fields, ip));
  return { status: response.status, cacheControl: response.headers.get('cache-control'), body: await response.json() };
}
type Tokens = { access_token: string; refresh_token: string; token_type: string; expires_in: number; scope: string };
async function signIn(clientId?: string, redirectUri = CLAUDE_CALLBACK): Promise<{ clientId: string; tokens: Tokens; grantId: string }> {
  clientId ??= await newClient();
  const { verifier, challenge } = pkce();
  const code = (await approve(await requestId(clientId, challenge, { redirect_uri: redirectUri }))).searchParams.get('code')!;
  const result = await tokenRequest({
    grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource: MCP_URL,
  });
  assert.equal(result.status, 200);
  keep(result.body.access_token);
  keep(result.body.refresh_token);
  return { clientId, tokens: result.body, grantId: (jwt.decode(result.body.access_token) as jwt.JwtPayload).gid };
}
async function refresh(clientId: string, refreshToken: string) {
  const result = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
  if (result.status === 200) { keep(result.body.access_token); keep(result.body.refresh_token); }
  return result;
}

/** What Apollo MCP does with a bearer token: key by kid from the JWKS, algorithm from the JWK, then aud and iss. */
async function apolloAccepts(token: string): Promise<boolean> {
  const { keys } = await (await call('/oauth/jwks')).json() as { keys: (JsonWebKey & { kid: string; alg: string })[] };
  const jwk = keys.find(key => key.kid === jwt.decode(token, { complete: true })?.header.kid);
  if (!jwk) return false;
  try {
    const claims = jwt.verify(token, createPublicKey({ key: jwk, format: 'jwk' }), {
      algorithms: [jwk.alg as jwt.Algorithm], audience: MCP_URL, issuer: base,
    }) as jwt.JwtPayload;
    return String(claims.scope).split(' ').includes('mcp');
  } catch {
    return false;
  }
}

test('metadata and JWKS describe an RS256, PKCE-only authorization server', async () => {
  const metadata = await (await call('/.well-known/oauth-authorization-server')).json();
  assert.equal(metadata.issuer, base);
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(metadata.grant_types_supported, ['authorization_code', 'refresh_token']);
  assert.deepEqual(metadata.response_types_supported, ['code']);
  assert.deepEqual(metadata.token_endpoint_auth_methods_supported, ['none']);
  for (const name of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint', 'jwks_uri']) {
    assert.ok(metadata[name].startsWith(base + '/oauth/'), name);
  }
  const { keys } = await (await call(new URL(metadata.jwks_uri).pathname)).json();
  assert.equal(keys.length, 1);
  const { e, n } = signing.publicKey.export({ format: 'jwk' });
  assert.deepEqual(keys[0], {
    kty: 'RSA', e, n, alg: 'RS256', use: 'sig',
    // RFC 7638 thumbprint; no private parts are published.
    kid: createHash('sha256').update(JSON.stringify({ e, kty: 'RSA', n })).digest('base64url'),
  });
});

test('a request target that is not a URL gets 400, and the server keeps running', async () => {
  // fetch cannot send these, so they go over a raw socket. Each one used to end the process.
  const send = (target: string) => new Promise<string>((resolve, reject) => {
    let reply = '';
    const socket = net.connect(Number(new URL(base).port), new URL(base).hostname);
    socket.setTimeout(5000, () => socket.destroy(new Error('no reply to ' + target)));
    socket.on('data', chunk => { reply += chunk; }).on('end', () => resolve(reply)).on('error', reject)
      .write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
  });
  for (const target of ['//', '///', '//:/../oauth/token', 'http://[/oauth/token']) {
    assert.match(await send(target), /^HTTP\/1\.1 400 /, target);
  }
  assert.equal((await call('/oauth/jwks')).status, 200);
});

test('unknown OAuth routes return 404 without executing GraphQL', async () => {
  const query = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ __typename }' }) };
  for (const pathname of ['/oauth', '/oauth/', '/oauth/missing/nested', '/oauth/jwks']) {
    const response = await call(pathname, query);
    assert.equal(response.status, 404, pathname);
    assert.deepEqual(await response.json(), { error: 'not_found' }, pathname);
  }
  assert.equal((await call('/oauth/missing?query=%7B__typename%7D')).status, 404);
  assert.deepEqual(await (await call('/graphql', query)).json(), { data: { __typename: 'Query' } });
});

test('Claude signs in with PKCE and consent, and its token passes Apollo and reaches GraphQL as the user', async () => {
  const clientId = await newClient();
  const { verifier, challenge } = pkce();
  const id = await requestId(clientId, challenge);
  const view = (await graphql(VIEW, { id }, aliceApp)).data!.oauthAuthorizationRequest;
  keep(view.consentToken);
  assert.deepEqual([view.clientName, view.redirectHost, view.scopes], ['Claude', 'claude.ai', ['mcp']]);
  // Allow returns the API's one-time completion URL, not the code.
  const completion = new URL((await graphql(APPROVE, { id, token: view.consentToken }, aliceApp)).data!.approveOAuthAuthorization);
  keep(completion.searchParams.get('approval')!);
  assert.equal(completion.origin + completion.pathname, base + '/oauth/complete');
  assert.equal(completion.searchParams.get('request'), id);
  assert.equal((await prisma.oAuthCode.findUniqueOrThrow({ where: { id } })).codeHash, null);
  const completed = await complete(completion, browsers.get(id));
  assert.equal(completed.status, 302);
  assert.deepEqual([completed.headers.get('cache-control'), completed.headers.get('referrer-policy')], ['no-store', 'no-referrer']);
  // The consent cookie is cleared once it has done its job.
  assert.equal(completed.headers.get('set-cookie'), expiredCookie(browsers.get(id)!));
  const back = new URL(completed.headers.get('location')!);
  const code = keep(back.searchParams.get('code')!);
  assert.equal(back.origin + back.pathname, CLAUDE_CALLBACK);
  assert.equal(back.searchParams.get('state'), 'state-123');
  assert.equal(back.searchParams.get('iss'), base);
  // Only the code's hash is stored, and it lasts 60 seconds.
  const stored = await prisma.oAuthCode.findUniqueOrThrow({ where: { id } });
  assert.equal(stored.codeHash, hashToken(code));
  assert.ok(stored.expiresAt.getTime() - Date.now() <= 60_000);

  const result = await tokenRequest({
    grant_type: 'authorization_code', code, redirect_uri: CLAUDE_CALLBACK, client_id: clientId, code_verifier: verifier, resource: MCP_URL,
  });
  assert.equal(result.status, 200);
  assert.equal(result.cacheControl, 'no-store');
  const tokens = result.body as Tokens;
  keep(tokens.access_token);
  keep(tokens.refresh_token);
  assert.deepEqual([tokens.token_type, tokens.expires_in, tokens.scope], ['Bearer', 900, 'mcp']);
  const { header, payload } = jwt.decode(tokens.access_token, { complete: true }) as { header: jwt.JwtHeader; payload: jwt.JwtPayload };
  assert.deepEqual([header.alg, header.typ, typeof header.kid], ['RS256', 'at+jwt', 'string']);
  assert.deepEqual([payload.iss, payload.aud, payload.sub, payload.client_id, payload.scope], [base, MCP_URL, 'alice', clientId, 'mcp']);
  assert.equal(payload.exp! - payload.iat!, 900);
  assert.equal(payload.nbf, payload.iat);
  assert.equal(typeof payload.jti, 'string');
  assert.ok(await apolloAccepts(tokens.access_token));
  assert.equal(await me(tokens.access_token), 'alice');
  // The refresh token is 256 random bits, stored only as its SHA-256.
  assert.equal(Buffer.from(tokens.refresh_token, 'base64url').length, 32);
  assert.equal(await prisma.oAuthRefreshToken.count({ where: { tokenHash: hashToken(tokens.refresh_token) } }), 1);
  assert.equal(await prisma.oAuthRefreshToken.count({ where: { tokenHash: tokens.refresh_token } }), 0);
});

test('refresh tokens rotate, and reusing an old one revokes the whole connection', async () => {
  const { clientId, tokens } = await signIn();
  const rotated = await refresh(clientId, tokens.refresh_token);
  assert.equal(rotated.status, 200);
  assert.equal(rotated.cacheControl, 'no-store');
  assert.notEqual(rotated.body.refresh_token, tokens.refresh_token);
  assert.equal(await me(rotated.body.access_token), 'alice');
  // Another client cannot use it, and trying does not spend it.
  assert.equal((await refresh(await newClient(), rotated.body.refresh_token)).body.error, 'invalid_grant');
  const replay = await refresh(clientId, tokens.refresh_token);
  assert.deepEqual([replay.status, replay.body.error, replay.cacheControl], [400, 'invalid_grant', 'no-store']);
  // Both holders are out: the newest refresh token and every access token stop working.
  assert.equal((await refresh(clientId, rotated.body.refresh_token)).body.error, 'invalid_grant');
  assert.equal(await me(rotated.body.access_token), null);
  assert.equal(await me(tokens.access_token), null);
});

test('a reused authorization code revokes the tokens it issued', async () => {
  const clientId = await newClient();
  const { verifier, challenge } = pkce();
  const code = (await approve(await requestId(clientId, challenge))).searchParams.get('code')!;
  const exchange = () => tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: CLAUDE_CALLBACK, client_id: clientId, code_verifier: verifier });
  const first = await exchange();
  assert.equal(first.status, 200);
  keep(first.body.access_token);
  keep(first.body.refresh_token);
  assert.equal((await exchange()).body.error, 'invalid_grant');
  assert.equal(await me(first.body.access_token), null);
  assert.equal((await refresh(clientId, first.body.refresh_token)).body.error, 'invalid_grant');
});

test('authorize answers bad clients and redirects itself, and returns other errors to the registered redirect', async () => {
  const clientId = await newClient();
  const { challenge } = pkce();
  // Never sent anywhere: an unknown client or a redirect it did not register.
  for (const overrides of [
    { client_id: 'unknown' }, { client_id: null }, { redirect_uri: 'https://evil.example/callback' },
    { redirect_uri: CLAUDE_CALLBACK + '/extra' }, { redirect_uri: 'https://claude.com/api/mcp/auth_callback' }, { redirect_uri: null },
  ]) {
    const response = await call(authorizeUrl(clientId, challenge, overrides));
    assert.equal(response.status, 400, JSON.stringify(overrides));
    assert.equal(response.headers.get('location'), null);
  }
  const cases: [Record<string, string | null>, string][] = [
    [{ code_challenge: null }, 'invalid_request'],
    [{ code_challenge_method: null }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: 'too-short' }, 'invalid_request'],
    [{ state: null }, 'invalid_request'],
    [{ resource: base + '/graphql' }, 'invalid_target'],
    [{ resource: null }, 'invalid_target'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ scope: 'mcp admin' }, 'invalid_scope'],
  ];
  for (const [overrides, error] of cases) {
    const response = await call(authorizeUrl(clientId, challenge, overrides));
    assert.equal(response.status, 302, JSON.stringify(overrides));
    const location = new URL(response.headers.get('location')!);
    assert.equal(location.origin + location.pathname, CLAUDE_CALLBACK);
    assert.equal(location.searchParams.get('error'), error, JSON.stringify(overrides));
    assert.equal(location.searchParams.get('state'), overrides.state === null ? null : 'state-123');
  }
  assert.equal(await prisma.oAuthCode.count({ where: { clientId } }), 0);
});

test('the token endpoint refuses a wrong or missing verifier, another redirect or client, an expired code and other grants', async () => {
  const clientId = await newClient([CLAUDE_CALLBACK, 'https://claude.com/api/mcp/auth_callback']);
  const otherClient = await newClient();
  const right = { grant_type: 'authorization_code', redirect_uri: CLAUDE_CALLBACK, client_id: clientId };
  const attempts: [string, (verifier: string) => Record<string, string>, string?][] = [
    ['wrong verifier', () => ({ ...right, code_verifier: pkce().verifier })],
    ['missing verifier', () => right],
    ['another registered redirect', verifier => ({ ...right, code_verifier: verifier, redirect_uri: 'https://claude.com/api/mcp/auth_callback' })],
    ['another client', verifier => ({ ...right, code_verifier: verifier, client_id: otherClient })],
    ['expired code', verifier => ({ ...right, code_verifier: verifier }), 'expire'],
  ];
  for (const [name, fields, expire] of attempts) {
    const { verifier, challenge } = pkce();
    const id = await requestId(clientId, challenge);
    const code = (await approve(id)).searchParams.get('code')!;
    if (expire) await prisma.oAuthCode.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const result = await tokenRequest({ ...fields(verifier), code });
    assert.deepEqual([result.status, result.body.error, result.cacheControl], [400, 'invalid_grant', 'no-store'], name);
    // One attempt per code: the right verifier afterwards fails too.
    assert.equal((await tokenRequest({ ...right, code, code_verifier: verifier })).body.error, 'invalid_grant', name);
  }
  for (const grant_type of ['password', 'client_credentials', 'implicit', '']) {
    const result = await tokenRequest({ grant_type, client_id: clientId, username: 'alice@example.test', password: 'guess' });
    assert.deepEqual([result.status, result.body.error], [400, 'unsupported_grant_type'], grant_type);
  }
  assert.equal(await prisma.oAuthGrant.count({ where: { clientId } }), 0);
});

test('registration takes only the Claude callbacks and loopback addresses, for public clients', async () => {
  for (const uris of [
    ['https://evil.example/callback'], [CLAUDE_CALLBACK + '/extra'], [CLAUDE_CALLBACK + '?next=x'], ['http://claude.ai/api/mcp/auth_callback'],
    ['http://localhost/callback'], ['http://127.0.0.1.evil.example:8080/cb'], ['http://localhost:8080/cb#x'], ['https://localhost:8080/cb'],
    [CLAUDE_CALLBACK, 'https://evil.example/callback'], [], 'not-a-list',
    // Dot segments would give one loopback redirect two spellings.
    ['http://127.0.0.1:5000/cb/../x'], ['http://localhost:5000/./cb'], ['http://localhost:5000/cb/..'],
    // Loopback in any spelling other than the plain one, even where URL parsing would normalize it.
    ['http://127.0.0.1:3000\\@evil.example/cb'], ['http://0x7f.1:3000/cb'], ['http://2130706433:3000/cb'], ['http://localhost:3000/cb\n'],
  ]) {
    const response = await register(uris);
    assert.equal(response.status, 400, JSON.stringify(uris));
    assert.equal((await response.json()).error, 'invalid_redirect_uri');
  }
  for (const extra of [{ token_endpoint_auth_method: 'client_secret_basic' }, { grant_types: ['password'] }, { grant_types: ['implicit'] }, { response_types: ['token'] }]) {
    const response = await register([CLAUDE_CALLBACK], extra);
    assert.equal(response.status, 400, JSON.stringify(extra));
    assert.equal((await response.json()).error, 'invalid_client_metadata');
  }
  // RFC 8252: Claude Code may come back on any loopback port, but only to its registered host and path.
  const loopbackClient = await newClient(['http://127.0.0.1:33418/callback']);
  const { challenge } = pkce();
  await requestId(loopbackClient, challenge, { redirect_uri: 'http://127.0.0.1:51000/callback' });
  for (const redirect_uri of ['http://127.0.0.1:51000/other', 'http://localhost:51000/callback']) {
    assert.equal((await call(authorizeUrl(loopbackClient, challenge, { redirect_uri }))).status, 400, redirect_uri);
  }
  // A path with dots in names is still fine.
  assert.equal((await register(['http://localhost:5000/.well-known/cb.v2'])).status, 201);
});

test('unused clients and unapproved requests are deleted, while connected clients and used codes stay', async () => {
  const unused = await newClient();
  const { clientId: connected, grantId } = await signIn();
  const waiting = await newClient();
  const { challenge } = pkce();
  const pendingId = await requestId(waiting, challenge);
  const ids = [unused, connected, waiting];
  await prisma.oAuthClient.updateMany({ where: { id: { in: ids } }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
  const remaining = async () => (await prisma.oAuthClient.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(row => row.id).sort();
  await newClient();
  // A client mid-consent is kept with its request.
  assert.deepEqual(await remaining(), [connected, waiting].sort());
  const usedCode = await prisma.oAuthCode.findFirstOrThrow({ where: { grantId } });
  const expired = new Date(Date.now() - 1000);
  await prisma.oAuthCode.updateMany({ where: { id: { in: [pendingId, usedCode.id] } }, data: { expiresAt: expired } });
  await newClient();
  // The request nobody approved goes at its expiry, and its client with it. A used code stays a
  // day so a second use can still revoke, and a client that connected once stays for reconnects.
  assert.equal(await prisma.oAuthCode.count({ where: { id: pendingId } }), 0);
  assert.equal(await prisma.oAuthCode.count({ where: { id: usedCode.id } }), 1);
  assert.deepEqual(await remaining(), [connected]);
  const gone = await call(authorizeUrl(unused, challenge));
  assert.deepEqual([gone.status, (await gone.json()).error], [400, 'invalid_client']);
});

test('registration and authorization enforce database-wide ceilings, even for concurrent callers', async () => {
  const clientId = await newClient();
  const { challenge } = pkce();
  const clientSlots = MAX_OAUTH_CLIENTS - await prisma.oAuthClient.count() - 1;
  const codeSlots = MAX_OAUTH_CODES - await prisma.oAuthCode.count() - 1;
  const future = new Date(Date.now() + 60_000).toISOString();
  try {
    await prisma.$executeRaw`
      WITH RECURSIVE fill(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM fill WHERE n < ${clientSlots})
      INSERT INTO OAuthClient (id, name, redirectUris)
      SELECT 'capacity-client-' || n, 'Capacity fixture', '[]' FROM fill
    `;
    await prisma.$executeRaw`
      WITH RECURSIVE fill(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM fill WHERE n < ${codeSlots})
      INSERT INTO OAuthCode (id, clientId, redirectUri, codeChallenge, state, resource, scope, expiresAt)
      SELECT 'capacity-code-' || n, ${clientId}, ${CLAUDE_CALLBACK}, ${challenge}, '', ${MCP_URL}, 'mcp', ${future} FROM fill
    `;
    for (const [makeRequest, admitted] of [
      [() => register(), 201],
      [() => call(authorizeUrl(clientId, challenge)), 302],
    ] as const) {
      const responses = await Promise.all([makeRequest(), makeRequest(), makeRequest()]);
      assert.deepEqual(responses.map(response => response.status).sort(), [admitted, 503, 503]);
      for (const response of responses.filter(response => response.status === 503)) {
        assert.equal((await response.json()).error, 'temporarily_unavailable');
        assert.ok(Number(response.headers.get('retry-after')) > 0);
        assert.equal(response.headers.get('set-cookie'), null);
      }
    }
    assert.equal(await prisma.oAuthClient.count(), MAX_OAUTH_CLIENTS);
    assert.equal(await prisma.oAuthCode.count(), MAX_OAUTH_CODES);
    await prisma.oAuthClient.update({ where: { id: 'capacity-client-1' }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
    await prisma.oAuthCode.update({ where: { id: 'capacity-code-1' }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await call(authorizeUrl(clientId, challenge))).status, 302);
    assert.equal((await register()).status, 201);
    assert.equal(await prisma.oAuthClient.count(), MAX_OAUTH_CLIENTS);
    assert.equal(await prisma.oAuthCode.count(), MAX_OAUTH_CODES);
  } finally {
    await prisma.oAuthCode.deleteMany({ where: { id: { startsWith: 'capacity-code-' } } });
    await prisma.oAuthClient.deleteMany({ where: { id: { startsWith: 'capacity-client-' } } });
  }
});

test('GraphQL refuses Claude tokens with the wrong audience, issuer, algorithm, key, type, grant or times', async () => {
  const { tokens } = await signIn();
  const decoded = jwt.decode(tokens.access_token, { complete: true })!;
  const claims = decoded.payload as jwt.JwtPayload;
  const kid = decoded.header.kid!;
  const now = Math.floor(Date.now() / 1000);
  const sign = (changes: Record<string, unknown>, key = signing.privateKey, typ = 'at+jwt') => {
    const payload: Record<string, unknown> = { ...claims, ...changes };
    for (const name of Object.keys(payload)) if (payload[name] === undefined) delete payload[name];
    return keep(jwt.sign(payload, key, { algorithm: 'RS256', keyid: kid, header: { alg: 'RS256', typ } }));
  };
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const forge = (alg: string, signature: (unsigned: string) => string) => {
    const unsigned = `${encode({ alg, typ: 'at+jwt', kid })}.${encode(claims)}`;
    return keep(`${unsigned}.${signature(unsigned)}`);
  };
  const publicPem = signing.publicKey.export({ format: 'pem', type: 'spki' }).toString();
  // The same claims re-signed with the real key pass, so each refusal below is about its one change.
  assert.equal(await me(sign({})), 'alice');
  const refused: Record<string, string> = {
    'wrong audience': sign({ aud: base + '/graphql' }),
    'no audience': sign({ aud: undefined }),
    'wrong issuer': sign({ iss: 'https://evil.example' }),
    'expired': sign({ iat: now - 3600, nbf: now - 3600, exp: now - 60 }),
    'not yet valid': sign({ nbf: now + 600, exp: now + 1200 }),
    'no expiry': sign({ exp: undefined }),
    'no nbf': sign({ nbf: undefined }),
    'another key with the same kid': sign({}, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey),
    'not an access token': sign({}, signing.privateKey, 'JWT'),
    'alg none': forge('none', () => ''),
    'HS256 keyed with the public key': forge('HS256', unsigned => createHmac('sha256', publicPem).update(unsigned).digest('base64url')),
    'unknown grant': sign({ gid: 'no-such-grant' }),
    'another user than the grant': sign({ sub: 'bob' }),
    'another client than the grant': sign({ client_id: 'no-such-client' }),
  };
  for (const [name, token] of Object.entries(refused)) assert.equal(await me(token), null, name);
  // Apollo's own check: the app's login token is not a valid token at /mcp, nor is a wrong audience.
  assert.equal(await apolloAccepts(aliceApp), false);
  assert.equal(await apolloAccepts(refused['wrong audience']), false);
  assert.equal(await apolloAccepts(refused['expired']), false);
  assert.equal(await apolloAccepts(tokens.access_token), true);
});

test('consent needs the signed-in user\'s own consent token, and deny sends access_denied back', async () => {
  const clientId = await newClient();
  const { challenge } = pkce();
  const id = await requestId(clientId, challenge);
  const bobApp = keep(signAccessToken('bob'));
  assert.equal(errorCode(await graphql(VIEW, { id })), 'UNAUTHENTICATED');
  const consentToken = keep((await graphql(VIEW, { id }, aliceApp)).data!.oauthAuthorizationRequest.consentToken);
  // Bob holding Alice's consent token, or Alice with a made-up one, cannot approve.
  for (const [token, value] of [[bobApp, consentToken], [aliceApp, 'forged'], [aliceApp, '']]) {
    assert.equal(errorCode(await graphql(APPROVE, { id, token: value }, token)), 'FORBIDDEN');
  }
  const pending = await prisma.oAuthCode.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([pending.codeHash, pending.userId], [null, null]);
  const denial = new URL((await graphql(DENY, { id, token: consentToken }, aliceApp)).data!.denyOAuthAuthorization);
  assert.equal(denial.origin + denial.pathname, base + '/oauth/deny');
  keep(denial.searchParams.get('denial')!);
  const cookie = browsers.get(id)!;
  assert.equal((await graphql(VIEW, { id }, aliceApp)).data!.oauthAuthorizationRequest, null);
  assert.equal(errorCode(await graphql(APPROVE, { id, token: consentToken }, aliceApp)), 'BAD_USER_INPUT');
  const forged = new URL(denial);
  forged.searchParams.set('denial', 'wrong');
  await assertNotFinished(await complete(forged, cookie), 'wrong denial secret');
  const finished = await complete(denial, cookie);
  assert.equal(finished.status, 302);
  assert.equal(finished.headers.get('set-cookie'), expiredCookie(cookie));
  assert.equal(finished.headers.get('referrer-policy'), 'no-referrer');
  const denied = new URL(finished.headers.get('location')!);
  assert.equal(denied.origin + denied.pathname, CLAUDE_CALLBACK);
  assert.deepEqual([denied.searchParams.get('error'), denied.searchParams.get('state'), denied.searchParams.get('code')], ['access_denied', 'state-123', null]);
  assert.equal(await prisma.oAuthCode.findUnique({ where: { id } }), null);
  await assertNotFinished(await complete(denial, cookie), 'replayed denial', expiredCookie(cookie));
  // So is an expired one.
  const late = await requestId(clientId, challenge);
  const lateToken = keep((await graphql(VIEW, { id: late }, aliceApp)).data!.oauthAuthorizationRequest.consentToken);
  await prisma.oAuthCode.update({ where: { id: late }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await graphql(VIEW, { id: late }, aliceApp)).data!.oauthAuthorizationRequest, null);
  assert.equal(errorCode(await graphql(APPROVE, { id: late, token: lateToken }, aliceApp)), 'BAD_USER_INPUT');
});

/** The plain error page /oauth/complete shows when it issues nothing. */
async function assertNotFinished(response: Response, name: string, cookie: string | null = null) {
  assert.equal(response.status, 403, name);
  assert.equal(response.headers.get('location'), null, name);
  assert.match(response.headers.get('content-type')!, /^text\/html/, name);
  assert.equal(response.headers.get('cache-control'), 'no-store', name);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer', name);
  assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/, name);
  assert.equal(response.headers.get('set-cookie'), cookie, name);
  assert.match(await response.text(), /could not be finished in this browser.*Do not send this page's address to anyone; start connecting again from Claude/, name);
}

test('a consent link sent to someone else gets them an error page, and the sender no code', async () => {
  // The attacker registers with the Claude callback, authorizes in their own browser and sends Alice the consent link.
  const clientId = await newClient();
  const { challenge } = pkce();
  const id = await requestId(clientId, challenge);
  const attacker = browsers.get(id)!;
  const completion = await allow(id);
  const withoutApproval = new URL(completion);
  withoutApproval.searchParams.delete('approval');
  const wrongApproval = new URL(completion);
  wrongApproval.searchParams.set('approval', keep(randomBytes(32).toString('base64url')));
  // The attacker's browser has the cookie but not the approval's secret, which leaves the request as it was.
  for (const [name, url] of [['no approval secret', withoutApproval], ['wrong approval secret', wrongApproval]] as const) {
    await assertNotFinished(await complete(url, attacker), name);
  }
  const row = await prisma.oAuthCode.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([row.codeHash, row.userId], [null, 'alice']);
  // The consent page is used up either way: it cannot be shown or approved again.
  assert.equal((await graphql(VIEW, { id }, aliceApp)).data!.oauthAuthorizationRequest, null);
  // Control: the cookie and the secret together, which no one party here holds, do complete it.
  const both = await complete(completion, attacker);
  assert.equal(both.status, 302);
  keep(new URL(both.headers.get('location')!).searchParams.get('code')!);
});

test('the real completion URL opened without the right cookie ends the request, so the cookie cannot finish it later', async () => {
  const clientId = await newClient();
  const { challenge } = pkce();
  const other = await requestId(clientId, challenge);
  // Alice's browser has the completion URL but not the cookie. If the attacker later gets that URL
  // back from her, their browser, which has the cookie, still gets no code.
  for (const name of ['no cookie', 'wrong cookie', "another request's cookie"] as const) {
    const id = await requestId(clientId, challenge);
    const attacker = browsers.get(id)!;
    const completion = await allow(id);
    const named = `${cookieName(attacker)}=${id}.`;
    const cookie = {
      'no cookie': undefined,
      'wrong cookie': named + keep(randomBytes(32).toString('base64url')),
      "another request's cookie": browsers.get(other),
    }[name];
    await assertNotFinished(await complete(completion, cookie), name, name === 'wrong cookie' ? expiredCookie(cookie!) : null);
    await assertNotFinished(await complete(completion, attacker), `${name}, then the right cookie and secret`, expiredCookie(attacker));
    assert.equal(await prisma.oAuthCode.findUnique({ where: { id } }), null, name);
  }
});

test('a completion URL works once, and not before approval or after the request expires', async () => {
  const clientId = await newClient();
  const { verifier, challenge } = pkce();
  const id = await requestId(clientId, challenge);
  // Before approval no approval secret exists, so a made-up one does nothing.
  const early = new URL(base + '/oauth/complete');
  early.search = new URLSearchParams({ request: id, approval: keep(randomBytes(32).toString('base64url')) }).toString();
  await assertNotFinished(await complete(early, browsers.get(id)), 'before approval');
  const completion = await allow(id);
  const first = await complete(completion, browsers.get(id));
  assert.equal(first.status, 302);
  const code = keep(new URL(first.headers.get('location')!).searchParams.get('code')!);
  const stored = (await prisma.oAuthCode.findUniqueOrThrow({ where: { id } })).codeHash;
  await assertNotFinished(await complete(completion, browsers.get(id)), 'replayed', expiredCookie(browsers.get(id)!));
  assert.equal((await prisma.oAuthCode.findUniqueOrThrow({ where: { id } })).codeHash, stored);
  const exchanged = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: CLAUDE_CALLBACK, client_id: clientId, code_verifier: verifier });
  assert.equal(exchanged.status, 200);
  keep(exchanged.body.access_token);
  keep(exchanged.body.refresh_token);

  const late = await requestId(clientId, challenge);
  const lateCompletion = await allow(late);
  await prisma.oAuthCode.update({ where: { id: late }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await assertNotFinished(await complete(lateCompletion, browsers.get(late)), 'expired', expiredCookie(browsers.get(late)!));
  assert.equal((await prisma.oAuthCode.findUniqueOrThrow({ where: { id: late } })).codeHash, null);
});

test('the consent cookie is HttpOnly, SameSite=Lax and lasts as long as the request, with __Host- and Secure in production', async () => {
  const clientId = await newClient();
  const { challenge } = pkce();
  const id = await requestId(clientId, challenge);
  const nonce = cookieNonce(browsers.get(id)!);
  assert.equal(Buffer.from(nonce, 'base64url').length, 32);
  const row = await prisma.oAuthCode.findUniqueOrThrow({ where: { id } });
  // Only the nonce's hash is stored.
  assert.equal(row.browserHash, hashToken(nonce));
  // expiresAt is set in Node and createdAt by the database, so they can differ by a few milliseconds.
  assert.ok(Math.abs(row.expiresAt.getTime() - row.createdAt.getTime() - 600_000) < 1000);
  const dev = (await call(authorizeUrl(clientId, challenge))).headers.get('set-cookie')!;
  keep(cookieNonce(dev.split(';')[0]));
  assert.match(dev, /^mcp_consent_[0-4]=[\w-]{24}\.[\w-]{43}; HttpOnly; SameSite=Lax; Max-Age=600; Path=\/oauth$/);
  const mode = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    // In production only the __Host- cookie counts: the unprefixed one is the wrong cookie, which ends the request.
    const unprefixed = await call(authorizeUrl(clientId, challenge));
    const unprefixedId = new URL(unprefixed.headers.get('location')!).searchParams.get('request')!;
    const prefixed = unprefixed.headers.get('set-cookie')!.split(';')[0];
    keep(cookieNonce(prefixed));
    const unprefixedCompletion = await allow(unprefixedId);
    await assertNotFinished(await complete(unprefixedCompletion, prefixed.replace('__Host-', '')), 'unprefixed cookie in production');
    await assertNotFinished(await complete(unprefixedCompletion, prefixed), 'the __Host- cookie after the unprefixed one',
      `${cookieName(prefixed)}=; HttpOnly; SameSite=Lax; Max-Age=0; Secure; Path=/`);
    const authorized = await call(authorizeUrl(clientId, challenge));
    const production = authorized.headers.get('set-cookie')!;
    const prodId = new URL(authorized.headers.get('location')!).searchParams.get('request')!;
    const cookie = production.split(';')[0];
    keep(cookieNonce(cookie));
    assert.equal(production, `${cookie}; HttpOnly; SameSite=Lax; Max-Age=600; Secure; Path=/`);
    assert.match(cookie, new RegExp(`^__Host-mcp_consent_[0-4]=${prodId}\\.[\\w-]{43}$`));
    // Clearing the cookie repeats its attributes.
    const completion = await allow(prodId);
    const completed = await complete(completion, cookie);
    assert.equal(completed.status, 302);
    keep(new URL(completed.headers.get('location')!).searchParams.get('code')!);
    assert.equal(completed.headers.get('set-cookie'), `${cookieName(cookie)}=; HttpOnly; SameSite=Lax; Max-Age=0; Secure; Path=/`);
  } finally {
    if (mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = mode;
  }
});

test('restarting consent bounds the cookie jar and reuses stale slots while preserving other live requests', async () => {
  const jar = new Map<string, string>();
  const header = () => [...jar.values()].join('; ');
  const store = (response: Response) => {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0];
      if (cookie.includes('Max-Age=0')) jar.delete(cookieName(pair));
      else {
        keep(cookieNonce(pair));
        jar.set(cookieName(pair), pair);
      }
    }
  };
  const clientId = await newClient();
  const { challenge } = pkce();
  const start = async () => {
    const response = await call(authorizeUrl(clientId, challenge), { headers: { cookie: header() } });
    assert.equal(response.status, 302);
    store(response);
    return new URL(response.headers.get('location')!).searchParams.get('request')!;
  };
  const oldest = await start();
  await prisma.oAuthCode.update({ where: { id: oldest }, data: { createdAt: new Date(Date.now() - 1000) } });
  const next = await start();
  for (let i = 0; i < 3; i++) await start();
  assert.equal(jar.size, 5);
  const latest = await start();
  assert.equal(jar.size, 5);
  assert.ok(!header().includes(oldest));
  assert.ok(header().includes(latest));
  assert.ok(header().includes(next));

  await prisma.oAuthCode.updateMany({
    where: { clientId, id: { not: latest } }, data: { expiresAt: new Date(Date.now() - 1000) },
  });
  const newest = await start();
  assert.equal(jar.size, 2);
  const completed = await complete(await allow(latest), header());
  assert.equal(completed.status, 302);
  keep(new URL(completed.headers.get('location')!).searchParams.get('code')!);
  store(completed);
  assert.equal(jar.size, 1);
  assert.ok(header().includes(newest));
});

test('a consent cookie issued before the slot change can still complete and is cleared', async () => {
  const id = await requestId(await newClient(), pkce().challenge);
  const cookie = `mcp_consent_${id}=${cookieNonce(browsers.get(id)!)}`;
  const completed = await complete(await allow(id), cookie);
  assert.equal(completed.status, 302);
  keep(new URL(completed.headers.get('location')!).searchParams.get('code')!);
  assert.equal(completed.headers.get('set-cookie'), expiredCookie(cookie));
});

test('Connected apps reports the host and port approved for each grant', async () => {
  const clientId = await newClient([CLAUDE_CALLBACK, 'https://claude.com/api/mcp/auth_callback', 'http://localhost:3000/callback']);
  const claude = await signIn(clientId, 'https://claude.com/api/mcp/auth_callback');
  const local = await signIn(clientId, 'http://localhost:5000/callback');
  const connections = async () => {
    const result = await graphql('{ connectedApps { id redirectHost } }', {}, aliceApp);
    return new Map<string, string>(result.data!.connectedApps.map((app: { id: string; redirectHost: string }) => [app.id, app.redirectHost]));
  };
  const apps = await connections();
  assert.equal(apps.get(claude.grantId), 'claude.com');
  assert.equal(apps.get(local.grantId), 'localhost:5000');
  await prisma.oAuthGrant.update({ where: { id: local.grantId }, data: { redirectHost: null } });
  assert.equal((await connections()).get(local.grantId), 'unknown host');
});

test('Settings lists the connection, Claude cannot manage it, and revoking it ends access at once', async () => {
  const { clientId, tokens, grantId } = await signIn();
  const list = await graphql('{ connectedApps { id clientName redirectHost createdAt lastUsedAt } mcpConnectorUrl }', {}, aliceApp);
  const app = list.data!.connectedApps.find((item: { id: string }) => item.id === grantId);
  assert.deepEqual([app.clientName, app.redirectHost, typeof app.lastUsedAt], ['Claude', 'claude.ai', 'string']);
  assert.equal(list.data!.mcpConnectorUrl, MCP_URL);
  for (const query of ['{ connectedApps { id } }', '{ mcpConnectorUrl }', `mutation { revokeConnectedApp(id: "${grantId}") }`,
    '{ oauthAuthorizationRequest(id: "x") { clientName } }', 'mutation { approveOAuthAuthorization(id: "x", consentToken: "x") }']) {
    assert.equal(errorCode(await graphql(query, {}, tokens.access_token)), 'FORBIDDEN', query);
  }
  const revoke = 'mutation($id: ID!) { revokeConnectedApp(id: $id) }';
  assert.equal((await graphql(revoke, { id: grantId }, keep(signAccessToken('bob')))).data!.revokeConnectedApp, false);
  assert.equal(await me(tokens.access_token), 'alice');
  assert.equal((await graphql(revoke, { id: grantId }, aliceApp)).data!.revokeConnectedApp, true);
  assert.equal(await me(tokens.access_token), null);
  assert.equal((await refresh(clientId, tokens.refresh_token)).body.error, 'invalid_grant');
  const after = await graphql('{ connectedApps { id } }', {}, aliceApp);
  assert.equal(after.data!.connectedApps.some((item: { id: string }) => item.id === grantId), false);
});

test('/oauth/revoke ends a connection from its refresh or access token and answers 200 for unknown tokens', async () => {
  const byRefresh = await signIn();
  const response = await call('/oauth/revoke', form({ token: byRefresh.tokens.refresh_token, client_id: byRefresh.clientId }));
  assert.deepEqual([response.status, response.headers.get('cache-control')], [200, 'no-store']);
  assert.equal(await me(byRefresh.tokens.access_token), null);
  const byAccess = await signIn();
  const access = await call('/oauth/revoke', form({ token: byAccess.tokens.access_token, token_type_hint: 'access_token', client_id: byAccess.clientId }));
  assert.equal(access.status, 200);
  assert.equal(await me(byAccess.tokens.access_token), null);
  assert.equal((await refresh(byAccess.clientId, byAccess.tokens.refresh_token)).body.error, 'invalid_grant');
  assert.equal((await call('/oauth/revoke', form({ token: 'unknown' }))).status, 200);
});

test('connections end after 30 days, refresh tokens after 14 idle days, and never outlive their connection', async () => {
  const first = await signIn();
  const grant = await prisma.oAuthGrant.findUniqueOrThrow({ where: { id: first.grantId } });
  const days = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 86_400_000);
  assert.equal(days(grant.createdAt, grant.expiresAt), 30);
  const row = await prisma.oAuthRefreshToken.findUniqueOrThrow({ where: { tokenHash: hashToken(first.tokens.refresh_token) } });
  assert.equal(days(row.createdAt, row.expiresAt), 14);
  await prisma.oAuthRefreshToken.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await refresh(first.clientId, first.tokens.refresh_token)).body.error, 'invalid_grant');

  const second = await signIn();
  await prisma.oAuthGrant.update({ where: { id: second.grantId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await refresh(second.clientId, second.tokens.refresh_token)).body.error, 'invalid_grant');
  assert.equal(await me(second.tokens.access_token), null);

  const third = await signIn();
  const ending = new Date(Date.now() + 86_400_000);
  await prisma.oAuthGrant.update({ where: { id: third.grantId }, data: { expiresAt: ending } });
  const rotated = await refresh(third.clientId, third.tokens.refresh_token);
  assert.equal(rotated.status, 200);
  const successor = await prisma.oAuthRefreshToken.findUniqueOrThrow({ where: { tokenHash: hashToken(rotated.body.refresh_token) } });
  assert.equal(successor.expiresAt.getTime(), ending.getTime());
});

test('removing someone from an organization ends their Claude connections and their approved codes', async () => {
  const { clientId, tokens } = await signIn();
  const { verifier, challenge } = pkce();
  const code = (await approve(await requestId(clientId, challenge))).searchParams.get('code')!;
  const removed = await graphql('mutation { removeOrganizationMember(userId: "alice", organizationId: "org") }', {}, keep(signAccessToken('owner')));
  assert.equal(removed.data!.removeOrganizationMember, true);
  assert.equal(await me(tokens.access_token), null);
  assert.equal(await prisma.oAuthGrant.count({ where: { userId: 'alice' } }), 0);
  // A code approved before the removal does not become a new connection within its 60 seconds.
  const late = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: CLAUDE_CALLBACK, client_id: clientId, code_verifier: verifier });
  assert.deepEqual([late.status, late.body.error], [400, 'invalid_grant']);
  assert.equal(await prisma.oAuthGrant.count({ where: { userId: 'alice' } }), 0);
});

test('a code only turns into tokens for the resource it was approved for', async () => {
  const clientId = await newClient();
  const { verifier, challenge } = pkce();
  const code = (await approve(await requestId(clientId, challenge))).searchParams.get('code')!;
  process.env.MCP_PUBLIC_URL = base + '/other-mcp';
  try {
    const result = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: CLAUDE_CALLBACK, client_id: clientId, code_verifier: verifier });
    assert.deepEqual([result.status, result.body.error], [400, 'invalid_grant']);
  } finally {
    process.env.MCP_PUBLIC_URL = MCP_URL;
  }
  assert.equal(await prisma.oAuthGrant.count({ where: { clientId } }), 0);
});

test('over HTTP a Claude token reaches the allowlisted fields and gets 403 for every other field', async () => {
  const { tokens } = await signIn();
  const asClaude = async (query: string) => {
    const response = await call('/', {
      method: 'POST', body: JSON.stringify({ query }),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokens.access_token },
    });
    return { status: response.status, body: await response.json() as Result };
  };
  // An earlier test removed alice from her organization, so both lists are empty.
  const ok = await asClaude('{ __typename me { id } organizations { id } clients { id } }');
  assert.deepEqual([ok.status, ok.body.errors, ok.body.data], [200, undefined, {
    __typename: 'Query', me: { id: 'alice' }, organizations: [], clients: [],
  }]);
  const organizations = await prisma.organization.count();
  for (const [query, field] of [
    ['mutation { createOrganization(name: "Made by Claude") { id } }', 'createOrganization'],
    ['mutation { logout }', 'logout'],
    ['{ me { id } connectedApps { id } }', 'connectedApps'],
    ['query { ...Hidden } fragment Hidden on Query { users { id } }', 'users'],
    ['{ ... on Query { connectedApps { id } } }', 'connectedApps'],
    ['{ clients: mcpConnectorUrl }', 'mcpConnectorUrl'],
    ['{ __schema { queryType { name } } }', '__schema'],
  ]) {
    const refused = await asClaude(query);
    assert.deepEqual([refused.status, errorCode(refused.body), refused.body.data], [403, 'FORBIDDEN', undefined], query);
    assert.equal(refused.body.errors![0].message, `Not available to Claude: ${field}.`, query);
  }
  const stats = await asClaude('{ shopifyDailyStats(integrationId: "x", from: "2026-06-01", to: "2026-06-02") { day } }');
  assert.equal(stats.status, 403);
  assert.equal(stats.body.errors![0].message,
    'Not available to Claude: shopifyDailyStats. For Meta and Shopify stats, ask the Meta or Shopify connector.');
  // The limits answer 400, not 403.
  const eleven = await asClaude(`{ ${Array.from({ length: 11 }, (_, i) => `a${i}: me { id }`).join(' ')} }`);
  assert.deepEqual([eleven.status, errorCode(eleven.body), eleven.body.data], [400, 'BAD_USER_INPUT', undefined]);
  assert.equal(await prisma.organization.count(), organizations);
  // The app's own logins are not affected.
  assert.equal((await graphql('{ connectedApps { id } }', {}, aliceApp)).errors, undefined);
});

test('rotating addresses within an IPv6 /64 shares an OAuth rate limit', async () => {
  for (let i = 1; i <= 10; i++) {
    assert.equal((await register([CLAUDE_CALLBACK], {}, `2001:db8::abcd:0:0:${i}`)).status, 201);
  }
  assert.equal((await register([CLAUDE_CALLBACK], {}, '2001:0DB8:0000:0000:abcd:0000:0000:0011')).status, 429);
  assert.equal((await register([CLAUDE_CALLBACK], {}, '2001:db8:0:1::1')).status, 201);
});

test('rate limits answer 429 on register, authorize, complete, deny, token and revoke, and slow sign-in attempts', async () => {
  async function statuses(count: number, request: (i: number) => Promise<Response>) {
    const seen: number[] = [];
    for (let i = 0; i < count; i++) seen.push((await request(i)).status);
    return seen;
  }
  const limited = (seen: number[]) => {
    assert.ok(seen.slice(0, -1).every(status => status !== 429), seen.join());
    assert.equal(seen.at(-1), 429);
  };
  limited(await statuses(11, () => register([CLAUDE_CALLBACK], {}, '203.0.113.1')));
  // Claude.ai registers and refreshes from shared addresses, so an operator can raise those two limits.
  process.env.MCP_OAUTH_REGISTER_PER_MINUTE = '12';
  process.env.MCP_OAUTH_TOKEN_PER_MINUTE = '62';
  try {
    limited(await statuses(13, () => register([CLAUDE_CALLBACK], {}, '203.0.113.11')));
    limited(await statuses(63, () => call('/oauth/token', form({ grant_type: 'refresh_token', client_id: 'x' }, '203.0.113.12'))));
  } finally {
    delete process.env.MCP_OAUTH_REGISTER_PER_MINUTE;
    delete process.env.MCP_OAUTH_TOKEN_PER_MINUTE;
  }
  const clientId = await newClient();
  const { challenge } = pkce();
  limited(await statuses(31, () => call(authorizeUrl(clientId, challenge), { ip: '203.0.113.2' })));
  limited(await statuses(31, () => call('/oauth/complete?request=x&approval=y', { ip: '203.0.113.3' })));
  limited(await statuses(31, () => call('/oauth/deny?request=x&denial=y', { ip: '203.0.113.3' })));
  limited(await statuses(61, i => call('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: 'x', client_id: `any-${i}` }, '203.0.113.3'))));
  // A client_id is public, so it is not a rate-limit key: one address naming another client cannot
  // hold that client at 429 for its own requests from elsewhere. Nor can it for authorize.
  const victim = await newClient();
  limited(await statuses(61, () => call('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: 'unknown', client_id: victim }, '203.0.113.6'))));
  assert.equal((await call('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: 'unknown', client_id: victim }))).status, 400);
  assert.equal((await call(authorizeUrl(clientId, challenge))).status, 302);
  limited(await statuses(31, () => call('/oauth/revoke', form({ token: 'x' }, '203.0.113.4'))));
  const throttled = await call('/oauth/revoke', form({ token: 'x' }, '203.0.113.4'));
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);
  assert.equal(throttled.headers.get('cache-control'), 'no-store');

  const LOGIN = 'mutation($email: String!) { login(email: $email, password: "wrong-password") { accessToken } }';
  const codes = async (count: number, email: (i: number) => string, ip?: () => string) => {
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < count; i++) seen.push(errorCode(await graphql(LOGIN, { email: email(i) }, undefined, ip?.())));
    return seen;
  };
  // Per email address from many addresses, then per address across many email addresses.
  const byEmail = await codes(11, () => 'target@example.test');
  assert.deepEqual([byEmail.slice(0, 10).every(code => code === 'UNAUTHENTICATED'), byEmail[10]], [true, 'TOO_MANY_REQUESTS']);
  const byAddress = await codes(31, i => `guess-${i}@example.test`, () => '203.0.113.5');
  assert.deepEqual([byAddress.slice(0, 30).every(code => code === 'UNAUTHENTICATED'), byAddress[30]], [true, 'TOO_MANY_REQUESTS']);
  // A blocked address is turned away before its attempts count against the email address it names.
  assert.ok((await codes(5, () => 'spared@example.test', () => '203.0.113.5')).every(code => code === 'TOO_MANY_REQUESTS'));
  assert.ok((await codes(10, () => 'spared@example.test')).every(code => code === 'UNAUTHENTICATED'));
  // Only failures pile up against an account: a correct password clears its count.
  const alice = (password: string) => graphql('mutation($email: String!, $password: String!) { login(email: $email, password: $password) { accessToken } }',
    { email: 'alice@example.test', password });
  const wrong = async (count: number) => { for (let i = 0; i < count; i++) assert.equal(errorCode(await alice('wrong-password')), 'UNAUTHENTICATED'); };
  await wrong(9);
  keep((await alice(PASSWORD)).data!.login.accessToken);
  await wrong(9);
  keep((await alice(PASSWORD)).data!.login.accessToken);
});

test('a failure while issuing tokens rolls back, is logged without secrets, and leaves the code usable', async () => {
  const clientId = await newClient();
  const { verifier, challenge } = pkce();
  const code = (await approve(await requestId(clientId, challenge))).searchParams.get('code')!;
  const fields = { grant_type: 'authorization_code', code, redirect_uri: CLAUDE_CALLBACK, client_id: clientId, code_verifier: verifier };
  const printed = output.length;
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fail_refresh_issue BEFORE INSERT ON OAuthRefreshToken
    BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
  try {
    const failed = await tokenRequest(fields);
    assert.deepEqual([failed.status, failed.body.error, failed.cacheControl], [500, 'server_error', 'no-store']);
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER fail_refresh_issue');
  }
  assert.match(output.slice(printed).join(''), /OAuth request failed/);
  assert.equal(await prisma.oAuthGrant.count({ where: { clientId } }), 0);
  const retried = await tokenRequest(fields);
  assert.equal(retried.status, 200);
  keep(retried.body.access_token);
  keep(retried.body.refresh_token);
});

test('a key rotation keeps the previous key\'s tokens working until it leaves the JWKS', async () => {
  const { clientId, tokens } = await signIn();
  const saved = { key: process.env.MCP_OAUTH_SIGNING_KEY, previous: process.env.MCP_OAUTH_PREVIOUS_PUBLIC_KEY };
  const next = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const modulus = (key: typeof next.publicKey) => key.export({ format: 'jwk' }).n;
  try {
    process.env.MCP_OAUTH_PREVIOUS_PUBLIC_KEY = signing.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    process.env.MCP_OAUTH_SIGNING_KEY = next.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const { keys } = await (await call('/oauth/jwks')).json();
    assert.deepEqual(keys.map((key: { n: string }) => key.n), [modulus(next.publicKey), modulus(signing.publicKey)]);
    assert.equal(await me(tokens.access_token), 'alice');
    assert.ok(await apolloAccepts(tokens.access_token));
    // New tokens are signed with the new key.
    const rotated = await refresh(clientId, tokens.refresh_token);
    assert.equal(jwt.decode(rotated.body.access_token, { complete: true })!.header.kid, keys[0].kid);
    assert.equal(await me(rotated.body.access_token), 'alice');
    delete process.env.MCP_OAUTH_PREVIOUS_PUBLIC_KEY;
    assert.equal(await me(tokens.access_token), null);
    assert.equal(await apolloAccepts(tokens.access_token), false);
    assert.equal(await me(rotated.body.access_token), 'alice');
  } finally {
    process.env.MCP_OAUTH_SIGNING_KEY = saved.key;
    if (saved.previous === undefined) delete process.env.MCP_OAUTH_PREVIOUS_PUBLIC_KEY;
    else process.env.MCP_OAUTH_PREVIOUS_PUBLIC_KEY = saved.previous;
  }
});

test('in production without a signing key, MCP sign-in is off: 404s, no Claude access, one log line', async () => {
  const { tokens } = await signIn();
  const saved = { mode: process.env.NODE_ENV, key: process.env.MCP_OAUTH_SIGNING_KEY };
  const printed = output.length;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.MCP_OAUTH_SIGNING_KEY;
    for (const pathname of ['/.well-known/oauth-authorization-server', '/oauth/jwks', '/oauth/authorize']) {
      assert.equal((await call(pathname)).status, 404, pathname);
    }
    assert.equal((await call('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))).status, 404);
    assert.equal(await me(tokens.access_token), null);
    assert.equal((await graphql('{ mcpConnectorUrl }', {}, aliceApp)).data!.mcpConnectorUrl, null);
  } finally {
    if (saved.mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.mode;
    process.env.MCP_OAUTH_SIGNING_KEY = saved.key;
  }
  assert.equal(output.slice(printed).join('').split('MCP sign-in is off').length - 1, 1);
  assert.equal(await me(tokens.access_token), 'alice');
});

test('nothing printed during these tests contains a token, code, verifier, consent token, consent cookie, approval secret or password', () => {
  // The capture saw the server's own console output, so an empty scan would not pass by accident.
  const printed = output.join('');
  assert.match(printed, /OAuth request failed/);
  assert.match(printed, /MCP sign-in is off/);
  assert.ok(secrets.size > 50, String(secrets.size));
  for (const secret of secrets) assert.ok(!printed.includes(secret), 'a secret was printed');
});
