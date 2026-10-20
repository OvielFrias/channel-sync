import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_CLIENTS, GET_CLIENT_OVERVIEW } from '@/lib/graphql';
import type { Client, ClientOverview, ClientOverviewDay, ClientOverviewTotals } from '@/types';
import { TrendsView } from './TrendsView';

const mockUseQuery = vi.fn();
const mockApolloQuery = vi.fn();

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: any) => mockUseQuery(query, options),
    useApolloClient: () => ({
      query: (options: any) => mockApolloQuery(options),
    }),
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

function makeOverview(clientId: string, days: ClientOverviewDay[], isMock = false): ClientOverview {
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
    totals: emptyTotals(),
    previousTotals: emptyTotals(),
    channels: [],
  };
}

const clientA: Client = { id: 'client-a', name: 'Alpha Brand', reportingTimezone: 'UTC' };
const clientB: Client = { id: 'client-b', name: 'Beta Apparel', reportingTimezone: 'UTC' };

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

describe('TrendsView with real client overview data', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders values computed from mocked days for a single client', async () => {
    const user = userEvent.setup();

    mockUseQuery.mockImplementation((query: unknown, options?: any) => {
      if (query === GET_CLIENTS) {
        return {
          data: { clients: [clientA, clientB] },
          loading: false,
          error: undefined,
        };
      }
      if (query === GET_CLIENT_OVERVIEW) {
        if (options?.variables?.clientId === 'client-a') {
          return {
            data: { clientOverview: makeOverview('client-a', clientADays) },
            loading: false,
            error: undefined,
          };
        }
      }
      return { data: undefined, loading: false, error: undefined };
    });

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

    mockUseQuery.mockImplementation((query: unknown, options?: any) => {
      if (query === GET_CLIENTS) {
        return {
          data: { clients: [clientA] },
          loading: false,
          error: undefined,
        };
      }
      if (query === GET_CLIENT_OVERVIEW) {
        if (options?.variables?.clientId === 'client-a') {
          return {
            data: { clientOverview: makeOverview('client-a', zeroSpendDays) },
            loading: false,
            error: undefined,
          };
        }
      }
      return { data: undefined, loading: false, error: undefined };
    });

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

    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_CLIENTS) {
        return {
          data: { clients: [clientA] },
          loading: false,
          error: undefined,
        };
      }
      if (query === GET_CLIENT_OVERVIEW) {
        return {
          data: { clientOverview: makeOverview('client-a', clientADays, true) },
          loading: false,
          error: undefined,
        };
      }
      return { data: undefined, loading: false, error: undefined };
    });

    render(<TrendsView />);

    const select = screen.getByLabelText('Scope');
    await user.selectOptions(select, 'client-a');

    expect(screen.getByText('Sample data')).toBeInTheDocument();
  });

  it('shows inline error when portfolio query fails', async () => {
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
  });
});
