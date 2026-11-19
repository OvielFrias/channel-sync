import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { apiPublicUrl } from './services/public-url.js';

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function jwtSecret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET missing');
  return s;
}

export function signAccessToken(userId: string): string {
  return jwt.sign({ sub: userId }, jwtSecret(), {
    expiresIn: process.env.JWT_ACCESS_TTL ?? '15m',
  } as jwt.SignOptions);
}

/** App login tokens only: HMAC with JWT_SECRET. Claude's RS256 tokens never pass here. */
export function verifyAccessToken(token: string): string | null {
  try {
    const decoded = jwt.verify(token, jwtSecret(), { algorithms: ['HS256'] }) as { sub: string };
    return decoded.sub;
  } catch {
    return null;
  }
}

export function newRefreshToken(): { token: string; tokenHash: string } {
  const token = randomBytes(48).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  return { token, tokenHash };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// MCP sign-in (Claude). Access tokens are RS256 JWTs signed with a key kept apart from
// JWT_SECRET; Apollo MCP checks them against the public keys at /oauth/jwks.

export const MCP_SCOPE = 'mcp';
export const MCP_ACCESS_TTL_SECONDS = 15 * 60;

type PublicKey = { publicKey: KeyObject; kid: string };
type SigningKey = PublicKey & { privateKey: KeyObject };

function rsa(key: KeyObject, name: string): KeyObject {
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error(name + ' must be an RSA key of at least 2048 bits');
  }
  return key;
}

/** RFC 7638 JWK thumbprint, used as the kid. */
function thumbprint(publicKey: KeyObject): string {
  const { e, kty, n } = publicKey.export({ format: 'jwk' });
  return createHash('sha256').update(JSON.stringify({ e, kty, n })).digest('base64url');
}

function signingKey(privateKey: KeyObject): SigningKey {
  const publicKey = createPublicKey(rsa(privateKey, 'MCP_OAUTH_SIGNING_KEY'));
  return { privateKey, publicKey, kid: thumbprint(publicKey) };
}

/** PKCS8 DER, or the PKCS1 DER that `openssl genpkey -outform DER` writes for RSA on OpenSSL 3.0. */
function derPrivateKey(der: Buffer): KeyObject {
  try {
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  } catch {
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs1' });
  }
}

let devKey: SigningKey | undefined;
let configured: { encoded: string; key: SigningKey } | undefined;

/**
 * MCP_OAUTH_SIGNING_KEY is a base64 PKCS8 DER RSA key (backend/docs/mcp-oauth-keys.md). Unset outside
 * production, a key is made in memory and lost on restart. Unset in production, MCP sign-in is off.
 */
function mcpSigningKey(): SigningKey | null {
  const encoded = process.env.MCP_OAUTH_SIGNING_KEY?.trim();
  if (!encoded) {
    if (process.env.NODE_ENV === 'production') return null;
    return devKey ??= signingKey(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey);
  }
  if (configured?.encoded !== encoded) {
    configured = { encoded, key: signingKey(derPrivateKey(Buffer.from(encoded, 'base64'))) };
  }
  return configured.key;
}

let cachedPrevious: { encoded: string; key: PublicKey } | undefined;

/** During a rotation, the old key's public half (base64 SPKI DER) keeps tokens it signed valid. */
function previousPublicKey(): PublicKey | null {
  const encoded = process.env.MCP_OAUTH_PREVIOUS_PUBLIC_KEY?.trim();
  if (!encoded) return null;
  if (cachedPrevious?.encoded !== encoded) {
    const publicKey = rsa(createPublicKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'spki' }), 'MCP_OAUTH_PREVIOUS_PUBLIC_KEY');
    cachedPrevious = { encoded, key: { publicKey, kid: thumbprint(publicKey) } };
  }
  return cachedPrevious.key;
}

/**
 * Issuer (the API's public origin), audience (the MCP server's URL) and signing key, or null while
 * MCP sign-in is off. Read on every call so a changed environment takes effect without a rebuild.
 */
export function mcpOAuth(): { issuer: string; audience: string; key: SigningKey } | null {
  const issuer = process.env.MCP_ISSUER_URL?.trim().replace(/\/+$/, '') || apiPublicUrl();
  if (!issuer) return null;
  const audience = process.env.MCP_PUBLIC_URL?.trim() || issuer + '/mcp';
  const key = mcpSigningKey();
  return key ? { issuer, audience, key } : null;
}

function verificationKeys(current: SigningKey): PublicKey[] {
  const previous = previousPublicKey();
  return previous && previous.kid !== current.kid ? [current, previous] : [current];
}

export function mcpJwks(current: SigningKey) {
  return {
    keys: verificationKeys(current).map(({ publicKey, kid }) => ({ ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' })),
  };
}

export type McpClaims = { userId: string; clientId: string; grantId: string };

export function signMcpAccessToken(claims: McpClaims): string {
  const config = mcpOAuth();
  if (!config) throw new Error('MCP sign-in is off');
  return jwt.sign({ client_id: claims.clientId, scope: MCP_SCOPE, gid: claims.grantId }, config.key.privateKey, {
    algorithm: 'RS256',
    keyid: config.key.kid,
    header: { alg: 'RS256', typ: 'at+jwt' },
    issuer: config.issuer,
    audience: config.audience,
    subject: claims.userId,
    expiresIn: MCP_ACCESS_TTL_SECONDS,
    notBefore: 0,
    jwtid: randomBytes(16).toString('base64url'),
  });
}

/** The header's alg, or undefined for anything that is not a JWT. */
export function tokenAlgorithm(token: string): string | undefined {
  try {
    return jwt.decode(token, { complete: true })?.header.alg;
  } catch {
    return undefined;
  }
}

/**
 * Checks a Claude access token's signature with the key its kid names, pinned to RS256, and its
 * iss, aud, exp and nbf. Whether its grant is still live is the caller's check (context.ts).
 */
export function verifyMcpAccessToken(token: string): McpClaims | null {
  try {
    const config = mcpOAuth();
    const decoded = jwt.decode(token, { complete: true });
    const key = config && verificationKeys(config.key).find(candidate => candidate.kid === decoded?.header.kid);
    if (!config || !key || decoded?.header.typ !== 'at+jwt') return null;
    const claims = jwt.verify(token, key.publicKey, {
      algorithms: ['RS256'], issuer: config.issuer, audience: config.audience,
    }) as jwt.JwtPayload;
    if (typeof claims.exp !== 'number' || typeof claims.nbf !== 'number' || typeof claims.sub !== 'string'
      || typeof claims.client_id !== 'string' || typeof claims.gid !== 'string') return null;
    return { userId: claims.sub, clientId: claims.client_id, grantId: claims.gid };
  } catch {
    return null;
  }
}
