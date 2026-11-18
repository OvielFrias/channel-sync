import { prisma } from '../prisma.js';
import { decryptSecret } from './secret-box.js';
import { isValidShopDomain } from './shopify-oauth.js';

// Pin the Admin API version so Shopify schema changes arrive only when we bump it.
const SHOPIFY_API_VERSION = '2026-10';

export interface ShopifyOrder {
  id: string;
  name: string;
  createdAt: string;
  financialStatus: string | null;
  totalPrice: string; // Decimal text, as Shopify returns it: never round money through Float.
  totalDiscounts: string;
  currency: string;
}

interface OrdersResponse {
  data?: { orders: {
    nodes: Array<{
      id: string; name: string; createdAt: string; displayFinancialStatus: string | null;
      totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
      totalDiscountsSet: { shopMoney: { amount: string } };
    }>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  } };
}

const RECENT_ORDERS_QUERY = `#graphql
  query RecentOrders($first: Int!, $after: String, $search: String) {
    orders(first: $first, after: $after, query: $search, sortKey: CREATED_AT, reverse: true) {
      nodes {
        id
        name
        createdAt
        displayFinancialStatus
        totalPriceSet { shopMoney { amount currencyCode } }
        totalDiscountsSet { shopMoney { amount } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

/** Runs one Admin API GraphQL request against a connected store and returns its `data`. */
export async function shopifyGraphql<T>(integrationId: string, query: string, variables: Record<string, unknown> = {},
  storeScope?: { clientId: string; sourceAccountId: string; enabled: true; platform: 'shopify' }): Promise<T> {
  const integration = await prisma.integration.findUniqueOrThrow({
    where: { id: integrationId, ...storeScope }, include: { shopifyCredential: true },
  });
  const encryptedToken = integration.shopifyCredential?.encryptedAccessToken;
  if (!encryptedToken) throw new Error('Shopify store is not connected yet: finish the app install first');

  if (!isValidShopDomain(integration.sourceAccountId)) throw new Error('Invalid Shopify store domain');
  const response = await fetch(`https://${integration.sourceAccountId}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': decryptSecret(encryptedToken) },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error('Shopify request failed with HTTP ' + response.status);
  const body = await response.json() as { data?: T; errors?: Array<{ message: string }> };
  if (body.errors?.length || !body.data) {
    throw new Error('Shopify query failed: ' + (body.errors?.map(error => error.message).join('; ') ?? 'no data'));
  }
  return body.data;
}

/** Fetches one page of a store's orders, newest first. `createdSince` is an ISO timestamp. */
export async function fetchOrdersPage(
  integrationId: string,
  options: { first: number; after?: string | null; createdSince?: string },
): Promise<{ orders: ShopifyOrder[]; nextCursor: string | null }> {
  const data = await shopifyGraphql<NonNullable<OrdersResponse['data']>>(integrationId, RECENT_ORDERS_QUERY, {
    first: options.first,
    after: options.after ?? null,
    search: options.createdSince ? `created_at:>='${options.createdSince}'` : null,
  });
  const { nodes, pageInfo } = data.orders;
  return {
    orders: nodes.map(order => ({
      id: order.id,
      name: order.name,
      createdAt: order.createdAt,
      financialStatus: order.displayFinancialStatus,
      totalPrice: order.totalPriceSet.shopMoney.amount,
      totalDiscounts: order.totalDiscountsSet.shopMoney.amount,
      currency: order.totalPriceSet.shopMoney.currencyCode,
    })),
    nextCursor: pageInfo.hasNextPage ? pageInfo.endCursor : null,
  };
}
