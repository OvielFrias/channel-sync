import { shopifyGraphql } from './shopify-orders.js';

type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Line = {
  currentQuantity: number;
  isGiftCard: boolean;
  variant: { id: string } | null;
  priceAfterAllDiscountsBeforeTaxesSet: { shopMoney: { amount: string; currencyCode: string } };
};

const LINES = `
  nodes {
    currentQuantity isGiftCard variant { id }
    priceAfterAllDiscountsBeforeTaxesSet { shopMoney { amount currencyCode } }
  }
  pageInfo { hasNextPage endCursor }`;

const ORDERS_QUERY = `#graphql
  query BusinessHealthOrders($after: String, $search: String!) {
    shop { currencyCode }
    orders(first: 20, after: $after, query: $search, sortKey: CREATED_AT) {
      nodes {
        id createdAt cancelledAt test
        lineItems(first: 10) { ${LINES} }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

const LINES_QUERY = `#graphql
  query BusinessHealthOrderLines($id: ID!, $after: String!) {
    order(id: $id) { lineItems(first: 100, after: $after) { ${LINES} } }
  }`;

type Order = { id: string; createdAt: string; cancelledAt: string | null; test: boolean; lineItems: Page<Line> };

function nextPage<T>(page: Page<T>): string | null {
  if (!page.pageInfo.hasNextPage) return null;
  if (!page.pageInfo.endCursor) throw new Error('Shopify returned a page without its continuation cursor');
  return page.pageInfo.endCursor;
}

/** Read only the merchandise fields needed for this request. No order data is persisted. */
export async function fetchBusinessOrders(integrationId: string, since: string, until: string) {
  const result: Array<{ createdAt: string; lines: Line[] }> = [];
  const currencies = new Set<string>();
  const startMs = Date.parse(since);
  const endMs = Date.parse(until);
  const search = `created_at:>='${since}' created_at:<'${until}'`;
  let after: string | null = null;
  // Stop before Shopify's 25,000-node connection limit, and never publish partial results.
  for (let page = 0; page < 1000; page++) {
    const response: { shop: { currencyCode: string }; orders: Page<Order> } =
      await shopifyGraphql(integrationId, ORDERS_QUERY, { after, search }, undefined, { retryThrottled: true });
    currencies.add(response.shop.currencyCode);
    for (const order of response.orders.nodes) {
      const createdMs = Date.parse(order.createdAt);
      if (order.test || order.cancelledAt || createdMs < startMs || createdMs >= endMs) continue;
      const lines = [...order.lineItems.nodes];
      let lineAfter = nextPage(order.lineItems);
      for (let linePage = 0; lineAfter && linePage < 249; linePage++) {
        const { order: next }: { order: { lineItems: Page<Line> } | null } =
          await shopifyGraphql(integrationId, LINES_QUERY, { id: order.id, after: lineAfter }, undefined, { retryThrottled: true });
        if (!next) throw new Error('Shopify order disappeared while reading line items');
        lines.push(...next.lineItems.nodes);
        lineAfter = nextPage(next.lineItems);
      }
      if (lineAfter) throw new Error('Shopify Business Health line item scan exceeded its page limit');
      const merchandise = lines.filter(line => !line.isGiftCard);
      for (const line of merchandise) currencies.add(line.priceAfterAllDiscountsBeforeTaxesSet.shopMoney.currencyCode);
      if (merchandise.length) result.push({ createdAt: order.createdAt, lines: merchandise });
    }
    after = nextPage(response.orders);
    if (!after) return { orders: result, currencies };
  }
  throw new Error('Shopify Business Health order scan exceeded its page limit');
}
