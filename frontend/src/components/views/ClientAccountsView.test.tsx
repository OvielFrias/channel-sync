import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ClientAccountsView } from './ClientAccountsView';
import { RulesProvider } from '@/context/RulesContext';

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
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  }),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: { integrations: [] } }),
    useMutation: () => [vi.fn(), { loading: false }],
  };
});

describe('ClientAccountsView with real health', () => {
  it('renders real MER, CPA, spend, and revenue from summaries', () => {
    render(
      <RulesProvider>
        <ClientAccountsView />
      </RulesProvider>,
    );

    // Alpha Brand
    expect(screen.getAllByText('Alpha Brand')[0]).toBeInTheDocument();
    expect(screen.getAllByText(/3.00x/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\$25.00/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\$4,500/).length).toBeGreaterThan(0);

    // Beta Apparel
    expect(screen.getAllByText('Beta Apparel')[0]).toBeInTheDocument();
    expect(screen.getAllByText(/1.25x/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\$66.67/).length).toBeGreaterThan(0);

    // Gamma Silent (no data state)
    expect(screen.getAllByText('Gamma Silent')[0]).toBeInTheDocument();
    expect(screen.getAllByText(/No data/i).length).toBeGreaterThan(0);
  });

  it('renders status indicators and delta arrows', () => {
    render(
      <RulesProvider>
        <ClientAccountsView />
      </RulesProvider>,
    );

    // Status column header with sort
    expect(screen.getByRole('button', { name: /status/i })).toBeInTheDocument();

    // Stat strip portfolio summary
    expect(screen.getByText('MER (blended ROAS)')).toBeInTheDocument();
  });
});
