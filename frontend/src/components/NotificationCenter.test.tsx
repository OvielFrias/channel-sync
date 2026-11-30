import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCenter } from './NotificationCenter';
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ isLoggedIn: true }),
}));

const apolloState = vi.hoisted(() => ({
  data: {
    notifications: { edges: [] },
    notificationUnreadCount: 0,
  } as { notifications: { edges: { node: import('@/types').Notification }[] }; notificationUnreadCount: number },
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  variables: undefined as Record<string, unknown> | undefined,
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (_query: unknown, options?: { variables?: Record<string, unknown> }) => {
    apolloState.variables = options?.variables;
    return { data: apolloState.data, loading: false, error: undefined };
  },
  useMutation: (mutation: unknown) => [String(mutation).includes('MarkAll') ? apolloState.markAllRead : apolloState.markRead],
}));

describe('NotificationCenter', () => {
  beforeEach(() => {
    apolloState.data = { notifications: { edges: [] }, notificationUnreadCount: 0 };
    apolloState.markRead.mockReset();
    apolloState.markAllRead.mockReset();
    apolloState.variables = undefined;
  });

  it('shows an empty state and links to the Alerts page when nothing is breached', async () => {
    const user = userEvent.setup();
    render(<NotificationCenter />);

    await user.click(screen.getByRole('button', { name: 'Notifications' }));

    expect(screen.getByText('Nothing needs attention.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View all alerts' })).toHaveAttribute(
      'href',
      '/alerts',
    );
  });

  it('lists persisted notifications and marks an unread item read when opened', async () => {
    apolloState.data = {
      notifications: {
        edges: [{
          node: {
            id: 'n1',
            clientId: 'c1',
            clientName: 'Beta Apparel',
            severity: 'WARNING',
            title: 'MER below floor',
            message: '1.70x vs 2.0x floor',
            metricType: 'mer',
            metricKey: 'mer',
            subjectKey: null,
            currentValue: null,
            previousValue: null,
            thresholdValue: null,
            valueScale: 1,
            currency: 'USD',
            thresholdOperator: 'lt',
            sourceAt: '2026-11-13T00:00:00Z',
            createdAt: '2026-11-13T00:00:00Z',
            resolvedAt: null,
            read: false,
            readAt: null,
            dismissed: false,
            destination: { clientId: 'c1', path: '/clients/c1' },
          },
        }],
      },
      notificationUnreadCount: 1,
    };
    const user = userEvent.setup();
    render(<NotificationCenter />);

    const bell = screen.getByRole('button', { name: 'Notifications, 1 unread' });
    await user.click(bell);

    expect(screen.getByText('MER below floor')).toBeInTheDocument();
    const alertLink = screen.getByRole('link', { name: /Beta Apparel/ });
    expect(alertLink).toHaveTextContent('1.70x vs 2.0x floor');
    expect(alertLink).toHaveAttribute('href', '/clients/c1');

    await user.click(alertLink);
    expect(apolloState.markRead).toHaveBeenCalledTimes(1);
    expect(apolloState.markRead).toHaveBeenCalledWith({ variables: { id: 'n1', read: true } });
  });

  it('filters by severity and unread state', async () => {
    const user = userEvent.setup();
    render(<NotificationCenter />);

    await user.click(screen.getByRole('button', { name: 'Notifications' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter notification severity' }), 'CRITICAL');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter notification read state' }), 'UNREAD');

    expect(apolloState.variables).toMatchObject({
      filter: { includeDismissed: false, severity: ['CRITICAL'], read: false },
    });
    expect(screen.getByText('No notifications match these filters.')).toBeInTheDocument();
  });

  it('closes with Escape and returns keyboard focus to the bell', async () => {
    const user = userEvent.setup();
    render(<NotificationCenter />);
    const bell = screen.getByRole('button', { name: 'Notifications' });
    await user.click(bell);
    await user.tab();
    expect(screen.getByRole('combobox', { name: 'Filter notification severity' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Notifications' })).not.toBeInTheDocument();
    expect(bell).toHaveFocus();
  });
});
