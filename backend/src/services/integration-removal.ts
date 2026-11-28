import type { Prisma } from '../../generated/client.js';
import { prisma } from '../prisma.js';
import { decryptSecret } from './secret-box.js';
import { dataRequestKey, isValidShopDomain, SHOPIFY_DATA_REQUEST_METRIC_TYPE } from './shopify-oauth.js';
import { clientDataRemoved } from './client-data-revision.js';

/**
 * Best effort: asks each matching Shopify store to drop ChannelSync's access token before
 * the rows are deleted. A failure is logged (never the token) and does not block the delete;
 * the merchant can still uninstall the app from their Shopify admin.
 */
export async function revokeShopifyTokens(where: Prisma.IntegrationWhereInput) {
  const stores = await prisma.integration.findMany({
    where: { AND: [where, { platform: 'shopify', shopifyCredential: { encryptedAccessToken: { not: null } } }] },
    select: { sourceAccountId: true, shopifyCredential: { select: { encryptedAccessToken: true } } },
  });
  await Promise.all(stores.map(async ({ sourceAccountId: shop, shopifyCredential }) => {
    try {
      // Only ever call a real store host, whatever the stored account ID says.
      if (!isValidShopDomain(shop)) throw new Error('not a myshopify.com domain');
      const response = await fetch(`https://${shop}/admin/api_permissions/current.json`, {
        method: 'DELETE', redirect: 'error',
        headers: { 'X-Shopify-Access-Token': decryptSecret(shopifyCredential!.encryptedAccessToken!) },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
    } catch (error) {
      console.error(`Could not revoke the Shopify token for ${shop}; deleting it locally anyway:`, error instanceof Error ? error.message : error);
    }
  }));
}

/**
 * Deletes integrations with their stored metrics, Shopify credentials (encrypted secret and token),
 * email API keys and email campaign/automation names. Klaviyo and Omnisend offer no API to revoke a private key, so the
 * user deletes it in the provider. Meta integrations only unlink: the organization's
 * MetaConnection is never touched.
 */
export async function deleteIntegrations(db: Prisma.TransactionClient, where: Prisma.IntegrationWhereInput) {
  // Data request alerts belong to the client, so they are removed here with the requests they point to.
  const requests = await db.shopifyDataRequest.findMany({ where: { integration: where }, select: { integrationId: true, requestId: true } });
  for (let i = 0; i < requests.length; i += 500) {
    await db.notification.deleteMany({ where: {
      metricType: SHOPIFY_DATA_REQUEST_METRIC_TYPE,
      subjectKey: { in: requests.slice(i, i + 500).map(request => dataRequestKey(request.integrationId, request.requestId)) },
    } });
  }
  const shops = await db.integration.findMany({ where: { AND: [where, { platform: 'shopify' }] }, select: { id: true } });
  // Business Health of the affected clients is built from these integrations' data.
  const removed = await db.integration.findMany({ where, select: { clientId: true, platform: true } });
  const clientIds = removed.map(row => row.clientId);
  await clientDataRemoved(db, clientIds, removed.filter(row => row.platform === 'shopify').map(row => row.clientId));
  await db.metric.deleteMany({ where: { integration: where } });
  await db.shopifyCredential.deleteMany({ where: { integration: where } });
  await db.emailCredential.deleteMany({ where: { integration: where } });
  await db.emailActivity.deleteMany({ where: { integration: where } });
  const { count } = await db.integration.deleteMany({ where });
  return { count, shopifyIds: shops.map(shop => shop.id), clientIds: [...new Set(clientIds)] };
}
