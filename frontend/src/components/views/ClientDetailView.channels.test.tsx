import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET_CLIENTS,
  GET_CLIENT_BUSINESS_HEALTH,
  GET_CLIENT_EMAIL_PERFORMANCE,
  GET_CLIENT_NOTES,
  GET_CLIENT_OVERVIEW,
  GET_INTEGRATIONS,
  GET_META_INSIGHTS,
  GET_SHOPIFY_INVENTORY,
  GET_SHOPIFY_ORDERS,
} from '@/lib/graphql';
import { demoBusinessHealth } from '@/lib/demoData';
import { closedDateRange, reportingToday } from '@/lib/date-range';
import type { Client, ClientNote, ClientOverview, Integration } from '@/types';
import { ClientDetailView } from './ClientDetailView';

const mockUseAuth = vi.fn();
const mockUseRules = vi.fn();
const mockUseQuery = vi.fn();
const mockRefetch = vi.fn();

interface QueryOptions {
  skip?: boolean;
  variables?: Record<string, any>;
}

const overviewCalls: QueryOptions[] = [];
/** Opens the page's date range picker and picks one of its quick ranges. */
async function pickQuickRange(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole('button', { name: /^Date range:/ }));
  await user.click(screen.getByRole('button', { name: label }));
}

const ordersCalls: QueryOptions[] = [];
const insightsCalls: QueryOptions[] = [];

// Email row fields beyond name and totals, for a synced email nobody has tagged.
const UNTAGGED_EMAIL = {
  recipients: null, clicks: null, activityId: null, sentAt: null, audiences: [], linkHandles: [],
  suggestedFormat: null, suggestedIntent: null, suggestedBy: null, suggestedProductIds: [], format: null, intent: null, productIds: [], reviewed: false,
};
// One Shopify variant that both the Inventory tab and Product settings list, keyed by the same GID.
const SERUM_VARIANT = 'gid://shopify/ProductVariant/101';
const SERUM_STOCK = {
  productId: 'gid://shopify/Product/10', productTitle: 'Serum', variantId: SERUM_VARIANT, variantTitle: '30 ml',
  sku: 'SER-30', tracked: true, quantity: 3,
};
const SERUM_HEALTH = {
  ...demoBusinessHealth('client-1', '2026-09-20', '2026-10-19'),
  hasShopify: true, inventoryAvailable: true, runwayAvailable: true,
  stockRunway: [{
    variantId: SERUM_VARIANT, productTitle: 'Serum', variantTitle: '30 ml', sku: 'SER-30', quantity: 3, unitCost: '4.25',
    fallbackUnitCost: null, variantLeadTimeDays: null, velocity30: 1, velocity7: 1, daysLeft: 3, stockOutDate: null,
    leadTimeDays: 14, belowLeadTime: true,
  }],
};

let mockIntegrations: Integration[] = [];
let mockNotes: ClientNote[] = [];
let mockOverviewData: ClientOverview | null = null;
let overviewLoading = false;
let overviewError: Error | null = null;
let clientsLoading = false;
let mockHealth: typeof SERUM_HEALTH;
let inventoryLoading = false;
let runwayAvailable = true;

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@/context/RulesContext', () => ({
  useRules: () => mockUseRules(),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: QueryOptions) => mockUseQuery(query, options),
    useMutation: () => [vi.fn().mockResolvedValue({}), { loading: false }],
  };
});

function integration(overrides: Partial<Integration>): Integration {
  return {
    id: 'int-shopify',
    clientId: 'client-1',
    platform: 'shopify',
    sourceAccountId: 'move-fwd-brand-a.myshopify.com',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
    ...overrides,
  };
}

function createOverview(overrides: Partial<ClientOverview> = {}): ClientOverview {
  return {
    clientId: 'client-1',
    from: '2026-09-20',
    to: '2026-10-19',
    currency: 'USD',
    mixedCurrency: false,
    isMock: false,
    hasShopify: true,
    hasMeta: true,
    days: [
      {
        date: '2026-10-15',
        spend: 100,
        metaRevenue: 300,
        metaConversions: 5,
        impressions: 1000,
        clicks: 50,
        revenue: 400,
        orders: 8,
        sessions: 200,
      },
      {
        date: '2026-10-16',
        spend: 120,
        metaRevenue: 360,
        metaConversions: 6,
        impressions: 1200,
        clicks: 60,
        revenue: 480,
        orders: 10,
        sessions: 250,
      },
    ],
    totals: {
      spend: 220,
      revenue: 880,
      orders: 18,
      metaRevenue: 660,
      metaConversions: 11,
      impressions: 2200,
      clicks: 110,
      sessions: 450,
      mer: 4.0,
      blendedCpa: 12.22,
      aov: 48.89,
      metaRoas: 3.0,
      ctr: 5.0,
      cpm: 100.0,
      conversionRate: 4.0,
    },
    previousTotals: {
      spend: 200,
      revenue: 800,
      orders: 16,
      metaRevenue: 600,
      metaConversions: 10,
      impressions: 2000,
      clicks: 100,
      sessions: 400,
      mer: 4.0,
      blendedCpa: 12.5,
      aov: 50.0,
      metaRoas: 3.0,
      ctr: 5.0,
      cpm: 100.0,
      conversionRate: 4.0,
    },
    channels: [
      {
        integrationId: 'int-shopify',
        platform: 'shopify',
        sourceAccountId: 'move-fwd-brand-a.myshopify.com',
        spend: 0,
        revenue: 880,
        orders: 18,
        lastDataAt: '2026-10-19T10:00:00Z',
      },
      {
        integrationId: 'int-meta',
        platform: 'meta_ads',
        sourceAccountId: 'act_1092837465',
        spend: 220,
        revenue: 0,
        orders: 0,
        lastDataAt: '2026-10-19T10:00:00Z',
      },
    ],
    ...overrides,
  };
}

const clients: Client[] = [{ id: 'client-1', name: 'Move Forward Brand', reportingTimezone: 'UTC' }];

beforeEach(() => {
  vi.clearAllMocks();
  overviewCalls.length = 0;
  ordersCalls.length = 0;
  insightsCalls.length = 0;
  mockIntegrations = [
    integration({ id: 'int-shopify', sourceAccountId: 'move-fwd-brand-a.myshopify.com' }),
    integration({
      id: 'int-meta',
      platform: 'meta_ads',
      sourceAccountId: 'act_1092837465',
    }),
  ];
  mockNotes = [];
  mockOverviewData = createOverview();
  overviewLoading = false;
  overviewError = null;
  clientsLoading = false;
  mockHealth = SERUM_HEALTH;
  inventoryLoading = false;
  runwayAvailable = true;
  localStorage.removeItem('channelsync:overview-chart');

  mockUseAuth.mockReturnValue({ isAdmin: true });
  mockUseRules.mockReturnValue({ rules: { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 } });
  window.history.replaceState({}, '', '/clients/client-1');
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

  mockUseQuery.mockImplementation((query: unknown, options?: QueryOptions) => {
    if (query === GET_CLIENTS) {
      return {
        data: clientsLoading ? undefined : { clients },
        loading: clientsLoading,
        error: undefined,
        refetch: mockRefetch,
      };
    }
    if (query === GET_INTEGRATIONS) {
      return {
        data: { integrations: mockIntegrations },
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      };
    }
    if (query === GET_CLIENT_NOTES) {
      return {
        data: { clientNotes: mockNotes },
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      };
    }
    if (query === GET_CLIENT_OVERVIEW) {
      overviewCalls.push(options ?? {});
      return {
        data: overviewLoading ? undefined : mockOverviewData ? { clientOverview: mockOverviewData } : undefined,
        loading: overviewLoading,
        error: overviewError,
        refetch: mockRefetch,
      };
    }
    if (query === GET_SHOPIFY_ORDERS) {
      ordersCalls.push(options ?? {});
      return {
        data: { shopifyOrders: [] },
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      };
    }
    if (query === GET_CLIENT_EMAIL_PERFORMANCE) {
      return {
        data: { clientEmailPerformance: [{
          integrationId: 'int-klaviyo', platform: 'klaviyo', accountName: 'Brand A Email', currency: 'USD',
          from: '2026-09-27', to: '2026-10-26', revenue: '1520.5', orders: '31', lastSyncedAt: '2026-10-27T02:01:00Z',
          campaigns: [{ id: 'C1', name: 'October Sale', revenue: '900', orders: '18', ...UNTAGGED_EMAIL }],
          automations: [{ id: 'F1', name: 'Welcome', revenue: '620.5', orders: '13', ...UNTAGGED_EMAIL }],
        }] },
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      };
    }
    if (query === GET_SHOPIFY_INVENTORY) {
      const reorder = options?.variables?.stock === 'REORDER';
      const matches = !reorder || runwayAvailable;
      const page = {
        items: matches ? [{
          ...SERUM_STOCK,
          stockPlan: runwayAvailable ? {
            velocity30: 1, leadTimeDays: 14, daysLeft: 3, belowLeadTime: true, reorderNow: true, suggestedOrder: 41,
          } : null,
        }] : [],
        nextCursor: null, totalCount: 63, filteredCount: matches ? (reorder ? 33 : 63) : 0,
        needsReorderCount: runwayAvailable ? 33 : null, nextStockOut: '2026-11-20',
        runwayAvailable, computedAt: SERUM_HEALTH.computedAt,
      };
      return { data: inventoryLoading ? undefined : { shopifyInventory: page }, loading: inventoryLoading };
    }
    if (query === GET_CLIENT_BUSINESS_HEALTH) {
      return {
        data: options?.skip ? undefined : { clientBusinessHealth: mockHealth },
        loading: false, error: undefined, refetch: mockRefetch,
      };
    }
    if (query === GET_META_INSIGHTS) {
      insightsCalls.push(options ?? {});
      return {
        data: { metaAdsInsights: [] },
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      };
    }
    return { data: undefined, loading: false, error: undefined, refetch: mockRefetch };
  });
});

describe('ClientDetailView', () => {
  it('renders KPIs from clientOverview with deltas and "—" for null ratios', () => {
    mockOverviewData = createOverview({
      totals: {
        spend: 220,
        revenue: 880,
        orders: 18,
        metaRevenue: 0,
        metaConversions: 0,
        impressions: 2200,
        clicks: 110,
        sessions: null,
        mer: null,
        blendedCpa: null,
        aov: null,
        metaRoas: null,
        ctr: null,
        cpm: null,
        conversionRate: null,
      },
    });

    render(<ClientDetailView clientId="client-1" />);

    // Primary values
    expect(screen.getAllByText('$880').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('$220').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('18')).toBeInTheDocument();

    // Null ratios show —
    const dashes = screen.getAllByText('—');
    expect(dashes.length).toBeGreaterThanOrEqual(2);

    // Delta indicator (+10.0% revenue vs previous 800)
    expect(screen.getAllByText(/10\.0%/).length).toBeGreaterThanOrEqual(1);
  });

  it('renders channel chips with short labels and clicking a Shopify chip switches to the Inventory tab', async () => {
    const user = userEvent.setup();
    render(<ClientDetailView clientId="client-1" />);

    const header = screen.getByRole('banner');
    const shopifyChip = within(header).getByTitle(/move-fwd-brand-a\.myshopify\.com/);
    const metaChip = within(header).getByTitle(/act_1092837465/);
    expect(shopifyChip).toBeInTheDocument();
    expect(metaChip).toBeInTheDocument();

    expect(within(shopifyChip).getByText('move-fwd-brand-a')).toBeInTheDocument();
    expect(within(metaChip).getByText('act_…7465')).toBeInTheDocument();

    // The state dot is not the only carrier of the connection state.
    expect(within(header).getByRole('button', { name: /move-fwd-brand-a.*Connected/i })).toBe(
      shopifyChip,
    );
    // The chip reads as a short label; the raw account id is still there for support.
    expect(within(header).getByRole('button', { name: /act_…7465.*Connected/i })).toBe(metaChip);

    // Click Shopify chip -> switches to Inventory tab
    await user.click(shopifyChip);
    expect(window.location.search).toContain('tab=inventory');
    expect(screen.getByRole('tab', { name: /inventory/i })).toHaveAttribute('data-state', 'active');
  });

  it('refetches with new from/to when range control is clicked', async () => {
    const user = userEvent.setup();
    render(<ClientDetailView clientId="client-1" />);

    expect(overviewCalls).toHaveLength(1);
    const initialFrom = overviewCalls[0].variables?.from;
    const initialTo = overviewCalls[0].variables?.to;
    expect(initialFrom).toBeDefined();
    expect(initialTo).toBeDefined();

    await pickQuickRange(user, 'Last 7 days');

    expect(window.location.search).toContain('range=7d');
    expect(overviewCalls.length).toBeGreaterThan(1);
    const lastCall = overviewCalls[overviewCalls.length - 1];
    expect(lastCall.variables?.from).not.toBe(initialFrom);
  });

  it('reads a custom range from the URL and drops it when a preset is picked', async () => {
    window.history.replaceState({}, '', '/clients/client-1?from=2026-10-01&to=2026-10-31');
    const user = userEvent.setup();
    render(<ClientDetailView clientId="client-1" />);

    expect(overviewCalls[0].variables).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect(screen.getByRole('button', { name: 'Date range: Oct 1 – Oct 31, 2026' })).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText('Oct 1 – Oct 31, 2026')).toBeInTheDocument();

    await pickQuickRange(user, 'Last 90 days');
    expect(window.location.search).toBe('?range=90d');
  });

  it('ignores an invalid custom range and keeps the preset', () => {
    window.history.replaceState({}, '', '/clients/client-1?range=7d&from=2026-10-31&to=2026-10-01');
    render(<ClientDetailView clientId="client-1" />);
    expect(screen.getByRole('button', { name: 'Date range: Last 7 days' })).toBeInTheDocument();
  });

  it('shows "Connect Shopify" hint instead of 0 when client has no Shopify', () => {
    mockOverviewData = createOverview({
      hasShopify: false,
      totals: {
        ...createOverview().totals,
        revenue: 0,
        orders: 0,
        mer: null,
        aov: null,
      },
    });
    mockIntegrations = [
      integration({
        id: 'int-meta',
        platform: 'meta_ads',
        sourceAccountId: 'act_1092837465',
      }),
    ];

    render(<ClientDetailView clientId="client-1" />);

    const connectShopifyHints = screen.getAllByRole('button', { name: 'Connect Shopify' });
    expect(connectShopifyHints.length).toBeGreaterThanOrEqual(1);
  });

  it('renders note markers for a note in range', () => {
    mockNotes = [
      {
        id: 'note-1',
        clientId: 'client-1',
        type: 'PROMO',
        title: 'Fall Flash Sale 25% Off',
        body: 'Seasonal promotion across email and Meta campaigns',
        startDate: '2026-10-15T00:00:00Z',
        endDate: '2026-10-16T00:00:00Z',
        url: null,
        status: 'running',
        result: null,
        createdBy: 'user-1',
        createdAt: '2026-10-15T00:00:00Z',
        updatedAt: '2026-10-15T00:00:00Z',
      },
    ];

    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByTestId('note-marker-note-1')).toBeInTheDocument();
    expect(screen.getAllByText('Fall Flash Sale 25% Off').length).toBeGreaterThanOrEqual(1);
  });

  it('renders not-found state when client does not exist', () => {
    render(<ClientDetailView clientId="non-existent" />);

    expect(screen.getByText('Client not found')).toBeInTheDocument();
    expect(screen.getByText('Back to Clients')).toBeInTheDocument();
  });

  it('shows warning when mixedCurrency is true', () => {
    mockOverviewData = createOverview({
      mixedCurrency: true,
      currency: 'USD',
    });

    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByRole('alert')).toHaveTextContent(/Multiple currencies detected/i);
  });

  it('shows Sample data badge when isMock is true', () => {
    mockOverviewData = createOverview({
      isMock: true,
    });

    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByText('Sample data')).toBeInTheDocument();
  });

  it('marks Inventory and Ads tabs when their channel needs setup', () => {
    mockIntegrations = [
      integration({
        id: 'int-shopify',
        sourceAccountId: 'move-fwd-brand-a.myshopify.com',
        connectionStatus: 'not_registered',
      }),
      integration({
        id: 'int-meta',
        platform: 'meta_ads',
        sourceAccountId: 'act_1092837465',
        connectionStatus: 'not_registered',
      }),
    ];

    render(<ClientDetailView clientId="client-1" />);

    expect(
      screen.getByRole('tab', { name: /Inventory.*Needs Shopify connection/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('tab', { name: /Ads.*Needs Meta connection/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Notes' })).toBeInTheDocument();
  });

  it('shows the Email tab for every client and opens it from the tab bar', async () => {
    const user = userEvent.setup();
    render(<ClientDetailView clientId="client-1" />);
    await user.click(screen.getByRole('tab', { name: 'Email' }));
    expect(window.location.search).toBe('?tab=email');
    expect(screen.getByText('$1,520.50')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'October Sale' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Welcome' })).toBeInTheDocument();
  });

  it('keeps ?tab=email selected for a client whose integrations list no email account', () => {
    window.history.replaceState({}, '', '/clients/client-1?tab=email');
    render(<ClientDetailView clientId="client-1" />);
    expect(screen.getByRole('tab', { name: 'Email' })).toHaveAttribute('aria-selected', 'true');
  });

  it('does not mark tabs when the channels are connected', () => {
    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByRole('tab', { name: 'Inventory' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Ads' })).toBeInTheDocument();
  });

  it('has no Orders tab and opens an old ?tab=orders link on Overview', () => {
    window.history.replaceState({}, '', '/clients/client-1?tab=orders');
    render(<ClientDetailView clientId="client-1" />);
    expect(screen.queryByRole('tab', { name: /orders/i })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows connection state and last update in the channel breakdown', async () => {
    const user = userEvent.setup();
    mockIntegrations = [
      integration({ id: 'int-shopify', sourceAccountId: 'move-fwd-brand-a.myshopify.com' }),
      integration({
        id: 'int-meta',
        platform: 'meta_ads',
        sourceAccountId: 'act_1092837465',
        connectionStatus: 'not_registered',
      }),
    ];

    render(<ClientDetailView clientId="client-1" />);

    const aside = screen.getByRole('complementary');
    expect(within(aside).getByText('Not registered')).toBeInTheDocument();
    expect(within(aside).getByText('Connected')).toBeInTheDocument();
    expect(within(aside).getAllByText(/^Updated /).length).toBeGreaterThanOrEqual(2);

    // The row opens the tab that holds that account's data.
    await user.click(within(aside).getByRole('button', { name: /act_…7465/ }));
    expect(window.location.search).toContain('tab=ads');
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    await user.click(within(screen.getByRole('complementary')).getByRole('button', { name: /move-fwd-brand-a/ }));
    expect(window.location.search).toContain('tab=inventory');
  });

  it('shows the selected range on Daily metrics and adds Blended CPA per day once picked for the chart', async () => {
    const user = userEvent.setup();
    render(<ClientDetailView clientId="client-1" />);

    expect(within(screen.getByRole('tabpanel')).getByText('Last 30 days')).toBeInTheDocument();
    // The table's columns follow the chart's series; Blended CPA is not on by default.
    expect(screen.queryByRole('columnheader', { name: 'Blended CPA' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Series/ }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Blended CPA' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('columnheader', { name: 'Blended CPA' })).toBeInTheDocument();
    // Oct 15: $100 spend / 8 orders; Oct 16: $120 / 10.
    expect(screen.getByText('$12.50')).toBeInTheDocument();
    expect(screen.getByText('$12.00')).toBeInTheDocument();

    await pickQuickRange(user, 'Last 7 days');
    expect(within(screen.getByRole('tabpanel')).getByText('Last 7 days')).toBeInTheDocument();
  });

  it('shows "No data" in the header when the range has no spend or revenue', () => {
    mockOverviewData = createOverview({
      totals: {
        ...createOverview().totals,
        spend: 0,
        revenue: 0,
        orders: 0,
        mer: null,
        blendedCpa: null,
        aov: null,
      },
    });

    render(<ClientDetailView clientId="client-1" />);

    const header = screen.getByRole('banner');
    expect(within(header).getByText('No data')).toBeInTheDocument();
    expect(within(header).getByText(/No channel data in this range/)).toBeInTheDocument();
  });

  it('derives healthStatus as bad when MER is below 2 with spend > 0', () => {
    mockOverviewData = createOverview({
      totals: {
        ...createOverview().totals,
        spend: 500,
        mer: 1.5,
      },
    });

    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByText('Needs attention')).toBeInTheDocument();
  });
});


describe('client investigation handoff', () => {
  it('keeps the queue range, highlights the triggering KPI and closes without resetting the range', async () => {
    window.history.replaceState({}, '', '/clients/client-1?range=7d&tab=overview&investigate=cpa');
    mockOverviewData = createOverview({ totals: { ...createOverview().totals, blendedCpa: 45 } });
    render(<ClientDetailView clientId="client-1" />);
    const context = screen.getByRole('region', { name: 'Investigation context' });
    expect(context).toHaveTextContent('Investigating · Last 7 days');
    expect(context).toHaveTextContent('Blended CPA USD 45.00 vs 35.00 ceiling');
    expect(context).toHaveTextContent('Compare spend and orders');
    expect(screen.getByLabelText('Blended CPA — investigation focus')).toBeInTheDocument();
    expect(overviewCalls.at(-1)?.variables).toMatchObject({ clientId: 'client-1' });
    const { from, to } = overviewCalls.at(-1)?.variables ?? {};
    const daySpan = (Date.parse(String(to)) - Date.parse(String(from))) / 86400000;
    expect(daySpan).toBe(6);
    expect(within(context).getByRole('link', { name: /Back to investigation queue/ })).toHaveAttribute('href', '/?range=7d');
    await userEvent.click(screen.getByRole('button', { name: 'Close investigation' }));
    expect(screen.queryByRole('region', { name: 'Investigation context' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Blended CPA — investigation focus')).not.toBeInTheDocument();
    expect(window.location.search).toBe('?range=7d&tab=overview');
  });

  it('explains when a bookmarked rule no longer breaches and updates its range with navigation', async () => {
    window.history.replaceState({}, '', '/clients/client-1?range=90d&investigate=mer');
    render(<ClientDetailView clientId="client-1" />);
    expect(screen.getByRole('region', { name: 'Investigation context' })).toHaveTextContent('no longer breached');
    expect(screen.getByLabelText('MER — investigation focus')).toBeInTheDocument();
    await pickQuickRange(userEvent.setup(), 'Last 7 days');
    expect(screen.getByRole('region', { name: 'Investigation context' })).toHaveTextContent('Last 7 days');
    expect(window.location.search).toContain('investigate=mer');
  });

  it('ignores unknown investigation parameters', () => {
    window.history.replaceState({}, '', '/clients/client-1?investigate=unknown');
    render(<ClientDetailView clientId="client-1" />);
    expect(screen.queryByRole('region', { name: 'Investigation context' })).not.toBeInTheDocument();
  });

});

describe('variant links between Inventory and Product settings', () => {
  it('links Inventory and Product settings by variant and drops the variant on other tab switches', async () => {
    const user = userEvent.setup();
    const variantParam = () => new URLSearchParams(window.location.search).get('variant');
    window.history.replaceState({}, '', '/clients/client-1?range=7d&tab=inventory');
    render(<ClientDetailView clientId="client-1" />);

    await user.click(screen.getByRole('button', { name: 'Cost & lead time for Serum · 30 ml' }));
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('business-settings');
    expect(variantParam()).toBe(SERUM_VARIANT);
    expect(window.location.search).toContain('range=7d');
    expect(screen.getByRole('row', { name: /Serum · 30 ml/ })).toHaveAttribute('aria-current', 'true');

    await user.click(screen.getByRole('button', { name: 'Stock for Serum · 30 ml' }));
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('inventory');
    expect(variantParam()).toBe(SERUM_VARIANT);
    expect(screen.getByText('Showing 1 variant from Product settings.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(variantParam()).toBeNull();
    expect(window.location.search).toBe('?range=7d&tab=inventory');
    expect(screen.queryByText('Showing 1 variant from Product settings.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Expenses & product settings' }));
    expect(screen.queryByRole('row', { current: true })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stock for Serum · 30 ml' }));
    expect(variantParam()).toBe(SERUM_VARIANT);
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(variantParam()).toBeNull();
    expect(window.location.search).toBe('?range=7d');
  });
});

describe('stock planning handoff', () => {
  it('opens Inventory with Needs reorder selected and shows the server plan and store totals', async () => {
    const user = userEvent.setup();
    const today = reportingToday(clients[0].reportingTimezone);
    mockIntegrations.unshift(integration({ id: 'int-disconnected', sourceAccountId: 'disconnected.myshopify.com', connectionStatus: 'not_registered' }));
    window.history.replaceState({}, '', '/clients/client-1?range=7d&tab=business-health');
    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByText('1 variant at risk')).toBeInTheDocument();
    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_BUSINESS_HEALTH, expect.objectContaining({
      skip: false, variables: { clientId: 'client-1', ...closedDateRange('7d', today) },
    }));
    mockUseQuery.mockClear();
    await user.click(screen.getByRole('button', { name: 'Open in Inventory' }));
    expect(window.location.search).toBe('?range=7d&tab=inventory&reorder=1');
    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_BUSINESS_HEALTH, expect.objectContaining({
      skip: true,
    }));
    expect(mockUseQuery).toHaveBeenCalledWith(GET_SHOPIFY_INVENTORY, expect.objectContaining({
      skip: false, variables: expect.objectContaining({ integrationId: 'int-shopify', first: 25, stock: 'REORDER', sort: null }),
    }));
    expect(screen.getByRole('combobox', { name: 'Filter by stock status' })).toHaveValue('reorder');
    expect(screen.getByRole('columnheader', { name: 'Reorder by' })).toHaveAttribute('aria-sort', 'ascending');
    expect(screen.getByText('33 variants need reordering').parentElement).toHaveTextContent('in this store · next stock-out Nov 20');
    expect(screen.getByText('33 of 63 variants')).toBeInTheDocument();
    expect(screen.getByText(/Sales rates as of/).querySelector('time')).toHaveAttribute('datetime', SERUM_HEALTH.computedAt);
    const row = within(screen.getByRole('row', { name: /Serum.*Runs out before reorder/ }));
    expect(row.getByRole('cell', { name: 'Now' })).toHaveClass('text-destructive');
    expect(row.getByRole('cell', { name: '41' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(window.location.search).toBe('?range=7d&tab=inventory');
    expect(screen.getByRole('combobox', { name: 'Filter by stock status' })).toHaveValue('all');
  });

  it('skips the forecast in Inventory without a Shopify integration', () => {
    mockIntegrations = mockIntegrations.filter(({ platform }) => platform !== 'shopify');
    window.history.replaceState({}, '', '/clients/client-1?tab=inventory');
    render(<ClientDetailView clientId="client-1" />);

    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_BUSINESS_HEALTH, expect.objectContaining({ skip: true }));
  });

  it('shows forecast loading on direct reorder links', () => {
    inventoryLoading = true;
    window.history.replaceState({}, '', '/clients/client-1?tab=inventory&reorder=1');
    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByText('Loading sales forecast…')).toBeInTheDocument();
    expect(screen.queryByText(/variants? needs? reordering/)).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by stock status' })).toHaveValue('reorder');
  });

  it('keeps live inventory accessible when the sales forecast is unavailable', async () => {
    runwayAvailable = false;
    window.history.replaceState({}, '', '/clients/client-1?tab=inventory&reorder=1');
    render(<ClientDetailView clientId="client-1" />);

    expect(screen.getByText('Sales forecast unavailable.')).toBeInTheDocument();
    expect(screen.queryByText(/variants? needs? reordering/)).not.toBeInTheDocument();
    expect(screen.queryByText('No matching products found.')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by stock status' })).toHaveValue('reorder');

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Serum')).toBeInTheDocument();
    expect(screen.getByText('Sales forecast unavailable.')).toBeInTheDocument();
  });
});
