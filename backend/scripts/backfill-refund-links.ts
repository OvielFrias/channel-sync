import { backfillShopifyRefundLinks, shopifyStoresToBackfill } from '../src/services/shopify-refund-links.js';
import { prisma } from '../src/prisma.js';

// Links refund amounts stored before migration 20261120000800 to their orders, for every connected
// Shopify store. Safe to run more than once. --local-only uses stored refund details and never calls Shopify.
const localOnly = process.argv.slice(2).includes('--local-only');
let failed = 0;
try {
  for (const store of await shopifyStoresToBackfill()) {
    try {
      const result = await backfillShopifyRefundLinks(store.id, { lookupShopify: !localOnly });
      console.log(`${store.sourceAccountId}: ${result.linkedFromHistory} linked from stored refunds, `
        + `${result.linkedFromShopify} linked from Shopify, ${result.failedLookups} Shopify could not answer, ${result.unresolved} still unlinked`);
    } catch (error) {
      failed++;
      console.error(`${store.sourceAccountId}: ${error instanceof Error ? error.message : 'backfill failed'}`);
    }
  }
  if (failed) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Refund link backfill failed');
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
