import { shopifyGraphql } from './shopify-orders.js';

// One row per variant. Inventory is read live from Shopify and never stored.
export interface ShopifyInventoryItem {
  productId: string;
  productTitle: string;
  variantId: string;
  variantTitle: string;
  sku: string | null;
  tracked: boolean;
  // Total across locations. Null when the store does not track this variant.
  // Negative values are real (oversold) and are passed through unchanged.
  quantity: number | null;
}

interface InventoryResponse {
  products: {
    nodes: Array<{
      id: string; title: string;
      variants: {
        nodes: Array<{
          id: string; title: string; sku: string | null; inventoryQuantity: number | null;
          inventoryItem: { tracked: boolean };
        }>;
        pageInfo: { hasNextPage: boolean };
      };
    }>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
}

const VARIANTS_PER_PRODUCT = 100;

const INVENTORY_QUERY = `#graphql
  query Inventory($first: Int!, $after: String) {
    products(first: $first, after: $after, sortKey: ID) {
      nodes {
        id
        title
        variants(first: ${VARIANTS_PER_PRODUCT}) {
          nodes { id title sku inventoryQuantity inventoryItem { tracked } }
          pageInfo { hasNextPage }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

/** Fetches one page of products (up to 50) flattened to variants, with current stock. */
export async function fetchInventoryPage(
  integrationId: string,
  options: { first: number; after?: string | null },
): Promise<{ items: ShopifyInventoryItem[]; nextCursor: string | null }> {
  const { products } = await shopifyGraphql<InventoryResponse>(integrationId, INVENTORY_QUERY, {
    first: options.first, after: options.after ?? null,
  });
  const items = products.nodes.flatMap(product => {
    // Fail loudly rather than let a low-stock variant silently drop out of an alert check.
    if (product.variants.pageInfo.hasNextPage) {
      throw new Error(`Product ${product.id} has more than ${VARIANTS_PER_PRODUCT} variants; inventory would be incomplete`);
    }
    return product.variants.nodes.map(variant => ({
      productId: product.id,
      productTitle: product.title,
      variantId: variant.id,
      variantTitle: variant.title,
      sku: variant.sku || null,
      tracked: variant.inventoryItem.tracked,
      quantity: variant.inventoryItem.tracked ? variant.inventoryQuantity : null,
    }));
  });
  return { items, nextCursor: products.pageInfo.hasNextPage ? products.pageInfo.endCursor : null };
}

const PRODUCTS_QUERY = `#graphql
  query Products($first: Int!, $after: String) {
    products(first: $first, after: $after, sortKey: TITLE) {
      nodes { id title handle }
      pageInfo { hasNextPage endCursor }
    }
  }`;
// 20 pages of 250: a larger store lists its first 5,000 products by title.
const MAX_PRODUCT_PAGES = 20;

type ShopifyProduct = { id: string; title: string; handle: string };

/** Every product's ID, title and handle, for tagging emails. Read live and never stored. */
export async function fetchProducts(integrationId: string): Promise<ShopifyProduct[]> {
  const found: ShopifyProduct[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PRODUCT_PAGES; page++) {
    const { products }: { products: { nodes: ShopifyProduct[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } =
      await shopifyGraphql(integrationId, PRODUCTS_QUERY, { first: 250, after });
    found.push(...products.nodes);
    if (!products.pageInfo.hasNextPage) break;
    after = products.pageInfo.endCursor;
  }
  return found;
}
