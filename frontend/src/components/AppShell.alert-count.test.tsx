import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';
import { RulesProvider } from '@/context/RulesContext';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', email: 'admin@example.com', role: 'ADMIN' },
    loading: false,
    error: null,
    isAdmin: true,
    isLoggedIn: true,
    login: vi.fn(),
    signup: vi.fn(),
    loginDemo: vi.fn(),
    logout: vi.fn(),
    refetchUser: vi.fn(),
  }),
}));

const mockHealthItems = [
  {
    client: { id: '1', name: 'Client 1', reportingTimezone: 'UTC' },
    summary: { clientId: '1', totals: { spend: 100, revenue: 300, orders: 5 } } as any,
    health: { status: 'stable' as const, reasons: [], breaches: { mer: false, cpa: false, merDrop: false }, merChangePct: null, noData: false },
  },
  {
    client: { id: '2', name: 'Client 2', reportingTimezone: 'UTC' },
    summary: { clientId: '2', totals: { spend: 200, revenue: 100, orders: 1 } } as any,
    health: { status: 'bad' as const, reasons: ['MER low'], breaches: { mer: true, cpa: false, merDrop: false }, merChangePct: null, noData: false },
  },
  {
    client: { id: '3', name: 'Client 3', reportingTimezone: 'UTC' },
    summary: { clientId: '3', totals: { spend: 150, revenue: 200, orders: 2 } } as any,
    health: { status: 'warn' as const, reasons: ['MER down'], breaches: { mer: false, cpa: false, merDrop: true }, merChangePct: -30, noData: false },
  },
];

vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({
    items: mockHealthItems,
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  }),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: { allIntegrations: [] } }),
    useMutation: () => [vi.fn(), { loading: false }],
  };
});

vi.mock('@/components/NotificationCenter', () => ({
  NotificationCenter: () => null,
}));

describe('AppShell alert count', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('sidebar alert count equals number of non-stable clients', () => {
    render(
      <RulesProvider>
        <AppShell>
          <div>Main</div>
        </AppShell>
      </RulesProvider>,
    );

    const sidebar = screen.getByTestId('desktop-sidebar');
    const alertsLink = within(sidebar).getByRole('link', { name: /alerts/i });

    // 2 non-stable clients (1 bad, 1 warn)
    expect(within(alertsLink).getByText('2')).toBeInTheDocument();
  });
});
