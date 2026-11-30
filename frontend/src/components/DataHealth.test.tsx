import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewSummary, Integration } from '@/types';
import { DataHealth } from './DataHealth';

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown) => mockUseQuery(query),
  };
});

const NOW = new Date('2026-10-21T12:00:00Z');

let mockIntegrations: Integration[] = [];
let queryLoading = false;
let queryError: Error | null = null;

function integration(overrides: Partial<Integration>): Integration {
  return {
    id: 'int-1',
    clientId: 'c1',
    platform: 'shopify',
    sourceAccountId: 'shop.myshopify.com',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
    ...overrides,
  };
}

function makeItem(
  overrides: {
    id?: string;
    name?: string;
    hasShopify?: boolean;
    hasMeta?: boolean;
    lastDataAt?: string | null;
  } = {},
): ClientHealthItem {
  const id = overrides.id ?? 'c1';
  const summary: ClientOverviewSummary = {
    clientId: id,
    currency: 'USD',
    mixedCurrency: false,
    isMock: false,
    hasShopify: overrides.hasShopify ?? true,
    hasMeta: overrides.hasMeta ?? true,
    lastDataAt:
      overrides.lastDataAt === undefined
        ? new Date(NOW.getTime() - 3_600_000).toISOString()
        : overrides.lastDataAt,
    totals: {
      spend: 1000,
      revenue: 3000,
      orders: 30,
      metaRevenue: 1000,
      metaConversions: 20,
      impressions: 10_000,
      clicks: 500,
      sessions: null,
      mer: 3,
      blendedCpa: 50,
      aov: 100,
      metaRoas: 3,
      ctr: 5,
      cpm: 10,
      conversionRate: 2,
    },
    previousTotals: {
      spend: 1000,
      revenue: 3000,
      orders: 30,
      metaRevenue: 1000,
      metaConversions: 20,
      impressions: 10_000,
      clicks: 500,
      sessions: null,
      mer: 3,
      blendedCpa: 50,
      aov: 100,
      metaRoas: 3,
      ctr: 5,
      cpm: 10,
      conversionRate: 2,
    },
  };

  return {
    client: { id, name: overrides.name ?? `Client ${id}`, reportingTimezone: 'UTC' },
    summary,
    health: {
      status: 'stable',
      reasons: [],
      breaches: { mer: false, cpa: false, merDrop: false },
      merChangePct: null,
      noData: false,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mockIntegrations = [];
  queryLoading = false;
  queryError = null;
  mockUseQuery.mockImplementation(() => ({
    data: queryError ? undefined : { allIntegrations: mockIntegrations },
    loading: queryLoading,
    error: queryError,
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('DataHealth', () => {
  it('reports unfinished installs and unregistered accounts', () => {
    mockIntegrations = [
      integration({
        id: 'int-meta',
        clientId: 'c1',
        platform: 'meta_ads',
        connectionStatus: 'not_registered',
      }),
      integration({ id: 'int-shopify', clientId: 'c2', connectionStatus: 'awaiting_install' }),
    ];

    render(
      <DataHealth
        items={[makeItem({ id: 'c1', name: 'Alpha Brand' }), makeItem({ id: 'c2', name: 'Beta Apparel' })]}
      />,
    );

    expect(screen.getByText('Meta ad account not registered')).toBeInTheDocument();
    expect(screen.getByText('Shopify install not finished')).toBeInTheDocument();
    expect(screen.getByText('Alpha Brand')).toBeInTheDocument();
    expect(screen.getByText('Beta Apparel')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('folds several problems for one client into a single row', () => {
    mockIntegrations = [
      integration({ id: 'int-meta', clientId: 'c1', platform: 'meta_ads', connectionStatus: 'not_registered' }),
      integration({ id: 'int-shopify', clientId: 'c1', connectionStatus: 'awaiting_install' }),
    ];

    render(<DataHealth items={[makeItem({ id: 'c1', name: 'Alpha Brand' })]} />);

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(
      screen.getByText('Meta ad account not registered · Shopify install not finished'),
    ).toBeInTheDocument();
  });

  it('reports clients whose data stopped syncing', () => {
    render(
      <DataHealth
        items={[
          makeItem({
            lastDataAt: new Date(NOW.getTime() - 4 * 24 * 3_600_000).toISOString(),
          }),
        ]}
      />,
    );

    expect(screen.getByText('No new data for 4d')).toBeInTheDocument();
  });

  it('reports a missing Shopify connection when the client has no integration for it', () => {
    render(
      <DataHealth
        items={[makeItem({ hasShopify: false })]}
      />,
    );

    expect(
      screen.getByText('No Shopify store — revenue and MER are missing'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('No Meta ad account — spend, MER and CPA are missing'),
    ).not.toBeInTheDocument();
  });

  it('shows an all-clear line when every connection is connected and fresh', () => {
    mockIntegrations = [
      integration({ id: 'int-shopify' }),
      integration({ id: 'int-meta', platform: 'meta_ads', sourceAccountId: 'act_1' }),
    ];

    render(<DataHealth items={[makeItem()]} />);

    const line = screen.getByText(/All connections are syncing\./);
    expect(line).toHaveTextContent('Last update 1h ago.');
    expect(screen.getByRole('link', { name: 'Connections' })).toHaveAttribute('href', '/settings/connections');
  });

  it('caps the list at five rows and links to the rest', () => {
    const items = Array.from({ length: 7 }, (_, i) =>
      makeItem({
        id: `c${i + 1}`,
        lastDataAt: new Date(NOW.getTime() - 3 * 24 * 3_600_000).toISOString(),
      }),
    );

    render(<DataHealth items={items} />);

    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('2 more')).toBeInTheDocument();
    expect(screen.queryByText('7 more')).not.toBeInTheDocument();
  });
});
