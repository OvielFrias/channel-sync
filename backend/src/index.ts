import 'dotenv/config';
import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';
import { typeDefs } from './schema.js';
import { resolvers } from './resolvers.js';
import { userIdFromAuthHeader } from './context.js';
import { createShopifyOAuthServer } from './shopify-oauth-server.js';
import { startSyncScheduler } from './sync-scheduler.js';

const server = new ApolloServer({ typeDefs, resolvers });

const { url } = await startStandaloneServer(server, {
  listen: { port: Number(process.env.PORT ?? 4000) },
  context: async ({ req }) => ({
    userId: userIdFromAuthHeader(req.headers.authorization),
  }),
});

console.log(`API ready at ${url}`);

startSyncScheduler();

// Store installs only work when Shopify can reach us, so skip the OAuth server without a public URL.
if (process.env.SHOPIFY_OAUTH_PUBLIC_URL) {
  const oauthPort = Number(process.env.SHOPIFY_OAUTH_PORT ?? 4001);
  createShopifyOAuthServer()
    // A busy port should disable store installs, not take the GraphQL API down with it.
    .on('error', error => console.error('Shopify OAuth server failed to start:', error))
    .listen(oauthPort, () => console.log(`Shopify OAuth ready on port ${oauthPort}`));
}
