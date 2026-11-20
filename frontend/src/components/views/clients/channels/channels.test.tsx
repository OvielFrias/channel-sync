import { formatConversions } from '@/lib/utils';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET_META_INSIGHTS,
  GET_SHOPIFY_INVENTORY,
  GET_SHOPIFY_ORDERS,
} from '@/lib/graphql';
import type {
  ClientOverviewDay,
  Integration,
  MetaAdsInsight,
  ShopifyInventoryItem,
  ShopifyOrder,
} from '@/types';
import {
  AdsTab,
  InventoryTab,
  OrdersTab,
  formatConnectionLabel,
} from './index';
import { filterInventory, sortInventory, type InventoryFilters, type InventorySortKey } from './inventory-table';

const mockUseAuth = vi.fn();
const mockUseQuery = vi.fn();
const mockUseMutation = vi.fn();
const mockNavigate = vi.fn();

interface QueryOptions {
  skip?: boolean;
  variables?: {
    integrationId?: string; first?: number; after?: string | null; search?: string; variantId?: string;
    stock?: Uppercase<InventoryFilters['stock']>; tracking?: Uppercase<InventoryFilters['tracking']>;
    sort?: { key: InventorySortKey | 'default'; dir: 'asc' | 'desc' };
  };
}

const ordersCalls: QueryOptions[] = [];
const inventoryCalls: QueryOptions[] = [];
const insightsCalls: QueryOptions[] = [];

let mockOrdersByIntegration: Record<string, ShopifyOrder[]> = {};
let mockInventoryByIntegration: Record<string, ShopifyInventoryItem[]> = {};
let mockInsightsByIntegration: Record<string, MetaAdsInsight[]> = {};

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@/lib/router', () => ({
  navigate: (to: string) => mockNavigate(to),
}));

vi.mock('@/components/TrendOverlayChart', () => ({
  TrendOverlayChart: () => <div data-testid="trend-chart" />,
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: QueryOptions) => mockUseQuery(query, options),
    useMutation: () => [mockUseMutation, { loading: false }],
  };
});

function makeIntegration(overrides: Partial<Integration>): Integration {
  return {
    id: 'int-default',
    clientId: 'client-1',
    platform: 'shopify',
    sourceAccountId: 'test-store.myshopify.com',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
    ...overrides,
  };
}

function makeDay(overrides: Partial<ClientOverviewDay>): ClientOverviewDay {
  return {
    date: '2026-02-01',
    spend: 100,
    metaRevenue: 200,
    metaConversions: 3,
    impressions: 1000,
    clicks: 50,
    revenue: 400,
    orders: 8,
    sessions: 200,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  ordersCalls.length = 0;
  inventoryCalls.length = 0;
  insightsCalls.length = 0;
  mockOrdersByIntegration = {};
  mockInventoryByIntegration = {};
  mockInsightsByIntegration = {};

  mockUseAuth.mockReturnValue({ isAdmin: true, user: { role: 'ADMIN' } });

  mockUseQuery.mockImplementation((query: unknown, options?: QueryOptions) => {
    if (query === GET_SHOPIFY_ORDERS) {
      ordersCalls.push(options ?? {});
      if (options?.skip) {
        return { data: undefined, loading: false, error: undefined };
      }
      const intId = options?.variables?.integrationId ?? '';
      const orders = mockOrdersByIntegration[intId] ?? [];
      return { data: { shopifyOrders: orders }, loading: false, error: undefined };
    }

    if (query === GET_SHOPIFY_INVENTORY) {
      inventoryCalls.push(options ?? {});
      const variables = options?.variables ?? {};
      const allItems = mockInventoryByIntegration[variables.integrationId ?? ''] ?? [];
      const filters = {
        search: variables.search ?? '',
        stock: (variables.stock?.toLowerCase() ?? 'all') as InventoryFilters['stock'],
        tracking: (variables.tracking?.toLowerCase() ?? 'all') as InventoryFilters['tracking'],
      };
      const matches = variables.variantId
        ? allItems.filter(item => item.variantId === variables.variantId)
        : filterInventory(allItems, filters);
      const sort = variables.sort && variables.sort.key !== 'default'
        ? { key: variables.sort.key as InventorySortKey, dir: variables.sort.dir } : null;
      const sorted = sortInventory(matches, sort);
      const first = variables.first ?? 25;
      return {
        data: options?.skip ? undefined : { shopifyInventory: {
          items: sorted.slice(0, first), nextCursor: first < sorted.length ? `offset:${first}` : null,
          totalCount: allItems.length, filteredCount: sorted.length, needsReorderCount: null,
        } },
        loading: false,
        error: undefined,
      };
    }

    if (query === GET_META_INSIGHTS) {
      insightsCalls.push(options ?? {});
      if (options?.skip) {
        return { data: undefined, loading: false, error: undefined };
      }
      const intId = options?.variables?.integrationId ?? '';
      const rows = mockInsightsByIntegration[intId] ?? [];
      return { data: { metaAdsInsights: rows }, loading: false, error: undefined };
    }

    return { data: undefined, loading: false, error: undefined };
  });
});

describe('formatConnectionLabel', () => {
  it('strips .myshopify.com for Shopify stores', () => {
    const intg = makeIntegration({
      platform: 'shopify',
      sourceAccountId: 'move-fwd-brand-a.myshopify.com',
    });
    expect(formatConnectionLabel(intg)).toBe('move-fwd-brand-a');
  });

  it('preserves Shopify store name without .myshopify.com', () => {
    const intg = makeIntegration({
      platform: 'shopify',
      sourceAccountId: 'urban-apparel',
    });
    expect(formatConnectionLabel(intg)).toBe('urban-apparel');
  });

  it('shortens a Shopify shop GID and long numeric store ids', () => {
    expect(
      formatConnectionLabel(
        makeIntegration({ platform: 'shopify', sourceAccountId: 'gid://shopify/Shop/12345678' }),
      ),
    ).toBe('Shopify · …5678');
    expect(
      formatConnectionLabel(
        makeIntegration({ platform: 'shopify', sourceAccountId: '1234567890' }),
      ),
    ).toBe('Shopify · …7890');
  });

  it('formats Meta ad accounts with act_… and last 4 digits', () => {
    const withPrefix = makeIntegration({
      platform: 'meta_ads',
      sourceAccountId: 'act_1092837465',
    });
    expect(formatConnectionLabel(withPrefix)).toBe('act_…7465');

    const withoutPrefix = makeIntegration({
      platform: 'meta_ads',
      sourceAccountId: '9928172635',
    });
    expect(formatConnectionLabel(withoutPrefix)).toBe('act_…2635');
  });

  it('falls back to raw id if Meta account id is short', () => {
    expect(
      formatConnectionLabel(
        makeIntegration({ platform: 'meta_ads', sourceAccountId: 'act_123' }),
      ),
    ).toBe('act_123');

    expect(
      formatConnectionLabel(
        makeIntegration({ platform: 'meta_ads', sourceAccountId: 'act_7465' }),
      ),
    ).toBe('act_7465');

    expect(
      formatConnectionLabel(
        makeIntegration({ platform: 'meta_ads', sourceAccountId: '123' }),
      ),
    ).toBe('123');
  });

  it('prefers a stored account name over any id', () => {
    expect(
      formatConnectionLabel(
        makeIntegration({
          platform: 'klaviyo',
          sourceAccountId: 'NwB7kQ',
          accountName: 'Brand A Email',
        }),
      ),
    ).toBe('Brand A Email');
  });

  it('labels an email account without a stored name with the platform and short id', () => {
    expect(
      formatConnectionLabel(
        makeIntegration({ platform: 'omnisend', sourceAccountId: '64f1c2a9e83b7d0012a4c5e1' }),
      ),
    ).toBe('Omnisend · …c5e1');
  });

  it('falls back to the platform account when the id is empty', () => {
    expect(
      formatConnectionLabel(makeIntegration({ platform: 'klaviyo', sourceAccountId: '' })),
    ).toBe('Klaviyo account');
  });
});

describe('formatConversions', () => {
  it('rounds fractional Meta conversions: one decimal below 100, whole numbers above', () => {
    expect(formatConversions(177.737)).toBe('178');
    expect(formatConversions(99.94)).toBe('99.9');
    expect(formatConversions(12.34)).toBe('12.3');
    expect(formatConversions(8)).toBe('8');
  });
});

describe('OrdersTab', () => {
  it('shows empty prompt with manage connections button when no Shopify stores connected', async () => {
    render(<OrdersTab integrations={[]} />);

    expect(screen.getByText('No Shopify store connected for this client')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Manage connections' });
    expect(btn).toBeInTheDocument();

    await userEvent.click(btn);
    expect(mockNavigate).toHaveBeenCalledWith('/settings/connections');
  });

  it('renders recent orders for a single connected store without a store column', () => {
    const intg = makeIntegration({
      id: 'int-1',
      sourceAccountId: 'brand-a.myshopify.com',
    });
    mockOrdersByIntegration['int-1'] = [
      {
        id: 'ord-101',
        name: '#1001',
        createdAt: '2026-01-10T12:00:00Z',
        financialStatus: 'PAID',
        totalPrice: '42.50',
        totalDiscounts: '0.00',
        currency: 'USD',
      },
    ];

    render(<OrdersTab integrations={[intg]} />);

    expect(screen.getByText('#1001')).toBeInTheDocument();
    expect(screen.getByText('$42.50')).toBeInTheDocument();
    expect(screen.getByText('paid')).toBeInTheDocument();
    expect(screen.getByText(/1 recent order · \$42\.50/i)).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Store' })).not.toBeInTheDocument();
  });

  it('merges two stores with a store column when "All" is active', async () => {
    const store1 = makeIntegration({
      id: 'int-1',
      sourceAccountId: 'brand-a.myshopify.com',
    });
    const store2 = makeIntegration({
      id: 'int-2',
      sourceAccountId: 'brand-b.myshopify.com',
    });

    mockOrdersByIntegration['int-1'] = [
      {
        id: 'ord-1',
        name: '#1001',
        createdAt: '2026-01-01T10:00:00Z',
        financialStatus: 'PAID',
        totalPrice: '40.00',
        totalDiscounts: '0.00',
        currency: 'USD',
      },
    ];
    mockOrdersByIntegration['int-2'] = [
      {
        id: 'ord-2',
        name: '#2001',
        createdAt: '2026-01-02T10:00:00Z',
        financialStatus: 'PAID',
        totalPrice: '60.00',
        totalDiscounts: '0.00',
        currency: 'USD',
      },
    ];

    render(<OrdersTab integrations={[store1, store2]} />);

    // When "All" is selected (default for multi-account)
    expect(screen.getByRole('columnheader', { name: 'Store' })).toBeInTheDocument();
    expect(screen.getByText('#1001')).toBeInTheDocument();
    expect(screen.getByText('#2001')).toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(within(table).getByText('brand-a')).toBeInTheDocument();
    expect(within(table).getByText('brand-b')).toBeInTheDocument();
    expect(screen.getByText(/2 recent orders · \$100\.00/i)).toBeInTheDocument();

    // Verify newer order (#2001, Jan 2) appears before older (#1001, Jan 1)
    const rows = screen.getAllByRole('row');
    const row2001Index = rows.findIndex((r) => r.textContent?.includes('#2001'));
    const row1001Index = rows.findIndex((r) => r.textContent?.includes('#1001'));
    expect(row2001Index).toBeLessThan(row1001Index);
  });

  it('shows status card for awaiting_install Shopify store and does NOT query orders', async () => {
    const awaitingStore = makeIntegration({
      id: 'int-awaiting',
      sourceAccountId: 'pending.myshopify.com',
      connectionStatus: 'awaiting_install',
    });

    render(<OrdersTab integrations={[awaitingStore]} />);

    expect(screen.getByText('Awaiting merchant install')).toBeInTheDocument();
    expect(screen.getByText(/merchant still has to finish the Shopify install/i)).toBeInTheDocument();
    expect(screen.queryByText(/recent orders/i)).not.toBeInTheDocument();
    expect(ordersCalls).toHaveLength(0);

    const btn = screen.getByRole('button', { name: 'Manage in Settings' });
    await userEvent.click(btn);
    expect(mockNavigate).toHaveBeenCalledWith('/settings/connections');
  });

  it('shows stored daily orders, revenue and AOV when no store connection works', () => {
    const unregistered = makeIntegration({
      id: 'int-unregistered',
      sourceAccountId: 'move-fwd-brand-a.myshopify.com',
      connectionStatus: 'not_registered',
    });
    const days = [
      makeDay({ date: '2026-02-01', revenue: 400, orders: 8 }),
      makeDay({ date: '2026-02-02', revenue: 600, orders: 10 }),
    ];

    render(
      <OrdersTab
        integrations={[unregistered]}
        days={days}
        currency="USD"
        rangeLabel="Last 30 days"
      />,
    );

    expect(
      screen.getByText(/Order-level detail needs a working store connection\. Daily totals below are from the last sync\./),
    ).toBeInTheDocument();
    expect(screen.getByText('Not registered')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Daily totals' })).toBeInTheDocument();
    expect(screen.getByText('Last 30 days · from the last sync')).toBeInTheDocument();

    // No disabled sync control left floating above the notice.
    expect(screen.queryByRole('button', { name: 'Sync orders' })).not.toBeInTheDocument();

    // Daily table: newest day first, with AOV derived from revenue / orders.
    expect(screen.getByRole('columnheader', { name: 'Orders' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'AOV' })).toBeInTheDocument();
    expect(screen.getByText('$600.00')).toBeInTheDocument();
    expect(screen.getByText('$60.00')).toBeInTheDocument();

    const rows = screen.getAllByRole('row');
    const feb2 = rows.findIndex((row) => row.textContent?.includes('Feb 2'));
    const feb1 = rows.findIndex((row) => row.textContent?.includes('Feb 1'));
    expect(feb2).toBeLessThan(feb1);
    expect(ordersCalls).toHaveLength(0);
  });
});

describe('InventoryTab', () => {
  it('orders low stock first, filters by stock status and tracking, and searches by product/SKU', async () => {
    const store = makeIntegration({
      id: 'int-shop',
      sourceAccountId: 'shop.myshopify.com',
    });

    mockInventoryByIntegration['int-shop'] = [
      {
        productId: 'p1',
        productTitle: 'Normal Stock Hoodie',
        variantId: 'v1',
        variantTitle: 'Large',
        sku: 'SKU-HOODIE-20',
        tracked: true,
        quantity: 20,
      },
      {
        productId: 'p2',
        productTitle: 'Low Stock Cap',
        variantId: 'v2',
        variantTitle: 'OneSize',
        sku: 'SKU-CAP-2',
        tracked: true,
        quantity: 2,
      },
      {
        productId: 'p3',
        productTitle: 'Out of Stock Socks',
        variantId: 'v3',
        variantTitle: 'White',
        sku: 'SKU-SOCK-0',
        tracked: true,
        quantity: 0,
      },
      {
        productId: 'p4',
        productTitle: 'Untracked Sticker',
        variantId: 'v4',
        variantTitle: 'Standard',
        sku: 'SKU-STICKER',
        tracked: false,
        quantity: null,
      },
    ];

    render(<InventoryTab integrations={[store]} />);

    // Check table headers
    expect(screen.getByRole('columnheader', { name: 'Product' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Tracked' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'In stock' })).toBeInTheDocument();

    // Verify low stock items come first (quantity 0 and quantity 2 appear before quantity 20)
    const rows = screen.getAllByRole('row');
    const outOfStockIndex = rows.findIndex((r) => r.textContent?.includes('Out of Stock Socks'));
    const lowStockIndex = rows.findIndex((r) => r.textContent?.includes('Low Stock Cap'));
    const normalStockIndex = rows.findIndex((r) => r.textContent?.includes('Normal Stock Hoodie'));

    expect(outOfStockIndex).toBeLessThan(normalStockIndex);
    expect(lowStockIndex).toBeLessThan(normalStockIndex);

    expect(screen.getByText('4 variants')).toBeInTheDocument();
    const stockFilter = screen.getByRole('combobox', { name: 'Filter by stock status' });
    const trackingFilter = screen.getByRole('combobox', { name: 'Filter by tracking' });

    await userEvent.selectOptions(stockFilter, 'low');
    expect(screen.getByText('Low Stock Cap')).toBeInTheDocument();
    expect(screen.queryByText('Out of Stock Socks')).not.toBeInTheDocument();
    expect(screen.queryByText('Normal Stock Hoodie')).not.toBeInTheDocument();
    expect(screen.getByText('1 of 4 variants')).toBeInTheDocument();

    await userEvent.selectOptions(stockFilter, 'out');
    expect(screen.getByText('Out of Stock Socks')).toBeInTheDocument();
    expect(screen.queryByText('Low Stock Cap')).not.toBeInTheDocument();

    await userEvent.selectOptions(stockFilter, 'in');
    expect(screen.getByText('Normal Stock Hoodie')).toBeInTheDocument();
    expect(screen.queryByText('Untracked Sticker')).not.toBeInTheDocument();

    await userEvent.selectOptions(stockFilter, 'all');
    await userEvent.selectOptions(trackingFilter, 'untracked');
    expect(screen.getByText('Untracked Sticker')).toBeInTheDocument();
    expect(screen.getByText('1 of 4 variants')).toBeInTheDocument();

    await userEvent.selectOptions(trackingFilter, 'tracked');
    expect(screen.queryByText('Untracked Sticker')).not.toBeInTheDocument();
    expect(screen.getByText('3 of 4 variants')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(trackingFilter).toHaveValue('all');
    expect(screen.getByText('4 variants')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();

    // Search by SKU
    const searchInput = screen.getByRole('searchbox', { name: 'Search product or SKU' });
    await userEvent.type(searchInput, 'SKU-HOODIE');

    expect(inventoryCalls.some(call => call.variables?.search === 'SKU-HOODIE')).toBe(false);
    await waitFor(() => expect(inventoryCalls.at(-1)?.variables).toMatchObject({ search: 'SKU-HOODIE', stock: 'ALL', tracking: 'ALL' }));
    expect(screen.getByText('Normal Stock Hoodie')).toBeInTheDocument();
    expect(screen.queryByText('Low Stock Cap')).not.toBeInTheDocument();
  });

  const stockItem = (productTitle: string, quantity: number | null, sku: string | null): ShopifyInventoryItem => ({
    productId: `p-${productTitle}`, productTitle, variantId: `gid://shopify/ProductVariant/${productTitle}`,
    variantTitle: 'Default Title', sku, tracked: quantity !== null, quantity,
  });
  const productNames = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);

  it('sorts by clicking column headers and toggles the direction', async () => {
    const store = makeIntegration({ id: 'int-shop' });
    mockInventoryByIntegration['int-shop'] = [
      stockItem('Hoodie', 20, 'B-2'), stockItem('Cap', 2, 'C-1'), stockItem('Belt', 40, null), stockItem('Sticker', null, 'A-9'),
    ];
    render(<InventoryTab integrations={[store]} />);

    expect(productNames()).toEqual(['Cap', 'Belt', 'Hoodie', 'Sticker']);
    const product = screen.getByRole('columnheader', { name: 'Product' });
    expect(product).toHaveAttribute('aria-sort', 'none');

    await userEvent.click(within(product).getByRole('button'));
    expect(product).toHaveAttribute('aria-sort', 'ascending');
    expect(productNames()).toEqual(['Belt', 'Cap', 'Hoodie', 'Sticker']);

    await userEvent.click(within(product).getByRole('button'));
    expect(product).toHaveAttribute('aria-sort', 'descending');
    expect(productNames()[0]).toBe('Sticker');

    const sku = screen.getByRole('columnheader', { name: 'SKU' });
    await userEvent.click(within(sku).getByRole('button'));
    expect(product).toHaveAttribute('aria-sort', 'none');
    expect(sku).toHaveAttribute('aria-sort', 'ascending');
    expect(productNames()).toEqual(['Sticker', 'Hoodie', 'Cap', 'Belt']);

    const inStock = screen.getByRole('columnheader', { name: 'In stock' });
    await userEvent.click(within(inStock).getByRole('button'));
    await userEvent.click(within(inStock).getByRole('button'));
    expect(inStock).toHaveAttribute('aria-sort', 'descending');
    expect(productNames()).toEqual(['Belt', 'Hoodie', 'Cap', 'Sticker']);

    await userEvent.click(within(screen.getByRole('columnheader', { name: 'Tracked' })).getByRole('button'));
    expect(productNames().at(-1)).toBe('Sticker');
  });

  it('links each row to its cost and lead time settings by variant GID', async () => {
    const openProductSettings = vi.fn();
    mockInventoryByIntegration['int-shop'] = [stockItem('Cap', 2, 'C-1')];
    render(<InventoryTab integrations={[makeIntegration({ id: 'int-shop' })]} openProductSettings={openProductSettings} />);

    await userEvent.click(screen.getByRole('button', { name: 'Cost & lead time for Cap' }));
    expect(openProductSettings).toHaveBeenCalledWith('gid://shopify/ProductVariant/Cap');
  });

  it('shows only the variant opened from Product settings until the user shows all or changes a filter', async () => {
    const clearFocus = vi.fn();
    mockInventoryByIntegration['int-shop'] = [stockItem('Cap', 2, 'C-1'), stockItem('Belt', 40, 'B-1')];
    render(<InventoryTab integrations={[makeIntegration({ id: 'int-shop' })]}
      focusVariant="gid://shopify/ProductVariant/Belt" clearFocus={clearFocus} />);

    expect(screen.getByText('Showing 1 variant from Product settings.')).toBeInTheDocument();
    expect(screen.queryByText('Cap')).not.toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Belt/ })).toHaveAttribute('aria-current', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(clearFocus).toHaveBeenCalledTimes(1);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Filter by tracking' }), 'tracked');
    expect(clearFocus).toHaveBeenCalledTimes(2);
  });

  it('finds a focused variant beyond the first page by its variant ID', () => {
    mockInventoryByIntegration['int-shop'] = [
      ...Array.from({ length: 25 }, (_, i) => stockItem(`Cap ${i}`, 2, 'C-1')), stockItem('Belt', 40, 'B-1'),
    ];
    const variantId = 'gid://shopify/ProductVariant/Belt';
    render(<InventoryTab integrations={[makeIntegration({ id: 'int-shop' })]} focusVariant={variantId} />);

    expect(inventoryCalls.at(-1)?.variables).toMatchObject({ variantId, first: 25 });
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1 variant from Product settings.');
    expect(screen.getByRole('row', { name: /Belt/ })).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('says when the opened variant is not in this store', () => {
    mockInventoryByIntegration['int-a'] = [stockItem('Cap', 2, 'C-1')];
    render(<InventoryTab integrations={[makeIntegration({ id: 'int-a' }), makeIntegration({ id: 'int-b', sourceAccountId: 'b.myshopify.com' })]}
      focusVariant="gid://shopify/ProductVariant/Elsewhere" />);
    expect(screen.getByRole('status')).toHaveTextContent('That variant was not found in this store. It may belong to another store.');
  });

  it('explains that stock is live-only when the store is not registered', () => {
    const unregistered = makeIntegration({
      id: 'int-unregistered-stock',
      sourceAccountId: 'move-fwd-brand-a.myshopify.com',
      connectionStatus: 'not_registered',
    });

    render(<InventoryTab integrations={[unregistered]} />);

    expect(screen.getByText('Not registered')).toBeInTheDocument();
    expect(
      screen.getByText(/Stock levels are read live from Shopify and are never stored/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Register it in Settings → Connections/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage in Settings' })).toBeInTheDocument();
    expect(inventoryCalls.every((call) => call.skip)).toBe(true);
  });
});

describe('AdsTab', () => {
  it('filters rows by from/to and computes CTR and CPA', () => {
    const intg = makeIntegration({
      id: 'int-meta',
      platform: 'meta_ads',
      sourceAccountId: 'act_1092837465',
    });

    mockInsightsByIntegration['int-meta'] = [
      {
        date: '2026-01-01',
        spend: 50,
        impressions: 500,
        clicks: 25,
        conversions: 2,
        conversionValue: 100,
        roas: 2,
        cpa: 25,
        isMock: false,
      },
      {
        date: '2026-02-01',
        spend: 200,
        impressions: 2000,
        clicks: 100,
        conversions: 10,
        conversionValue: 400,
        roas: 2,
        cpa: 20,
        isMock: false,
      },
    ];

    // Filter to Feb only
    render(<AdsTab integrations={[intg]} from="2026-01-15" to="2026-02-15" />);

    // Jan 1 row should not be in the table
    expect(screen.queryByText('Jan 1')).not.toBeInTheDocument();
    expect(screen.getByText('Feb 1')).toBeInTheDocument();

    // Verify computed CTR: 100 / 2000 = 5.00%
    expect(screen.getByText('5.00%')).toBeInTheDocument();

    // Verify computed CPA: 200 / 10 = $20.00
    // Spend is $200.00, CPA is $20.00
    expect(screen.getAllByText('$20.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('$200.00').length).toBeGreaterThanOrEqual(1);
  });

  it('not_registered Meta shows stored data with disabled sync', () => {
    const intg = makeIntegration({
      id: 'int-meta-unregistered',
      platform: 'meta_ads',
      sourceAccountId: 'act_456',
      connectionStatus: 'not_registered',
    });

    mockInsightsByIntegration['int-meta-unregistered'] = [
      {
        date: '2026-02-03',
        spend: 42,
        impressions: 1000,
        clicks: 50,
        conversions: 2,
        conversionValue: 84,
        roas: 2,
        cpa: 21,
        isMock: false,
      },
    ];

    render(<AdsTab integrations={[intg]} from="2026-01-01" to="2026-02-28" />);

    // Stored data notice
    expect(screen.getByText('Showing stored data')).toBeInTheDocument();
    expect(screen.getByText(/Add the agency Meta token in Settings/i)).toBeInTheDocument();

    // Verify stored data row is rendered
    expect(screen.getByText('Feb 3')).toBeInTheDocument();

    // No unusable sync control above the notice.
    expect(screen.queryByRole('button', { name: 'Sync to metrics' })).not.toBeInTheDocument();
  });

  it('rounds fractional Meta conversions in the stat strip and daily table', () => {
    const intg = makeIntegration({
      id: 'int-meta-fractional',
      platform: 'meta_ads',
      sourceAccountId: 'act_1092837465',
    });

    mockInsightsByIntegration['int-meta-fractional'] = [
      {
        date: '2026-02-03',
        spend: 100,
        impressions: 1000,
        clicks: 50,
        conversions: 177.737,
        conversionValue: 200,
        roas: 2,
        cpa: 0.56,
        isMock: false,
      },
      {
        date: '2026-02-04',
        spend: 120,
        impressions: 1200,
        clicks: 60,
        conversions: 12.34,
        conversionValue: 240,
        roas: 2,
        cpa: 9.72,
        isMock: false,
      },
    ];

    render(<AdsTab integrations={[intg]} from="2026-02-01" to="2026-02-28" />);

    // 190.077 total -> whole number; each row keeps at most one decimal.
    expect(screen.getByText('190')).toBeInTheDocument();
    expect(screen.getByText('178')).toBeInTheDocument();
    expect(screen.getByText('12.3')).toBeInTheDocument();
    expect(screen.queryByText('177.737')).not.toBeInTheDocument();
  });
});
