import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BusinessHealthSignal } from '@/lib/business-health';
import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewSummary, ClientOverviewTotals, Notification, ThresholdRules } from '@/types';
import { OverviewView } from './OverviewView';

const rules: ThresholdRules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };
let mockItems: ClientHealthItem[] = [];
let mockStockAlerts: Notification[] = [];
let mockBusinessSignals = new Map<string, BusinessHealthSignal>();

vi.mock('@/context/OrganizationContext', () => ({ useOrganization: () => ({ organizationId: 'org-a', loading: false }) }));
vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({ loading: false, data: { clientsBusinessHealthSignals: [...mockBusinessSignals.values()] } }),
}));
vi.mock('@/context/RulesContext', () => ({ useRules: () => ({ rules }) }));
vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({ items: mockItems, stockAlerts: mockStockAlerts, loading: false, error: undefined }),
}));
// The sidebar panels ask for connection health; these tests are about the investigation queue.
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
    hasShopify: true, hasMeta: true, lastDataAt: new Date().toISOString(),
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

function queue() {
  return within(screen.getByRole('list', { name: 'Investigation priority' }));
}

function queueHeading() {
  return screen.getByRole('heading', { name: /investigate next/i });
}

beforeEach(() => {
  mockStockAlerts = [];
  mockBusinessSignals = new Map();
  mockItems = [
    item('c1', 'Alpha Brand'),
    item('c2', 'Beta Apparel', { mer: 1.6 }),
  ];
});

describe('OverviewView stock alerts', () => {
  it('lists only rule breakers when nothing is low on stock', () => {
    render(<OverviewView />);

    const list = queue();
    expect(list.getByText('Beta Apparel')).toBeInTheDocument();
    expect(list.queryByText('Alpha Brand')).not.toBeInTheDocument();
    expect(list.queryByText(/^Low stock: /)).not.toBeInTheDocument();
  });

  it('flags a client whose stock is low even when its numbers are on track', () => {
    mockStockAlerts = [stockAlert('c1', 'Alpha Brand')];
    render(<OverviewView />);

    const list = queue();
    expect(list.getByRole('link', { name: 'Alpha Brand' })).toHaveAttribute('href', '/alerts?range=30d');
    expect(list.getByText('Low stock')).toBeInTheDocument();
    expect(list.getByText('Low stock: Field Jacket — Size 101')).toBeInTheDocument();
    // The rule breach still ranks first; the stock-only client follows it.
    const names = list.getAllByRole('link', { name: /^(Alpha Brand|Beta Apparel)$/ }).map((link) => link.textContent);
    expect(names).toEqual(['Beta Apparel', 'Alpha Brand']);
  });

  it('shows the stock warning on a client that also breaks a rule', () => {
    mockStockAlerts = [stockAlert('c2', 'Beta Apparel')];
    render(<OverviewView />);

    const list = queue();
    expect(list.getByText('MER 1.60x vs 2.00x floor')).toBeInTheDocument();
    expect(list.getByText('Low stock: Field Jacket — Size 101')).toBeInTheDocument();
    expect(list.getByRole('link', { name: 'Beta Apparel' }).getAttribute('href')).toContain('investigate=mer');
    expect(list.queryByText('Alpha Brand')).not.toBeInTheDocument();
  });

  it('counts the stock alerting client in the queue heading', () => {
    mockStockAlerts = [stockAlert('c1', 'Alpha Brand')];
    render(<OverviewView />);

    expect(queueHeading()).toHaveTextContent('Investigate next · 2');
  });

  it('ignores a resolved alert', () => {
    mockStockAlerts = [{ ...stockAlert('c1', 'Alpha Brand'), resolvedAt: '2026-10-27T03:00:00.000Z' }];
    render(<OverviewView />);

    const list = queue();
    expect(list.queryByText('Alpha Brand')).not.toBeInTheDocument();
    expect(list.queryByText(/^Low stock: /)).not.toBeInTheDocument();
  });
});


it('shows both Business Health reasons and links directly to the tab', () => {
  mockBusinessSignals.set('c1', {
    clientId: 'c1', computedAt: new Date().toISOString(), runwayStatus: 'OK', breakEvenStatus: 'OK',
    belowBreakEven: true, isEstimate: true, lowRunwayCount: 2,
  });
  render(<OverviewView />);

  const list = queue();
  expect(list.getByText('Meta ROAS is below break-even ROAS (estimate).')).toBeInTheDocument();
  expect(list.getByText('Stock runs out before reorder for 2 variants.')).toBeInTheDocument();
  expect(list.getByRole('link', { name: 'Alpha Brand' })).toHaveAttribute('href', '/clients/c1?range=30d&tab=business-health');
});

it('shows unavailable and stale Business Health checks instead of the all-clear', () => {
  mockItems = [item('c1', 'Alpha Brand')];
  const computedAt = '2026-11-17T02:00:00.000Z';
  mockBusinessSignals.set('c1', {
    clientId: 'c1', computedAt, runwayStatus: 'UNAVAILABLE', breakEvenStatus: 'STALE',
    belowBreakEven: false, isEstimate: false, lowRunwayCount: 0,
  });
  render(<OverviewView />);

  const list = queue();
  expect(list.getByText(/Stock runway unavailable/)).toBeInTheDocument();
  expect(list.getByText(/Break-even ROAS comparison is stale/)).toHaveTextContent(new Date(computedAt).toLocaleString());
  expect(screen.queryByText(/All clients are on track/)).not.toBeInTheDocument();
});
