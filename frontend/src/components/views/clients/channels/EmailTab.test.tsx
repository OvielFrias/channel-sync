import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_CLIENT_EMAIL_PERFORMANCE } from '@/lib/graphql';
import type { EmailPerformance } from '@/types';
import { EmailTab } from './EmailTab';

const mockUseQuery = vi.fn();

vi.mock('@/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return { ...actual, useQuery: (query: unknown, options?: unknown) => mockUseQuery(query, options) };
});

function performance(overrides: Partial<EmailPerformance> = {}): EmailPerformance {
  return {
    integrationId: 'int-klaviyo',
    platform: 'klaviyo',
    accountName: 'Brand A Email',
    currency: 'USD',
    from: '2026-09-27',
    to: '2026-10-26',
    revenue: '1520.5',
    orders: '31',
    lastSyncedAt: '2026-10-27T02:01:00Z',
    campaigns: [
      { id: 'C1', name: 'October Sale', revenue: '900', orders: '18' },
      { id: 'C2', name: null, revenue: '0', orders: '0' },
    ],
    automations: [
      { id: 'F1', name: 'Welcome', revenue: '500.5', orders: '10' },
      { id: 'F2', name: 'Abandoned Cart', revenue: '120', orders: '3' },
    ],
    ...overrides,
  };
}

let accounts: EmailPerformance[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  accounts = [performance()];
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_CLIENT_EMAIL_PERFORMANCE) return { data: { clientEmailPerformance: accounts }, loading: false, error: undefined };
    throw new Error('Unexpected query');
  });
});

describe('EmailTab', () => {
  it('shows 30-day totals and campaign and automation tables in the order the server sorted them', () => {
    render(<EmailTab clientId="client-1" />);
    expect(mockUseQuery).toHaveBeenCalledWith(GET_CLIENT_EMAIL_PERFORMANCE, { variables: { clientId: 'client-1' } });
    expect(screen.getByRole('heading', { name: 'Klaviyo · Brand A Email' })).toBeInTheDocument();
    expect(screen.getByText('Email revenue (30 days)')).toBeInTheDocument();
    expect(screen.getByText('$1,520.50')).toBeInTheDocument();
    expect(screen.getByText('31')).toBeInTheDocument();

    const [campaigns, automations] = screen.getAllByRole('table');
    const campaignRows = within(campaigns).getAllByRole('row').slice(1);
    expect(campaignRows.map((row) => row.textContent)).toEqual(['October Sale$900.0018', 'C2$0.000']);
    expect(screen.getByRole('heading', { name: 'Automations (flows)' })).toBeInTheDocument();
    const automationRows = within(automations).getAllByRole('row').slice(1);
    expect(automationRows.map((row) => row.textContent)).toEqual(['Welcome$500.5010', 'Abandoned Cart$120.003']);
  });

  it('shows each account, its own currency, and an unsynced account without numbers', () => {
    accounts = [
      performance({ integrationId: 'int-omni', platform: 'omnisend', accountName: 'Omni Brand', currency: 'EUR',
        revenue: '12.34', orders: '1', campaigns: [], automations: [{ id: 'oa1', name: 'Welcome series', revenue: '12.34', orders: '1' }] }),
      performance({ integrationId: 'int-new', accountName: 'New Brand', revenue: null, orders: null, lastSyncedAt: null, campaigns: [], automations: [] }),
    ];
    render(<EmailTab clientId="client-1" />);
    expect(screen.getByRole('heading', { name: 'Omnisend · Omni Brand' })).toBeInTheDocument();
    expect(screen.getAllByText('€12.34').length).toBe(2);
    expect(screen.getByText('No email campaigns in this window.')).toBeInTheDocument();
    expect(screen.getByText(/counts each order on the day its email was sent/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Klaviyo · New Brand' })).toBeInTheDocument();
    expect(screen.getByText(/Not synced yet/)).toBeInTheDocument();
  });

  it('shows a load error', () => {
    mockUseQuery.mockReturnValue({ data: undefined, loading: false, error: new Error('Network down') });
    render(<EmailTab clientId="client-1" />);
    expect(screen.getByText(/Could not load email performance: Network down/)).toBeInTheDocument();
  });

  it('says no account is connected when the server returns none', () => {
    accounts = [];
    render(<EmailTab clientId="client-1" />);
    expect(screen.getByText(/No Klaviyo or Omnisend account is connected to this client/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
