import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Integration, Notification } from '@/types';
import { ClientAccountsView } from './ClientAccountsView';
import { RulesProvider } from '@/context/RulesContext';

const NOW = new Date('2026-10-21T12:00:00Z');

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    isAdmin: true,
    isLoggedIn: true,
  }),
}));

const mockItems = [
  {
    client: { id: 'client-1', name: 'Alpha Brand', reportingTimezone: 'UTC' },
    summary: {
      clientId: 'client-1',
      currency: 'USD',
      mixedCurrency: false,
      isMock: false,
      hasShopify: true,
      hasMeta: true,
      lastDataAt: '2026-10-18T00:00:00Z',
      totals: {
        spend: 1500,
        revenue: 4500,
        orders: 60,
        metaRevenue: 3000,
        metaConversions: 40,
        impressions: 20000,
        clicks: 800,
        sessions: 1000,
        mer: 3.0,
        blendedCpa: 25.0,
        aov: 75.0,
        metaRoas: 2.0,
        ctr: 4.0,
        cpm: 75.0,
        conversionRate: 0.06,
      },
      previousTotals: {
        spend: 1500,
        revenue: 4200,
        orders: 55,
        metaRevenue: 2800,
        metaConversions: 38,
        impressions: 18000,
        clicks: 750,
        sessions: 950,
        mer: 2.8,
        blendedCpa: 27.27,
        aov: 76.36,
        metaRoas: 1.87,
        ctr: 4.17,
        cpm: 83.33,
        conversionRate: 0.058,
      },
    },
    health: {
      status: 'stable' as const,
      reasons: [],
      breaches: { mer: false, cpa: false, merDrop: false },
      merChangePct: 7.14,
      noData: false,
    },
  },
  {
    client: { id: 'client-2', name: 'Beta Apparel', reportingTimezone: 'UTC' },
    summary: {
      clientId: 'client-2',
      currency: 'USD',
      mixedCurrency: false,
      isMock: false,
      hasShopify: true,
      hasMeta: true,
      lastDataAt: '2026-10-18T00:00:00Z',
      totals: {
        spend: 2000,
        revenue: 2500,
        orders: 30,
        metaRevenue: 1800,
        metaConversions: 20,
        impressions: 15000,
        clicks: 600,
        sessions: 700,
        mer: 1.25,
        blendedCpa: 66.67,
        aov: 83.33,
        metaRoas: 0.9,
        ctr: 4.0,
        cpm: 133.33,
        conversionRate: 0.043,
      },
      previousTotals: {
        spend: 2000,
        revenue: 5000,
        orders: 60,
        metaRevenue: 3500,
        metaConversions: 45,
        impressions: 25000,
        clicks: 1000,
        sessions: 1200,
        mer: 2.5,
        blendedCpa: 33.33,
        aov: 83.33,
        metaRoas: 1.75,
        ctr: 4.0,
        cpm: 80.0,
        conversionRate: 0.05,
      },
    },
    health: {
      status: 'bad' as const,
      reasons: [
        'MER 1.3x is below the 2.0x floor',
        'Blended CPA $66.67 is above your $35 ceiling',
      ],
      breaches: { mer: true, cpa: true, merDrop: true },
      merChangePct: -50.0,
      noData: false,
    },
  },
  {
    client: { id: 'client-3', name: 'Gamma Silent', reportingTimezone: 'UTC' },
    summary: {
      clientId: 'client-3',
      currency: 'USD',
      mixedCurrency: false,
      isMock: false,
      hasShopify: false,
      hasMeta: false,
      lastDataAt: null,
      totals: {
        spend: 0,
        revenue: 0,
        orders: 0,
        metaRevenue: 0,
        metaConversions: 0,
        impressions: 0,
        clicks: 0,
        sessions: null,
        mer: null,
        blendedCpa: null,
        aov: null,
        metaRoas: null,
        ctr: null,
        cpm: null,
        conversionRate: null,
      },
      previousTotals: {
        spend: 0,
        revenue: 0,
        orders: 0,
        metaRevenue: 0,
        metaConversions: 0,
        impressions: 0,
        clicks: 0,
        sessions: null,
        mer: null,
        blendedCpa: null,
        aov: null,
        metaRoas: null,
        ctr: null,
        cpm: null,
        conversionRate: null,
      },
    },
    health: {
      status: 'stable' as const,
      reasons: ['No channel data in this range'],
      breaches: { mer: false, cpa: false, merDrop: false },
      merChangePct: null,
      noData: true,
    },
  },
];

vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({
    items: mockItems,
    stockAlerts: mockStockAlerts,
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  }),
}));

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => mockUseQuery(),
    useMutation: () => [vi.fn(), { loading: false }],
  };
});

function integration(overrides: Partial<Integration>): Integration {
  return {
    id: 'int-1',
    clientId: 'client-1',
    platform: 'shopify',
    sourceAccountId: 'account',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
    ...overrides,
  };
}

let mockIntegrations: Integration[] = [];
let mockStockAlerts: Notification[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/clients');
  mockStockAlerts = [];
  mockIntegrations = [
    integration({ id: 'alpha-shopify', clientId: 'client-1', platform: 'shopify' }),    integration({
      id: 'alpha-meta',
      clientId: 'client-1',
      platform: 'meta_ads',
      connectionStatus: 'not_registered',
    }),
    integration({
      id: 'gamma-shopify',
      clientId: 'client-3',
      platform: 'shopify',
      connectionStatus: 'awaiting_install',
    }),
  ];
  mockUseQuery.mockImplementation(() => ({
    data: { allIntegrations: mockIntegrations },
    loading: false,
    error: undefined,
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

function renderView() {
  return render(
    <RulesProvider>
      <ClientAccountsView />
    </RulesProvider>,
  );
}

describe('ClientAccountsView directory', () => {
  it('renders the client directory columns and real summary numbers', () => {
    renderView();

    // The portfolio KPI band belongs to Overview, not this directory.
    expect(screen.queryByText('MER (blended ROAS)')).not.toBeInTheDocument();
    expect(screen.queryByText('Portfolio mix')).not.toBeInTheDocument();

    for (const heading of ['Client', 'Shopify', 'Meta', 'Spend', 'Revenue', 'MER', 'Updated']) {
      expect(screen.getByRole('columnheader', { name: heading })).toBeInTheDocument();
    }
    expect(screen.getByRole('columnheader', { name: /^Status/ })).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Alpha Brand' })).toHaveAttribute(
      'href',
      '/clients/client-1',
    );
    expect(screen.getByText('3.00x')).toBeInTheDocument();
    expect(screen.getAllByText('$1,500').length).toBeGreaterThan(0);
    expect(screen.getByText('$4,500')).toBeInTheDocument();
    expect(screen.getByText('1.25x')).toBeInTheDocument();
    expect(screen.getByText('$2,500')).toBeInTheDocument();
  });

  it('shows every health reason as the row subline and the status label when there is none', () => {
    renderView();

    expect(screen.getByText(/MER 1\.3x is below the 2\.0x floor/)).toBeInTheDocument();
    expect(screen.getByText('No channel data in this range')).toBeInTheDocument();
    // Alpha has no reasons, so its subline is the status label.
    expect(screen.getAllByText('On track').length).toBeGreaterThan(0);
  });

  it('shows MER change pills and freshness', () => {
    renderView();

    expect(screen.getByText('7.1%')).toBeInTheDocument();
    expect(screen.getByText('50.0%')).toBeInTheDocument();
    // 3 days before the fixed clock; the Gamma row has no timestamp.
    expect(screen.getAllByText('3d ago').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No data').length).toBeGreaterThan(0);
  });

  it('sorts needs-attention rows first, then revenue, with no-data rows last', async () => {
    const user = userEvent.setup();
    renderView();

    const rows = screen.getAllByRole('row').slice(1);
    const names = rows.map((row) => within(row).getAllByRole('link')[0].textContent);
    expect(names).toEqual(['Beta Apparel', 'Alpha Brand', 'Gamma Silent']);

    // Sorting is a two-state toggle; on-track-first puts Alpha above Beta.
    await user.click(screen.getByRole('button', { name: /status/i }));
    const resorted = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('link')[0].textContent);
    expect(resorted).toEqual(['Alpha Brand', 'Beta Apparel', 'Gamma Silent']);
  });
});

describe('ClientAccountsView filters', () => {
  it('shows status chip counts and filters to a status', async () => {
    const user = userEvent.setup();
    renderView();

    expect(screen.getByRole('button', { name: /all 3/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /needs attention 1/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /warning 0/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /on track 1/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /no data 1/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /needs attention 1/i }));

    expect(screen.getByRole('link', { name: 'Beta Apparel' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Alpha Brand' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Gamma Silent' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /needs attention 1/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(window.location.search).toContain('status=attention');
  });

  it('filters to clients with no data and renders dashes for their numbers', async () => {
    const user = userEvent.setup();
    renderView();

    await user.click(screen.getByRole('button', { name: /no data 1/i }));

    const gamma = screen.getByRole('row', { name: /gamma silent/i });
    expect(within(gamma).getAllByText('—').length).toBeGreaterThanOrEqual(3);
    expect(within(gamma).getAllByText('No data').length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: 'Alpha Brand' })).not.toBeInTheDocument();
    expect(window.location.search).toContain('status=no-data');
  });

  it('searches client names case-insensitively and keeps the query in the URL', async () => {
    const user = userEvent.setup();
    renderView();

    await user.type(screen.getByRole('searchbox', { name: /search clients/i }), 'BETA');

    expect(screen.getByRole('link', { name: 'Beta Apparel' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Alpha Brand' })).not.toBeInTheDocument();
    expect(window.location.search).toContain('q=BETA');
    // Counts follow the search, so the chip still says what clicking it will show.
    expect(screen.getByRole('button', { name: /all 1/i })).toBeInTheDocument();
  });

  it('restores search and status from the URL', () => {
    window.history.replaceState({}, '', '/clients?q=alpha&status=on-track');
    renderView();

    expect(screen.getByRole('searchbox', { name: /search clients/i })).toHaveValue('alpha');
    expect(screen.getByRole('button', { name: /on track 1/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('link', { name: 'Alpha Brand' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Beta Apparel' })).not.toBeInTheDocument();
  });

  it('offers a clear-filters action when nothing matches', async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/clients?q=zzz');
    renderView();

    expect(screen.getByText('No clients match')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /clear filters/i }));

    expect(screen.getByRole('link', { name: 'Alpha Brand' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: /search clients/i })).toHaveValue('');
    expect(window.location.search).toBe('');
  });

  it('keeps the range in the URL and describes the filtered list', async () => {
    const user = userEvent.setup();
    renderView();

    expect(screen.getByText(/3 clients · last 30 days/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '7D' }));

    expect(window.location.search).toContain('range=7d');
    expect(screen.getByText(/last 7 days/i)).toBeInTheDocument();
  });
});

describe('ClientAccountsView connections', () => {
  it('shows connected and needs-setup states per platform', () => {
    renderView();

    const alpha = screen.getByRole('row', { name: /alpha brand/i });
    expect(within(alpha).getByText('Connected')).toBeInTheDocument();
    expect(within(alpha).getByText('Needs setup')).toBeInTheDocument();
    expect(within(alpha).getByTitle('Not registered yet')).toBeInTheDocument();

    const gamma = screen.getByRole('row', { name: /gamma silent/i });
    expect(within(gamma).getByTitle('Install not finished')).toBeInTheDocument();
  });

  it('shows a dash when a client has no integration for a platform', () => {
    renderView();

    const beta = screen.getByRole('row', { name: /beta apparel/i });
    // Beta has neither a Shopify nor a Meta integration.
    expect(within(beta).getAllByText('—')).toHaveLength(2);
  });

  it('summarises connections in the client cell for narrow screens', () => {
    renderView();

    const alpha = screen.getByRole('row', { name: /alpha brand/i });
    expect(
      within(alpha).getByText('Shopify connected · Meta needs setup · Updated 3d ago'),
    ).toBeInTheDocument();
  });

  it('prefers a working connection when a client has more than one for a platform', () => {
    mockIntegrations = [
      ...mockIntegrations,
      integration({
        id: 'gamma-shopify-connected',
        clientId: 'client-3',
        platform: 'shopify',
        connectionStatus: 'connected',
      }),
    ];
    renderView();

    const gamma = screen.getByRole('row', { name: /gamma silent/i });
    expect(within(gamma).getByText('Connected')).toBeInTheDocument();
    expect(within(gamma).queryByTitle('Install not finished')).not.toBeInTheDocument();
  });

  it('flags only the client with an open low-stock alert', () => {
    mockStockAlerts = [{
      id: 'stock-1',
      clientId: 'client-2',
      clientName: 'Beta Apparel',
      severity: 'WARNING',
      title: 'Low stock: Field Jacket — Size 101',
      message: '2 left, below the 5-unit threshold',
      metricType: 'inventory',
      metricKey: 'stock_units',
      subjectKey: 'variant-101',
      currentValue: '2',
      thresholdValue: '5',
      valueScale: 0,
      thresholdOperator: 'lt',
      sourceAt: '2026-10-21T06:00:00.000Z',
      createdAt: '2026-10-21T06:00:00.000Z',
      resolvedAt: null,
    }];
    renderView();

    const beta = screen.getByRole('row', { name: /beta apparel/i });
    expect(within(beta).getByText('Low stock')).toBeInTheDocument();

    const alpha = screen.getByRole('row', { name: /alpha brand/i });
    expect(within(alpha).queryByText('Low stock')).not.toBeInTheDocument();
    // The badge is the only addition: the row's own numbers are untouched.
    expect(within(beta).getByText('1.25x')).toBeInTheDocument();
  });

  it('ignores a resolved alert when flagging a card', () => {
    mockStockAlerts = [{
      id: 'stock-old',
      clientId: 'client-2',
      clientName: 'Beta Apparel',
      severity: 'WARNING',
      title: 'Low stock: Field Jacket — Size 101',
      message: '2 left, below the 5-unit threshold',
      metricType: 'inventory',
      metricKey: 'stock_units',
      subjectKey: 'variant-101',
      currentValue: '2',
      thresholdValue: '5',
      valueScale: 0,
      thresholdOperator: 'lt',
      sourceAt: '2026-10-20T06:00:00.000Z',
      createdAt: '2026-10-20T06:00:00.000Z',
      resolvedAt: '2026-10-21T06:00:00.000Z',
    }];
    renderView();

    expect(screen.queryByText('Low stock')).not.toBeInTheDocument();
  });
});
