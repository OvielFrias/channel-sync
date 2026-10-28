import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewSummary, ClientOverviewTotals, Notification, ThresholdRules } from '@/types';
import { OverviewView } from './OverviewView';

const rules: ThresholdRules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };
let mockItems: ClientHealthItem[] = [];
let mockStockAlerts: Notification[] = [];

vi.mock('@/context/RulesContext', () => ({ useRules: () => ({ rules }) }));
vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({ items: mockItems, stockAlerts: mockStockAlerts, loading: false, error: undefined }),
}));
// The sidebar panels ask for connection health; these tests are about the attention list.
vi.mock('@/components/DataHealth', () => ({ DataHealth: () => null }));
vi.mock('@/components/PortfolioMix', () => ({ PortfolioMix: () => null }));

function totals(overrides: Partial<ClientOverviewTotals> = {}): ClientOverviewTotals {
  return {
    spend: 1000, revenue: 3000, orders: 50, metaRevenue: 2500, metaConversions: 40,
    impressions: 10000, clicks: 500, sessions: 600, mer: 3, blendedCpa: 20, aov: 60,
    metaRoas: 2.5, ctr: 5, cpm: 100, conversionRate: 0.08, ...overrides,
  };
}

function item(id: string, name: string, current: Partial<ClientOverviewTotals> = {}): ClientHealthItem {
  const summary: ClientOverviewSummary = {
    clientId: id, currency: 'USD', mixedCurrency: false, isMock: false,
    hasShopify: true, hasMeta: true, lastDataAt: '2026-10-27T09:00:00Z',
    totals: totals(current), previousTotals: totals(),
  };
  return {
    client: { id, name, reportingTimezone: 'UTC', openAlertCount: 0 },
    summary,
    health: evaluateHealth(summary, rules),
  };
}

function stockAlert(clientId: string, clientName: string): Notification {
  return {
    id: `stock-${clientId}`,
    clientId,
    clientName,
    severity: 'WARNING',
    title: 'Low stock: Field Jacket — Size 101',
    message: '2 left, below the 5-unit threshold',
    metricType: 'inventory',
    metricKey: 'stock_units',
    subjectKey: 'variant-101',
    currentValue: '2',
    thresholdValue: '5',
    valueScale: 0,
    thresholdOperator: 'lt',
    sourceAt: '2026-10-27T02:00:00.000Z',
    createdAt: '2026-10-27T02:00:00.000Z',
    resolvedAt: null,
  };
}

function attentionList() {
  const heading = screen.getByRole('heading', { name: /needs attention/i });
  return within(heading.closest('section')!);
}

beforeEach(() => {
  mockStockAlerts = [];
  mockItems = [
    item('c1', 'Alpha Brand'),
    item('c2', 'Beta Apparel', { mer: 1.6 }),
  ];
});

describe('OverviewView stock alerts', () => {
  it('lists only rule breakers when nothing is low on stock', () => {
    render(<OverviewView />);

    const list = attentionList();
    expect(list.getByText('Beta Apparel')).toBeInTheDocument();
    expect(list.queryByText('Alpha Brand')).not.toBeInTheDocument();
    expect(list.queryByText(/^Low stock: /)).not.toBeInTheDocument();
  });

  it('flags a client whose stock is low even when its numbers are on track', () => {
    mockStockAlerts = [stockAlert('c1', 'Alpha Brand')];
    render(<OverviewView />);

    const list = attentionList();
    expect(list.getByText('Alpha Brand')).toBeInTheDocument();
    expect(list.getByText('Low stock: Field Jacket — Size 101')).toBeInTheDocument();
    // Still only one entry per client, alongside the client that breaks a rule.
    expect(list.getByText('Beta Apparel')).toBeInTheDocument();
  });

  it('counts the stock alerting client in the attention badge', () => {
    mockStockAlerts = [stockAlert('c1', 'Alpha Brand')];
    render(<OverviewView />);

    const heading = screen.getByRole('heading', { name: /needs attention/i });
    expect(within(heading).getByText('2')).toBeInTheDocument();
  });

  it('ignores a resolved alert', () => {
    mockStockAlerts = [{ ...stockAlert('c1', 'Alpha Brand'), resolvedAt: '2026-10-27T03:00:00.000Z' }];
    render(<OverviewView />);

    const list = attentionList();
    expect(list.queryByText('Alpha Brand')).not.toBeInTheDocument();
    expect(list.queryByText(/^Low stock: /)).not.toBeInTheDocument();
  });
});
