import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCenter } from './NotificationCenter';
import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewTotals } from '@/types';

const rulesState = vi.hoisted(() => ({
  rules: { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 },
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ isLoggedIn: true }),
}));

vi.mock('@/context/RulesContext', () => ({
  useRules: () => rulesState,
}));

let mockItems: ClientHealthItem[] = [];

vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({ items: mockItems, stockAlerts: [] }),
}));

function makeTotals(overrides: Partial<ClientOverviewTotals> = {}): ClientOverviewTotals {
  return {
    spend: 1000,
    revenue: 3000,
    orders: 50,
    metaRevenue: 2500,
    metaConversions: 40,
    impressions: 10000,
    clicks: 500,
    sessions: 600,
    mer: 3,
    blendedCpa: 20,
    aov: 60,
    metaRoas: 2.5,
    ctr: 5,
    cpm: 100,
    conversionRate: 0.08,
    ...overrides,
  };
}

function makeItem(
  id: string,
  name: string,
  current: Partial<ClientOverviewTotals> = {},
  previous: Partial<ClientOverviewTotals> = {},
): ClientHealthItem {
  const summary = {
    clientId: id,
    currency: 'USD',
    mixedCurrency: false,
    isMock: false,
    hasShopify: true,
    hasMeta: true,
    lastDataAt: new Date().toISOString(),
    totals: makeTotals(current),
    previousTotals: makeTotals(previous),
  };
  return {
    client: { id, name, reportingTimezone: 'UTC' },
    summary,
    health: evaluateHealth(summary, rulesState.rules),
  };
}

describe('NotificationCenter', () => {
  beforeEach(() => {
    mockItems = [];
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

  it('lists the derived breach with the value, threshold and a client link', async () => {
    mockItems = [
      makeItem(
        'c1',
        'Beta Apparel',
        { revenue: 1700, mer: 1.7 },
        { revenue: 1700, mer: 1.7 },
      ),
    ];
    const user = userEvent.setup();
    render(<NotificationCenter />);

    const bell = screen.getByRole('button', { name: 'Notifications, 1 unread' });
    await user.click(bell);

    expect(screen.getByText('MER below floor')).toBeInTheDocument();
    const alertLink = screen.getByRole('link', { name: /Beta Apparel/ });
    expect(alertLink).toHaveTextContent('1.70x vs 2.0x floor');
    expect(alertLink).toHaveAttribute('href', '/clients/c1');

    await user.click(screen.getByRole('button', { name: /Mark all read/i }));
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
  });
});
