import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_CLIENTS, GET_CLIENT_OVERVIEW } from '@/lib/graphql';
import type { Client, ClientOverview, ClientOverviewDay, ClientOverviewTotals } from '@/types';
import { TrendsView } from './TrendsView';

const mockUseQuery = vi.fn();
const mockApolloQuery = vi.fn();
const mockApolloClient = { query: (options: any) => mockApolloQuery(options) };

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: any) => mockUseQuery(query, options),
    useApolloClient: () => mockApolloClient,
  };
});

function emptyTotals(): ClientOverviewTotals {
  return {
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
  };
}

function totalsFromDays(days: ClientOverviewDay[]): ClientOverviewTotals {
  const sum = (pick: (day: ClientOverviewDay) => number) => days.reduce((acc, day) => acc + pick(day), 0);
  const spend = sum((day) => day.spend);
  const revenue = sum((day) => day.revenue);
  const orders = sum((day) => day.orders);
  const metaRevenue = sum((day) => day.metaRevenue);
  const metaConversions = sum((day) => day.metaConversions);
  const impressions = sum((day) => day.impressions);
  const clicks = sum((day) => day.clicks);
  const sessions = days.some((day) => day.sessions !== null) ? sum((day) => day.sessions ?? 0) : null;
  return {
    spend,
    revenue,
    orders,
    metaRevenue,
    metaConversions,
    impressions,
    clicks,
    sessions,
    mer: spend > 0 ? revenue / spend : null,
    blendedCpa: orders > 0 ? spend / orders : null,
    aov: orders > 0 ? revenue / orders : null,
    metaRoas: spend > 0 ? metaRevenue / spend : null,
    ctr: impressions > 0 ? clicks / impressions : null,
    cpm: impressions > 0 ? (spend / impressions) * 1000 : null,
    conversionRate: clicks > 0 ? metaConversions / clicks : null,
  };
}

function makeOverview(
  clientId: string,
  days: ClientOverviewDay[],
  isMock = false,
  previousTotals: ClientOverviewTotals = emptyTotals(),
): ClientOverview {
  return {
    clientId,
    from: '2026-09-20',
    to: '2026-10-19',
    currency: 'USD',
    mixedCurrency: false,
    isMock,
    hasShopify: true,
    hasMeta: true,
    days,
    totals: totalsFromDays(days),
    previousTotals,
    channels: [],
  };
}

const clientA: Client = { id: 'client-a', name: 'Alpha Brand', reportingTimezone: 'UTC' };
const clientB: Client = { id: 'client-b', name: 'Beta Apparel', reportingTimezone: 'UTC' };
const clientC: Client = { id: 'client-c', name: 'Gamma Goods', reportingTimezone: 'UTC' };

const clientADays: ClientOverviewDay[] = [
  {
    date: '2026-10-18',
    spend: 200,
    metaRevenue: 600,
    metaConversions: 10,
    impressions: 5000,
    clicks: 250,
    revenue: 800,
    orders: 16,
    sessions: 400,
  },
  {
    date: '2026-10-19',
    spend: 300,
    metaRevenue: 900,
    metaConversions: 15,
    impressions: 6000,
    clicks: 300,
    revenue: 1200,
    orders: 24,
    sessions: 500,
  },
];

const clientBDays: ClientOverviewDay[] = [
  {
    date: '2026-10-18',
    spend: 100,
    metaRevenue: 200,
    metaConversions: 5,
    impressions: 2000,
    clicks: 100,
    revenue: 400,
    orders: 8,
    sessions: 200,
  },
  {
    date: '2026-10-19',
    spend: 150,
    metaRevenue: 300,
    metaConversions: 6,
    impressions: 3000,
    clicks: 120,
    revenue: 450,
    orders: 9,
    sessions: 300,
  },
];

function mockSingleClientOverview(overview: ClientOverview, clientId = 'client-a') {
  mockUseQuery.mockImplementation((query: unknown, options?: any) => {
    if (query === GET_CLIENTS) {
      return {
        data: { clients: [clientA, clientB] },
        loading: false,
        error: undefined,
      };
    }
    if (query === GET_CLIENT_OVERVIEW && options?.variables?.clientId === clientId) {
      return {
        data: { clientOverview: overview },
        loading: false,
        error: undefined,
      };
    }
    return { data: undefined, loading: false, error: undefined };
  });
}

describe('TrendsView with real client overview data', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/trends');
  });

  it('renders values computed from mocked days for a single client', async () => {
    const user = userEvent.setup();
    mockSingleClientOverview(makeOverview('client-a', clientADays));

    render(<TrendsView />);

    // Switch Scope to Alpha Brand
    const select = screen.getByLabelText('Scope');
    await user.selectOptions(select, 'client-a');

    // Totals for client-a:
    // Spend: 200 + 300 = 500
    // Revenue: 800 + 1200 = 2,000
    // Avg MER = 2000 / 500 = 4.00x
    expect(screen.getByText('Ad spend')).toBeInTheDocument();
    expect(screen.getByText('$500')).toBeInTheDocument();
    expect(screen.getByText('$2,000')).toBeInTheDocument();
    expect(screen.getAllByText('4.00x').length).toBeGreaterThan(0);

    // Table rows check:
    // Day 1 (Oct 18): spend 200, rev 800, MER = 4.00x, Meta ROAS = 3.00x, CPA = 200/16 = $12.50
    expect(screen.getAllByText('Oct 18').length).toBeGreaterThan(0);
    expect(screen.getByText('$200.00')).toBeInTheDocument();
    expect(screen.getAllByText('$800.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('4.00x').length).toBeGreaterThan(0);
    expect(screen.getAllByText('3.00x').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$12.50').length).toBeGreaterThan(0);

    // Day 2 (Oct 19): spend 300, rev 1200, MER = 4.00x, Meta ROAS = 3.00x, CPA = 300/24 = $12.50
    expect(screen.getAllByText('Oct 19').length).toBeGreaterThan(0);
    expect(screen.getByText('$300.00')).toBeInTheDocument();
    expect(screen.getAllByText('$1,200.00').length).toBeGreaterThan(0);

    // Single-client scope links back to the client page.
    expect(screen.getByRole('link', { name: /Open client/ })).toHaveAttribute('href', '/clients/client-a');
  });

  it('"All clients" sums two clients days and derives ratios', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_CLIENTS) {
        return {
          data: { clients: [clientA, clientB] },
          loading: false,
          error: undefined,
        };
      }
      return { data: undefined, loading: false, error: undefined };
    });

    mockApolloQuery.mockImplementation(({ variables }: any) => {
      if (variables.clientId === 'client-a') {
        return Promise.resolve({
          data: { clientOverview: makeOverview('client-a', clientADays) },
        });
      }
      if (variables.clientId === 'client-b') {
        return Promise.resolve({
          data: { clientOverview: makeOverview('client-b', clientBDays) },
        });
      }
      return Promise.reject(new Error('Unknown client'));
    });

    render(<TrendsView />);

    // Scope starts at "all"
    // Wait for portfolio queries to resolve
    await waitFor(() => {
      // Sums across both clients:
      // Spend: (200 + 300) + (100 + 150) = 750
      // Revenue: (800 + 1200) + (400 + 450) = 2850
      // MER: 2850 / 750 = 3.80x
      expect(screen.getByText('$750')).toBeInTheDocument();
      expect(screen.getByText('$2,850')).toBeInTheDocument();
      expect(screen.getByText('3.80x')).toBeInTheDocument();
    });

    // Check Oct 18 aggregated:
    // Spend: 200 + 100 = 300
    // Revenue: 800 + 400 = 1200
    // MER: 1200 / 300 = 4.00x
    // Meta revenue: 600 + 200 = 800 -> Meta ROAS: 800 / 300 = 2.67x
    // Orders: 16 + 8 = 24 -> CPA: 300 / 24 = $12.50
    // Clicks: 250 + 100 = 350
    // Conversions: 10 + 5 = 15
    expect(screen.getByText('$300.00')).toBeInTheDocument();
    expect(screen.getAllByText('2.67x').length).toBeGreaterThan(0);
    expect(screen.getByText('350')).toBeInTheDocument();
    expect(screen.getByText('15')).toBeInTheDocument();

    // Check Oct 19 aggregated:
    // Spend: 300 + 150 = 450
    // Revenue: 1200 + 450 = 1650
    // MER: 1650 / 450 = 3.67x
    // Meta revenue: 900 + 300 = 1200 -> Meta ROAS: 1200 / 450 = 2.67x
    // Orders: 24 + 9 = 33 -> CPA: 450 / 33 = $13.64
    expect(screen.getByText('$450.00')).toBeInTheDocument();
    expect(screen.getAllByText('$1,650.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('3.67x').length).toBeGreaterThan(0);
    expect(screen.getByText('$13.64')).toBeInTheDocument();
  });

  it('sorts the daily table newest first', async () => {
    const user = userEvent.setup();
    mockSingleClientOverview(makeOverview('client-a', clientADays));

    render(<TrendsView />);
    await user.selectOptions(screen.getByLabelText('Scope'), 'client-a');

    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);

    expect(within(rows[0]).getByText('Oct 19')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Oct 18')).toBeInTheDocument();
  });

  it('rounds fractional Meta conversions in the table and summary', async () => {
    const user = userEvent.setup();
    const fractionalDays: ClientOverviewDay[] = [
      { ...clientADays[0], metaConversions: 17.933 },
      { ...clientADays[1], metaConversions: 619.366 },
    ];
    mockSingleClientOverview(makeOverview('client-a', fractionalDays));

    render(<TrendsView />);
    await user.selectOptions(screen.getByLabelText('Scope'), 'client-a');

    expect(screen.getByText('17.9')).toBeInTheDocument();
    expect(screen.getByText('619')).toBeInTheDocument();
    expect(screen.getByText('637')).toBeInTheDocument();
    expect(screen.queryByText('619.366')).not.toBeInTheDocument();
  });

  it('keeps scope and range in the URL', async () => {
    const user = userEvent.setup();
    mockUseQuery.mockImplementation((query: unknown, options?: any) => {
      if (query === GET_CLIENTS) {
        return { data: { clients: [clientA, clientB] }, loading: false, error: undefined };
      }
      if (query === GET_CLIENT_OVERVIEW) {
        const id = options?.variables?.clientId;
        return {
          data: { clientOverview: makeOverview(id, id === 'client-b' ? clientBDays : clientADays) },
          loading: false,
          error: undefined,
        };
      }
      return { data: undefined, loading: false, error: undefined };
    });

    window.history.replaceState({}, '', '/trends?client=client-a&range=7d');
    render(<TrendsView />);

    const select = screen.getByLabelText('Scope');
    expect(select).toHaveValue('client-a');
    expect(screen.getByRole('button', { name: '7D' })).toHaveAttribute('aria-pressed', 'true');

    await user.selectOptions(select, 'client-b');
    expect(window.location.search).toBe('?client=client-b&range=7d');

    await user.click(screen.getByRole('button', { name: '90D' }));
    expect(window.location.search).toBe('?client=client-b&range=90d');

    await user.selectOptions(select, 'all');
    expect(window.location.search).toBe('?range=90d');
  });

  it('lists each client with revenue share and MER in portfolio scope', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_CLIENTS) {
        return { data: { clients: [clientA, clientB] }, loading: false, error: undefined };
      }
      return { data: undefined, loading: false, error: undefined };
    });

    mockApolloQuery.mockImplementation(({ variables }: any) => {
      if (variables.clientId === 'client-a') {
        return Promise.resolve({ data: { clientOverview: makeOverview('client-a', clientADays) } });
      }
      if (variables.clientId === 'client-b') {
        return Promise.resolve({ data: { clientOverview: makeOverview('client-b', clientBDays) } });
      }
      return Promise.reject(new Error('Unknown client'));
    });

    render(<TrendsView />);

    await waitFor(() => expect(screen.getByText('$2,850')).toBeInTheDocument());

    const section = screen.getByRole('heading', { name: 'Clients' }).closest('section');
    expect(section).not.toBeNull();

    const items = within(section!).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Alpha Brand');
    expect(items[0]).toHaveTextContent('$2,000');
    expect(items[1]).toHaveTextContent('Beta Apparel');
    expect(items[1]).toHaveTextContent('$850');

    expect(within(items[0]).getByRole('link', { name: 'Alpha Brand' })).toHaveAttribute(
      'href',
      '/clients/client-a',
    );
    expect(within(section!).getByText(/70% of revenue/)).toHaveTextContent('MER 4.00x');
    expect(within(section!).getByRole('link', { name: 'View all' })).toHaveAttribute(
      'href',
      '/clients',
    );
  });

  it('shows clients without data last in portfolio scope', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_CLIENTS) {
        return { data: { clients: [clientA, clientB, clientC] }, loading: false, error: undefined };
      }
      return { data: undefined, loading: false, error: undefined };
    });

    mockApolloQuery.mockImplementation(({ variables }: any) => {
      if (variables.clientId === 'client-a') {
        return Promise.resolve({ data: { clientOverview: makeOverview('client-a', clientADays) } });
      }
      if (variables.clientId === 'client-b') {
        return Promise.resolve({ data: { clientOverview: makeOverview('client-b', clientBDays) } });
      }
      return Promise.resolve({ data: { clientOverview: makeOverview('client-c', []) } });
    });

    render(<TrendsView />);

    await waitFor(() => expect(screen.getByText('$2,850')).toBeInTheDocument());

    const section = screen.getByRole('heading', { name: 'Clients' }).closest('section');
    const items = within(section!).getAllByRole('listitem');

    expect(items).toHaveLength(3);
    expect(items[2]).toHaveTextContent('Gamma Goods');
    expect(items[2]).toHaveTextContent('No data in this period');
  });

  it('shows deltas against the previous equal-length period', async () => {
    const user = userEvent.setup();
    const previous = {
      ...emptyTotals(),
      spend: 400,
      revenue: 1000,
      orders: 20,
    };
    mockSingleClientOverview(makeOverview('client-a', clientADays, false, previous));

    render(<TrendsView />);
    await user.selectOptions(screen.getByLabelText('Scope'), 'client-a');

    // Spend 500 vs 400, revenue 2000 vs 1000, MER 4.00x vs 2.50x,
    // CPA $12.50 vs $20.00, orders 40 vs 20.
    expect(screen.getByText('25.0%')).toBeInTheDocument();
    expect(screen.getAllByText('100.0%')).toHaveLength(2);
    expect(screen.getByText('60.0%')).toBeInTheDocument();
    expect(screen.getByText('37.5%')).toBeInTheDocument();
  });

  it('renders "—" for MER and CPA when spend or orders are zero', async () => {
    const user = userEvent.setup();

    const zeroSpendDays: ClientOverviewDay[] = [
      {
        date: '2026-10-18',
        spend: 0,
        metaRevenue: 0,
        metaConversions: 0,
        impressions: 0,
        clicks: 0,
        revenue: 500,
        orders: 0,
        sessions: 100,
      },
    ];

    mockSingleClientOverview(makeOverview('client-a', zeroSpendDays));

    render(<TrendsView />);

    const select = screen.getByLabelText('Scope');
    await user.selectOptions(select, 'client-a');

    // Stat strip MER should be "—"
    expect(screen.getByText('MER (blended ROAS)')).toBeInTheDocument();
    const dashes = screen.getAllByText('—');
    expect(dashes.length).toBeGreaterThan(0);

    // In the table row, spend is $0.00, revenue is $500.00, and MER is —
    expect(screen.getAllByText('$0.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0);
  });

  it('displays "Sample data" badge when overview isMock is true', async () => {
    const user = userEvent.setup();

    mockSingleClientOverview(makeOverview('client-a', clientADays, true));

    render(<TrendsView />);

    const select = screen.getByLabelText('Scope');
    await user.selectOptions(select, 'client-a');

    expect(screen.getByText('Sample data')).toBeInTheDocument();
  });

  it('shows an error state when the portfolio query fails', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_CLIENTS) {
        return {
          data: { clients: [clientA] },
          loading: false,
          error: undefined,
        };
      }
      return { data: undefined, loading: false, error: undefined };
    });

    mockApolloQuery.mockRejectedValue(new Error('Failed to load client overview'));

    render(<TrendsView />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Failed to load client overview');
    });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
