import 'dotenv/config';
import { ApolloServer } from '@apollo/server';
import { typeDefs } from './schema.js';
import { resolvers } from './resolvers.js';
import type { Context } from './context.js';
import { startGraphQLServer } from './graphql-server.js';
import { queryParseOptions } from './query-limits.js';
import { createShopifyOAuthServer } from './shopify-oauth-server.js';
import { startSyncScheduler } from './sync-scheduler.js';
import { apiPublicUrl } from './services/public-url.js';
import { scheduleUninstallChecks } from './services/shopify-oauth.js';

const server = new ApolloServer<Context>({ typeDefs, resolvers, parseOptions: queryParseOptions });

const { url } = await startGraphQLServer(server, Number(process.env.PORT ?? 4000));

console.log(`API ready at ${url}`);

startSyncScheduler();
// Uninstall checks left pending by a restart are settled once the API is up, retried while any remain.
scheduleUninstallChecks();

// Shopify and Meta can only reach the callbacks through a public URL, so skip the OAuth server without one.
if (apiPublicUrl()) {
  const oauthPort = Number(process.env.SHOPIFY_OAUTH_PORT ?? 4001);
  createShopifyOAuthServer()
    // A busy port should disable OAuth connections, not take the GraphQL API down with it.
    .on('error', error => console.error('OAuth server failed to start:', error))
    .listen(oauthPort, () => console.log(`OAuth callbacks ready on port ${oauthPort}`));
}
