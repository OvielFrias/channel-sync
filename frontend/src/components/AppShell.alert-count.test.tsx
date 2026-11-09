import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';
import { RulesProvider } from '@/context/RulesContext';

const mockUseAuth = vi.fn();

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

function authState(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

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
  {
    // A client without data cannot need attention, even if a stale status says otherwise.
    client: { id: '4', name: 'Client 4', reportingTimezone: 'UTC' },
    summary: { clientId: '4', totals: { spend: 0, revenue: 0, orders: 0 } } as any,
    health: { status: 'warn' as const, reasons: ['No data'], breaches: { mer: false, cpa: false, merDrop: false }, merChangePct: null, noData: true },
  },
];

vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({
    items: mockHealthItems,
    stockAlerts: [],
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

function renderShell() {
  return render(
    <RulesProvider>
      <AppShell>
        <div>Main</div>
      </AppShell>
    </RulesProvider>,
  );
}

describe('AppShell alert count and developer nav', () => {
  beforeEach(() => {
    mockUseAuth.mockReturnValue(authState());
    window.history.replaceState({}, '', '/');
  });

  it('sidebar alert count is the number of clients that need attention or a warning', () => {
    renderShell();

    const sidebar = screen.getByTestId('desktop-sidebar');
    const alertsLink = within(sidebar).getByRole('link', { name: /alerts/i });

    // 1 bad + 1 warn; the no-data client is excluded.
    expect(within(alertsLink).getByText('2')).toBeInTheDocument();
  });

  it('shows the Developer nav item to admins', () => {
    renderShell();

    const sidebar = screen.getByTestId('desktop-sidebar');
    expect(within(sidebar).getByRole('link', { name: 'Developer' })).toHaveAttribute(
      'href',
      '/developer',
    );
  });

  it('hides the Developer nav item from non-admins on desktop and mobile', async () => {
    mockUseAuth.mockReturnValue(
      authState({ isAdmin: false, user: { id: '2', email: 'user@example.com', role: 'USER' } }),
    );
    const user = userEvent.setup();
    renderShell();

    const sidebar = screen.getByTestId('desktop-sidebar');
    expect(within(sidebar).queryByRole('link', { name: 'Developer' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /more/i }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).queryByRole('link', { name: 'Developer' })).not.toBeInTheDocument();
    expect(within(sheet).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  });
});
