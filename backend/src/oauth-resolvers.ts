import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { GraphQLError } from 'graphql';
import { prisma } from './prisma.js';
import type { Context } from './context.js';
import { actor, badInput } from './access.js';
import { hashToken, jwtSecret, mcpOAuth } from './auth.js';
import { withParams } from './oauth-server.js';

// The consent page and Settings > Connected apps. Claude's own tokens may not use any of this,
// so it can never approve or extend its own access.
async function appUser(ctx: Context) {
  if (ctx.mcp) throw new GraphQLError('Not available to MCP connections', { extensions: { code: 'FORBIDDEN' } });
  return actor(ctx);
}

// The CSRF token for approve and deny, bound to one request and one signed-in user.
function consentToken(requestId: string, userId: string): string {
  return createHmac('sha256', jwtSecret()).update(`mcp-consent\n${requestId}\n${userId}`).digest('base64url');
}

function checkConsentToken(requestId: string, userId: string, token: string) {
  const expected = Buffer.from(consentToken(requestId, userId));
  const actual = Buffer.from(token);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new GraphQLError('This consent page is out of date. Start again from Claude.', { extensions: { code: 'FORBIDDEN' } });
  }
}

const pending = (id: string) => ({ id, codeHash: null, userId: null, denialHash: null, expiresAt: { gt: new Date() } });
const EXPIRED = 'This sign-in request has expired or was already used. Start again from Claude.';
const redirectHost = (uri: string) => new URL(uri).host;

export const oauthQueries = {
  oauthAuthorizationRequest: async (_: unknown, args: { id: string }, ctx: Context) => {
    const user = await appUser(ctx);
    const request = await prisma.oAuthCode.findFirst({ where: pending(args.id), include: { client: true } });
    if (!request) return null;
    return {
      clientName: request.client.name,
      redirectHost: redirectHost(request.redirectUri),
      scopes: request.scope.split(' '),
      expiresAt: request.expiresAt.toISOString(),
      consentToken: consentToken(request.id, user.id),
    };
  },
  connectedApps: async (_: unknown, __: unknown, ctx: Context) => {
    const user = await appUser(ctx);
    const grants = await prisma.oAuthGrant.findMany({
      where: { userId: user.id, expiresAt: { gt: new Date() } }, include: { client: true }, orderBy: { createdAt: 'desc' },
    });
    return grants.map(grant => ({
      id: grant.id,
      clientName: grant.client.name,
      redirectHost: grant.redirectHost ?? 'unknown host',
      createdAt: grant.createdAt.toISOString(),
      lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
    }));
  },
  mcpConnectorUrl: async (_: unknown, __: unknown, ctx: Context) => {
    await appUser(ctx);
    return mcpOAuth()?.audience ?? null;
  },
};

export const oauthMutations = {
  // Records the approval and returns the API's one-time completion URL, not a code: the code is
  // issued there, and only to the browser that started the request (oauth-server.ts, complete).
  approveOAuthAuthorization: async (_: unknown, args: { id: string; consentToken: string }, ctx: Context) => {
    const user = await appUser(ctx);
    checkConsentToken(args.id, user.id, args.consentToken);
    const issuer = mcpOAuth()?.issuer;
    if (!issuer) return badInput(EXPIRED);
    const approval = randomBytes(32).toString('base64url');
    const approved = await prisma.oAuthCode.updateMany({ where: pending(args.id), data: { userId: user.id, approvalHash: hashToken(approval) } });
    if (approved.count !== 1) return badInput(EXPIRED);
    return withParams(issuer + '/oauth/complete', { request: args.id, approval });
  },
  denyOAuthAuthorization: async (_: unknown, args: { id: string; consentToken: string }, ctx: Context) => {
    const user = await appUser(ctx);
    checkConsentToken(args.id, user.id, args.consentToken);
    const issuer = mcpOAuth()?.issuer;
    if (!issuer) return badInput(EXPIRED);
    const denial = randomBytes(32).toString('base64url');
    const denied = await prisma.oAuthCode.updateMany({ where: pending(args.id), data: { denialHash: hashToken(denial) } });
    if (denied.count !== 1) return badInput(EXPIRED);
    return withParams(issuer + '/oauth/deny', { request: args.id, denial });
  },
  revokeConnectedApp: async (_: unknown, args: { id: string }, ctx: Context) => {
    const user = await appUser(ctx);
    const revoked = await prisma.oAuthGrant.deleteMany({ where: { id: args.id, userId: user.id } });
    return revoked.count === 1;
  },
};
