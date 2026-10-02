import { installUrl, registerShopifyApp } from '../src/services/shopify-oauth.js';
import { prisma } from '../src/prisma.js';

const [clientId, shop, sourceTimezone, appClientId] = process.argv.slice(2);
const appClientSecret = process.env.SHOPIFY_CLIENT_SECRET;
try {
  if (!clientId || !shop || !sourceTimezone || !appClientId || !appClientSecret) {
    throw new Error('Usage: SHOPIFY_CLIENT_SECRET=<secret> npm run shopify:register -- '
      + '<client-id> <store>.myshopify.com <store-iana-timezone> <shopify-app-client-id>');
  }
  const integrationId = await registerShopifyApp({ clientId, shop, sourceTimezone, appClientId, appClientSecret });
  console.log(`Registered ${shop} as integration ${integrationId}.`);
  console.log(`Send the merchant this install link: ${installUrl(shop)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Shopify app registration failed');
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
