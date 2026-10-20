import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AlertsView } from './AlertsView';
import { RulesProvider } from '@/context/RulesContext';

const mockHealthItems = [
  {
    client: { id: 'c1', name: 'Alpha Brand', reportingTimezone: 'UTC' },
    summary: {
      clientId: 'c1',
      totals: {
        spend: 1000,
        revenue: 3500,
        mer: 3.5,
        blendedCpa: 22.0,
      },
      previousTotals: {
        spend: 1000,
        revenue: 3400,
        mer: 3.4,
        blendedCpa: 23.0,
      },
    } as any,
    health: {
      status: 'stable' as const,
      reasons: [],
      breaches: { mer: false, cpa: false, merDrop: false },
      merChangePct: 2.9,
      noData: false,
    },
  },
  {
    client: { id: 'c2', name: 'Beta Apparel', reportingTimezone: 'UTC' },
    summary: {
      clientId: 'c2',
      totals: {
        spend: 1200,
        revenue: 1800,
        mer: 1.5,
        blendedCpa: 48.0,
      },
      previousTotals: {
        spend: 1200,
        revenue: 3600,
        mer: 3.0,
        blendedCpa: 24.0,
      },
    } as any,
    health: {
      status: 'bad' as const,
      reasons: [
        'MER 1.5x is below the 2.0x floor',
        'Blended CPA $48.00 is above your $35 ceiling',
      ],
      breaches: { mer: true, cpa: true, merDrop: true },
      merChangePct: -50.0,
      noData: false,
    },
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

describe('AlertsView real health', () => {
  it('no longer shows stock columns or stock values', () => {
    render(
      <RulesProvider>
        <AlertsView />
      </RulesProvider>,
    );

    // Stock runway column header should NOT exist
    expect(screen.queryByRole('columnheader', { name: /stock/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/runway/i)).not.toBeInTheDocument();

    // Table has MER, CPA, Spend, Revenue
    expect(screen.getByRole('columnheader', { name: /mer/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /cpa/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /spend/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /revenue/i })).toBeInTheDocument();
  });

  it('keeps the stock rule control but disables it with a "Coming soon — needs inventory sync" note', () => {
    render(
      <RulesProvider>
        <AlertsView />
      </RulesProvider>,
    );

    expect(screen.getAllByText(/coming soon — needs inventory sync/i).length).toBeGreaterThan(0);
    const stockInput = screen.getByLabelText(/stock warning/i);
    expect(stockInput).toBeDisabled();
  });

  it('impact rules reflect MER floor, CPA ceiling, and MER drop', () => {
    render(
      <RulesProvider>
        <AlertsView />
      </RulesProvider>,
    );

    expect(screen.getByText('MER floor')).toBeInTheDocument();
    expect(screen.getAllByText('CPA ceiling').length).toBeGreaterThan(0);
    expect(screen.getAllByText('MER drop').length).toBeGreaterThan(0);
  });

  it('alert feed does not show fake stock runway alerts', () => {
    render(
      <RulesProvider>
        <AlertsView />
      </RulesProvider>,
    );

    expect(screen.queryByText(/top 3 shopify skus/i)).not.toBeInTheDocument();
  });
});
