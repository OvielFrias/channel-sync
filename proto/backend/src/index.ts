import 'dotenv/config';
import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';
import { typeDefs } from './schema.js';
import { resolvers } from './resolvers.js';
import { userIdFromAuthHeader } from './context.js';
import { createShopifyOAuthServer } from './shopify-oauth-server.js';
import cron from 'node-cron';

const server = new ApolloServer({ typeDefs, resolvers });

const { url } = await startStandaloneServer(server, {
  listen: { port: Number(process.env.PORT ?? 4000) },
  context: async ({ req }) => ({
    userId: userIdFromAuthHeader(req.headers.authorization),
  }),
});

console.log(`API ready at ${url}`);

// Run initial sync on server startup
;(async () => {
  try {
    const result = await fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'mutation SyncAll($platform: String!, $days: Int!) { sync_all(platform: $platform, days: $days) }',
        variables: { platform: 'all', days: 30 }
      })
    });
    const data = await result.json();
    console.log('Initial sync completed:', data);
  } catch (error) {
    console.error('Initial sync failed:', error);
  }
})();

// Schedule daily sync at 2:00 AM in UTC timezone
cron.schedule('0 2 * * *', async () => {
  try {
    const result = await fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'mutation SyncAll($platform: String!, $days: Int!) { sync_all(platform: $platform, days: $days) }',
        variables: { platform: 'all', days: 30 }
      })
    });
    const data = await result.json();
    console.log('Daily sync completed:', data);
  } catch (error) {
    console.error('Daily sync failed:', error);
  }
}, {
  name: 'daily-sync',
  timezone: 'UTC',
  noOverlap: true,
});

// Store installs only work when Shopify can reach us, so skip the OAuth server without a public URL.
if (process.env.SHOPIFY_OAUTH_PUBLIC_URL) {
  const oauthPort = Number(process.env.SHOPIFY_OAUTH_PORT ?? 4001);
  createShopifyOAuthServer()
    // A busy port should disable store installs, not take the GraphQL API down with it.
    .on('error', error => console.error('Shopify OAuth server failed to start:', error))
    .listen(oauthPort, () => console.log(`Shopify OAuth ready on port ${oauthPort}`));
}