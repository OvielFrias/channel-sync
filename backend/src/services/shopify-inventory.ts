import { shopifyGraphql, type InventoryScanScope } from './shopify-orders.js';

// One row per variant. The scheduled Business Health snapshot keeps the latest read.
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
  unitCost?: string | null;
}

// Each read carries the client data revision it was taken under, so a later reader can tell whether
// the store was erased (and maybe reinstalled) since.
export type StoreInventoryReads = Map<string, PromiseSettledResult<ShopifyInventoryItem[]> & { dataRevision?: number }>;

type InventoryVariant = {
  id: string; title: string; sku: string | null; inventoryQuantity: number | null;
  inventoryItem: { tracked: boolean; unitCost?: { amount: string } | null };
};

function inventoryItem(product: { id: string; title: string }, variant: InventoryVariant): ShopifyInventoryItem {
  return {
    productId: product.id,
    productTitle: product.title,
    variantId: variant.id,
    variantTitle: variant.title,
    sku: variant.sku || null,
    tracked: variant.inventoryItem.tracked,
    quantity: variant.inventoryItem.tracked ? variant.inventoryQuantity : null,
  };
}

interface InventoryResponse {
  products: {
    nodes: Array<{
      id: string; title: string;
      variants: {
        nodes: InventoryVariant[];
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
    return product.variants.nodes.map(variant => inventoryItem(product, variant));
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

// A flat connection includes every variant of large products without a nested page per product.
const VARIANT_PAGE_LIMIT = 250;
const VARIANT_PAGE_SIZE = 100;
export const MAX_SCANNED_VARIANTS = VARIANT_PAGE_LIMIT * VARIANT_PAGE_SIZE;
const variantInventoryQuery = (withCost: boolean) => `#graphql
  query ${withCost ? 'BusinessHealthInventory' : 'InventoryVariants'}($after: String) {
    productVariants(first: ${VARIANT_PAGE_SIZE}, after: $after) {
      nodes { id title sku inventoryQuantity product { id title } inventoryItem { tracked ${withCost ? 'unitCost { amount }' : ''} } }
      pageInfo { hasNextPage endCursor }
    }
  }`;

const VARIANT_INVENTORY_QUERY = variantInventoryQuery(false);
const COST_INVENTORY_QUERY = variantInventoryQuery(true);

async function fetchVariantInventoryPage(integrationId: string, after: string | null, withCost: boolean, inventoryScan?: InventoryScanScope) {
  const { productVariants } = await shopifyGraphql<{ productVariants: {
    nodes: Array<InventoryVariant & { product: { id: string; title: string } }>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  } }>(integrationId, withCost ? COST_INVENTORY_QUERY : VARIANT_INVENTORY_QUERY,
    { after }, undefined, { allowMissingUnitCost: withCost, retryThrottled: true, inventoryScan });
  if (productVariants.pageInfo.hasNextPage && !productVariants.pageInfo.endCursor) {
    throw new Error('Shopify returned an inventory page without its continuation cursor');
  }
  return {
    items: productVariants.nodes.map(variant => ({
      ...inventoryItem(variant.product, variant),
      ...(withCost ? { unitCost: variant.inventoryItem.unitCost?.amount ?? null } : {}),
    })),
    nextCursor: productVariants.pageInfo.hasNextPage ? productVariants.pageInfo.endCursor : null,
  };
}

export async function scanStoreVariants(integrationId: string, withCost = false, inventoryScan?: InventoryScanScope) {
  const items: ShopifyInventoryItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < VARIANT_PAGE_LIMIT; page++) {
    const result = await fetchVariantInventoryPage(integrationId, cursor, withCost, inventoryScan);
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) return { items, truncated: false };
  }
  return { items, truncated: true };
}

/** Read the full catalogue or fail, so alert checks never act on partial inventory. */
export async function fetchStoreInventory(integrationId: string, withCost = false): Promise<ShopifyInventoryItem[]> {
  const items: ShopifyInventoryItem[] = [];
  if (withCost) {
    const result = await scanStoreVariants(integrationId, true);
    if (!result.truncated) return result.items;
    throw new Error(`Inventory for integration ${integrationId} did not finish in ${VARIANT_PAGE_LIMIT} pages`);
  }
  const maxPages = 40;
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const result = await fetchInventoryPage(integrationId, { first: 50, after: cursor });
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) return items;
  }
  throw new Error(`Inventory for integration ${integrationId} did not finish in ${maxPages} pages`);
}
