import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_CLIENTS, GET_INTEGRATIONS, GET_METRICS } from '@/lib/graphql';
import type { Client, Integration } from '@/types';
import { MetricsExplorerView } from './MetricsExplorerView';

const mockUseQuery = vi.fn();
let integrations: Integration[] = [];

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { skip?: boolean }) => mockUseQuery(query, options),
  };
});

const client: Client = { id: 'client-1', name: 'Acme', reportingTimezone: 'UTC' };

function integration(overrides: Partial<Integration>): Integration {
  return {
    id: 'int-1',
    clientId: 'client-1',
    platform: 'shopify',
    sourceAccountId: 'acme.myshopify.com',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  integrations = [integration({})];
  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean }) => {
    if (options?.skip) return { data: undefined, loading: false, error: undefined, refetch: vi.fn() };
    if (query === GET_CLIENTS) {
      return { data: { clients: [client] }, loading: false, error: undefined };
    }
    if (query === GET_INTEGRATIONS) {
      return { data: { integrations }, loading: false, error: undefined };
    }
    if (query === GET_METRICS) {
      return { data: { metrics: [] }, loading: false, error: undefined, refetch: vi.fn() };
    }
    return { data: undefined, loading: false, error: undefined };
  });
});

describe('MetricsExplorerView metric keys', () => {
  it('defaults a Shopify integration to its first valid metric key', () => {
    render(<MetricsExplorerView />);

    const metricKey = screen.getByLabelText('Metric key') as HTMLSelectElement;
    expect(metricKey.value).toBe('order_revenue');
    expect(screen.getByRole('option', { name: /order_revenue/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /ad_spend/ })).not.toBeInTheDocument();
  });

  it('offers only Meta metrics for a Meta integration', () => {
    integrations = [
      integration({
        id: 'int-meta',
        platform: 'meta_ads',
        sourceAccountId: 'act_123',
      }),
    ];

    render(<MetricsExplorerView />);

    const metricKey = screen.getByLabelText('Metric key') as HTMLSelectElement;
    expect(metricKey.value).toBe('ad_spend');
    expect(screen.getByRole('option', { name: /ad_spend/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /order_revenue/ })).not.toBeInTheDocument();
  });

  it('resets the metric key when the integration changes platform', async () => {
    integrations = [
      integration({ id: 'int-shopify', platform: 'shopify', sourceAccountId: 'acme.myshopify.com' }),
      integration({ id: 'int-meta', platform: 'meta_ads', sourceAccountId: 'act_123' }),
    ];
    const user = userEvent.setup();

    render(<MetricsExplorerView />);
    const metricKey = screen.getByLabelText('Metric key') as HTMLSelectElement;
    expect(metricKey.value).toBe('order_revenue');

    await user.selectOptions(screen.getByLabelText('Integration'), 'int-meta');

    expect(metricKey.value).toBe('ad_spend');
    expect(screen.getByRole('option', { name: /ad_spend/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /order_revenue/ })).not.toBeInTheDocument();
  });
});
