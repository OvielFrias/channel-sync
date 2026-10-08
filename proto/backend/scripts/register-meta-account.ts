import { registerMetaAccount } from '../src/services/meta-insights.js';
import { prisma } from '../src/prisma.js';

const [clientId, adAccountId] = process.argv.slice(2);
// The token comes from the environment so it stays out of shell history and GraphQL.
const accessToken = process.env.META_ACCESS_TOKEN;
try {
  if (!clientId || !adAccountId || !accessToken) {
    throw new Error('Usage: META_ACCESS_TOKEN=<system-user-token> npm run meta:register -- <our-client-id> act_<ad-account-id>');
  }
  const { integrationId, accountName } = await registerMetaAccount({ clientId, adAccountId, accessToken });
  console.log(`Connected "${accountName}" (${adAccountId}) as integration ${integrationId}.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Meta account registration failed');
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
