import { tokenAlgorithm, verifyAccessToken, verifyMcpAccessToken } from './auth.js';
import { prisma } from './prisma.js';

export interface Context {
  userId: string | null;
  // Set when the request carries a Claude (MCP) access token instead of an app login.
  mcp?: { grantId: string; clientId: string };
  // The caller's address, for rate limits.
  ip?: string;
}

/** App login tokens only (HS256). */
export function userIdFromAuthHeader(auth?: string): string | null {
  if (!auth?.startsWith('Bearer ')) return null;
  return verifyAccessToken(auth.slice(7));
}

/**
 * App logins are HS256 tokens. Claude's are RS256, accepted only with the MCP audience and while
 * the grant they were issued under is live, so revoking it in Settings ends access at once.
 */
/** Whether a Claude (MCP) caller's grant is still live; true for app logins. */
export async function mcpGrantLive(ctx: Context, db: Pick<typeof prisma, 'oAuthGrant'> = prisma): Promise<boolean> {
  if (!ctx.mcp) return true;
  return !!await db.oAuthGrant.findFirst({
    where: { id: ctx.mcp.grantId, userId: ctx.userId ?? '', clientId: ctx.mcp.clientId, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
}

export async function contextFromAuthHeader(auth?: string, ip?: string): Promise<Context> {
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
  if (tokenAlgorithm(token) !== 'RS256') return { userId: userIdFromAuthHeader(auth), ip };
  const claims = verifyMcpAccessToken(token);
  const grant = claims && await prisma.oAuthGrant.findFirst({
    where: { id: claims.grantId, userId: claims.userId, clientId: claims.clientId, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (!claims || !grant) return { userId: null, ip };
  return { userId: claims.userId, mcp: { grantId: claims.grantId, clientId: claims.clientId }, ip };
}
