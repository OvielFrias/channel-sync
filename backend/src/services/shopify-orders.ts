import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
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

export function inventoryConnectionVersion(integration: {
  clientId: string; sourceAccountId: string; updatedAt: Date;
  shopifyCredential: { id: string; updatedAt: Date; encryptedAccessToken: string | null } | null;
}) {
  const credential = integration.shopifyCredential;
  // The installation's identity only: an unrelated write (an order sync setting the currency or shop id)
  // keeps it. Disabling, re-enabling and every token change invalidate scans explicitly as well.
  return createHash('sha256').update(JSON.stringify([
    integration.clientId, integration.sourceAccountId, credential?.id, credential?.encryptedAccessToken,
  ])).digest('base64url');
}

export type InventoryScanScope = { connection: string; signal: AbortSignal };

/** Runs one Admin API GraphQL request against a connected store and returns its `data`. */
export async function shopifyGraphql<T>(integrationId: string, query: string, variables: Record<string, unknown> = {},
  storeScope?: { clientId: string; sourceAccountId: string; enabled: true; platform: 'shopify' },
  options: {
    allowMissingUnitCost?: boolean; retryThrottled?: boolean; inventoryScan?: InventoryScanScope;
    // The encrypted token the caller's data belongs to: a reconnect since then refuses the request,
    // checked in the same read that supplies the token.
    expectedToken?: string;
    // Errors about single entries of a nodes(ids:) list leave those entries null instead of failing the query.
    allowNodeErrors?: boolean;
  } = {}): Promise<T> {
  const scan = options.inventoryScan;
  const lookup = { where: { id: integrationId, ...storeScope }, include: { shopifyCredential: true } } as const;
  const readIntegration = async () => {
    if (!scan) return prisma.integration.findUniqueOrThrow(lookup);
    scan.signal.throwIfAborted();
    const integration = await prisma.integration.findUnique(lookup);
    scan.signal.throwIfAborted();
    if (!integration?.enabled || integration.platform !== 'shopify' || !integration.shopifyCredential?.encryptedAccessToken
      || inventoryConnectionVersion(integration) !== scan.connection) {
      throw new Error('Shopify connection changed during the inventory scan. Reload inventory to try again.');
    }
    return integration;
  };
  const integration = await readIntegration();
  const encryptedToken = integration.shopifyCredential?.encryptedAccessToken;
  if (!encryptedToken) throw new Error('Shopify store is not connected yet: finish the app install first');
  if (options.expectedToken !== undefined && encryptedToken !== options.expectedToken) throw new Error('Shopify installation changed');

  if (!isValidShopDomain(integration.sourceAccountId)) throw new Error('Invalid Shopify store domain');
  const url = `https://${integration.sourceAccountId}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`;
  const headers = { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': decryptSecret(encryptedToken) };
  const request = JSON.stringify({ query, variables });
  for (let attempt = 0; ; attempt++) {
    if (scan && attempt > 0) await readIntegration();
    scan?.signal.throwIfAborted();
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', headers, body: request,
      signal: scan ? AbortSignal.any([scan.signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error('Shopify request failed with HTTP ' + response.status);
    const body = await response.json() as {
      data?: T;
      errors?: Array<{ message: string; path?: Array<string | number>; extensions?: { code?: string } }>;
      extensions?: { cost?: { requestedQueryCost: number; throttleStatus: {
        currentlyAvailable: number; restoreRate: number; maximumAvailable: number;
      } } };
    };
    const errors = body.errors?.filter(error => !(options.allowMissingUnitCost
      && error.path?.at(-1) === 'unitCost' && error.extensions?.code === 'ACCESS_DENIED')
      && !(options.allowNodeErrors && error.path?.[0] === 'nodes' && typeof error.path[1] === 'number'));
    if (options.retryThrottled && attempt < 3 && errors?.length
      && errors.every(error => error.extensions?.code === 'THROTTLED')) {
      const cost = body.extensions?.cost;
      if (cost && cost.throttleStatus.restoreRate > 0 && cost.requestedQueryCost <= cost.throttleStatus.maximumAvailable) {
        const seconds = (cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable) / cost.throttleStatus.restoreRate;
        await delay(Math.min(15_000, Math.max(250, Math.ceil(seconds * 1000) + 100)), undefined, { signal: scan?.signal });
      } else {
        await delay(1_000 * (attempt + 1), undefined, { signal: scan?.signal });
      }
      continue;
    }
    if (errors?.length || !body.data) {
      throw new Error('Shopify query failed: ' + (errors?.map(error => error.message).join('; ') ?? 'no data'));
    }
    return body.data;
  }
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
