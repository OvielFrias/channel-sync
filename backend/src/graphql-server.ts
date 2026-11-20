import http from 'node:http';
import type { ApolloServer } from '@apollo/server';
import { HeaderMap } from '@apollo/server';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { frontendOrigin } from './services/public-url.js';
import { contextFromAuthHeader, type Context } from './context.js';
import { mcpAllowlist } from './mcp-allowlist.js';
import { handleOAuthRequest } from './oauth-server.js';
import { queryLimits } from './query-limits.js';
import { clientIp } from './rate-limit.js';

// Apollo's standalone server allows every origin and cannot be configured, so this
// serves GraphQL itself to let FRONTEND_ORIGIN restrict browser access.
// No operation takes more than a few hundred KB (Math Lab input and datasets are the largest), and
// the body is buffered and parsed before anyone is signed in.
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** CORS response headers for a request from `origin`. Empty when that origin may not call the API. */
export function corsHeaders(origin: string | undefined): Record<string, string> {
  const allowed = frontendOrigin();
  // Unset keeps the open behavior that dev and single-box mode rely on.
  if (!allowed) return { 'Access-Control-Allow-Origin': '*' };
  if (origin !== allowed) return { Vary: 'Origin' };
  return { 'Access-Control-Allow-Origin': allowed, Vary: 'Origin' };
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Request body must be JSON'), { status: 400 }); }
}

export async function startGraphQLServer(server: ApolloServer<Context>, port: number, host?: string): Promise<{ url: string; httpServer: http.Server }> {
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    // A target such as `//` or `http://[` is not a URL, and every handler below parses it as one.
    if (!URL.canParse(req.url ?? '/', 'http://localhost')) {
      return void res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad request');
    }
    // MCP sign-in endpoints (/.well-known/oauth-authorization-server and /oauth/*) answer first.
    if (await handleOAuthRequest(req, res)) return;
    const cors = corsHeaders(req.headers.origin);
    for (const [name, value] of Object.entries(cors)) res.setHeader(name, value);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] ?? 'authorization, content-type',
        'Access-Control-Max-Age': '600',
      }).end();
      return;
    }
    try {
      const headers = new HeaderMap();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const response = await server.executeHTTPGraphQLRequest({
        httpGraphQLRequest: {
          method: (req.method ?? 'GET').toUpperCase(), headers,
          search: new URL(req.url ?? '/', 'http://localhost').search,
          body: req.method === 'POST' ? await readBody(req) : undefined,
        },
        context: () => contextFromAuthHeader(req.headers.authorization, clientIp(req)),
      });
      for (const [key, value] of response.headers) res.setHeader(key, value);
      res.statusCode = response.status || 200;
      if (response.body.kind === 'complete') return void res.end(response.body.string);
      for await (const chunk of response.body.asyncIterator) res.write(chunk);
      res.end();
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      if (status === 500) console.error('GraphQL request failed:', error);
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(status === 500 ? 'Internal server error' : (error as Error).message);
    }
  };
  // Node exits on an unhandled rejection, so nothing one request does may escape the listener.
  const httpServer = http.createServer((req, res) => void handle(req, res).catch(error => {
    console.error('Request failed:', error instanceof Error ? error.message : 'unknown error');
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }));
  server.addPlugin(ApolloServerPluginDrainHttpServer({ httpServer }));
  server.addPlugin(queryLimits);
  server.addPlugin(mcpAllowlist);
  await server.start();
  await new Promise<void>(resolve => httpServer.listen({ port, host }, resolve));
  const address = httpServer.address();
  return { url: `http://${host ?? 'localhost'}:${typeof address === 'object' && address ? address.port : port}/`, httpServer };
}
