import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertsView } from './AlertsView';
import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewTotals, Notification } from '@/types';

const rulesState = vi.hoisted(() => ({
  rules: { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 },
  setRules: vi.fn(),
  saveState: undefined as 'idle' | 'saving' | 'saved' | 'error' | undefined,
  canEdit: true as boolean | undefined,
}));

// Covered by OpenDataRequests.test.tsx; it needs Apollo, which this page test does not provide.
vi.mock('@/components/OpenDataRequests', () => ({ OpenDataRequests: () => null }));
vi.mock('@/context/RulesContext', () => ({
  useRules: () => rulesState,
}));

let mockItems: ClientHealthItem[] = [];
let mockStockAlerts: Notification[] = [];

vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({
    items: mockItems,
    stockAlerts: mockStockAlerts,
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  }),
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
  lastDataAt: string | null = new Date().toISOString(),
): ClientHealthItem {
  const summary = {
    clientId: id,
    currency: 'USD',
    mixedCurrency: false,
    isMock: false,
    hasShopify: true,
    hasMeta: true,
    lastDataAt,
    totals: makeTotals(current),
    previousTotals: makeTotals(previous),
  };
  return {
    client: { id, name, reportingTimezone: 'UTC' },
    summary,
    health: evaluateHealth(summary, rulesState.rules),
  };
}

function defaultItems(): ClientHealthItem[] {
  return [
    makeItem('c1', 'Alpha Brand'),
    makeItem(
      'c2',
      'Beta Apparel',
      { revenue: 1700, mer: 1.7, blendedCpa: 44.62 },
      { revenue: 1700, mer: 1.7, blendedCpa: 44.62 },
    ),
    makeItem('c3', 'Gamma Goods', { revenue: 2400, mer: 2.4 }, { revenue: 3000, mer: 3 }),
    makeItem(
      'c4',
      'Delta No Data',
      { spend: 0, revenue: 0, orders: 0, mer: null, blendedCpa: null },
      { spend: 0, revenue: 0, orders: 0, mer: null, blendedCpa: null },
      null,
    ),
  ];
}

describe('AlertsView', () => {
  beforeEach(() => {
    mockItems = defaultItems();
    mockStockAlerts = [];
    rulesState.rules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };
    rulesState.saveState = undefined;
    rulesState.canEdit = true;
    rulesState.setRules.mockClear();
    window.history.replaceState({}, '', '/alerts');
  });

  it('shows one alert block per client with the real value, threshold and data age', () => {
    render(<AlertsView />);

    expect(screen.getByRole('heading', { name: 'Alerts' })).toBeInTheDocument();
    expect(
      screen.getByText('Review client alerts from the last 30 days and manage thresholds.'),
    ).toBeInTheDocument();

    expect(screen.getByText('MER below floor')).toBeInTheDocument();
    expect(screen.getByText('1.70x vs 2.0x floor')).toBeInTheDocument();
    expect(screen.getByText('CPA above ceiling')).toBeInTheDocument();
    expect(screen.getByText('$44.62 vs $35 ceiling')).toBeInTheDocument();
    expect(screen.getByText('MER dropped')).toBeInTheDocument();
    expect(screen.getByText('Down 20% vs previous period')).toBeInTheDocument();

    // No invented system items or "all good" entries.
    expect(screen.queryByText('Target metrics achieved')).not.toBeInTheDocument();
    expect(screen.queryByText('Shopify connector sync healthy')).not.toBeInTheDocument();

    const betaLinks = screen.getAllByRole('link', { name: 'Beta Apparel' });
    expect(betaLinks.length).toBeGreaterThan(0);
    expect(betaLinks[0]).toHaveAttribute('href', '/clients/c2');
    expect(screen.getAllByText(/Data as of/)).toHaveLength(2);
  });

  it('lists the three rule controls, without the disabled stock slider', () => {
    render(<AlertsView />);

    const merFloor = screen.getByRole('slider', { name: 'MER floor' });
    expect(merFloor).toHaveValue('2');
    expect(merFloor).toHaveAttribute('min', '0.5');
    expect(merFloor).toHaveAttribute('max', '5');
    expect(merFloor).toHaveAttribute('step', '0.1');
    expect(screen.getByRole('slider', { name: 'MER drop' })).toHaveValue('20');
    expect(screen.getByRole('slider', { name: 'CPA ceiling' })).toHaveValue('35');

    expect(screen.queryByRole('slider', { name: /stock/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
    // Low-stock thresholds are per client now, so the page points at the check instead of a slider.
    expect(
      screen.getByText(
        'Low-stock alerts are opened by the scheduled check from your Shopify stock, not from these thresholds.',
      ),
    ).toBeInTheDocument();
  });

  it('shows which clients breach each rule instead of a separate rule-impact section', () => {
    render(<AlertsView />);

    expect(screen.getAllByText('Breaching now: Beta Apparel')).toHaveLength(2);
    expect(screen.getByText('Breaching now: Gamma Goods')).toBeInTheDocument();
    expect(screen.queryByText('Rule impact')).not.toBeInTheDocument();
  });

  it('shows "No clients" under a rule when nobody breaches it', () => {
    mockItems = [makeItem('c3', 'Gamma Goods', { revenue: 2400, mer: 2.4 }, { revenue: 3000, mer: 3 })];
    render(<AlertsView />);

    expect(screen.getByText('Breaching now: Gamma Goods')).toBeInTheDocument();
    expect(screen.getAllByText('No clients')).toHaveLength(2);
  });

  it('renders the rules read-only when the user cannot edit them', () => {
    rulesState.canEdit = false;
    render(<AlertsView />);

    expect(screen.getByText('Only admins can change rules.')).toBeInTheDocument();
    for (const name of ['MER floor', 'MER drop', 'CPA ceiling']) {
      expect(screen.getByRole('slider', { name })).toBeDisabled();
    }
  });

  it('shows the background save state', () => {
    rulesState.saveState = 'saving';
    const { rerender } = render(<AlertsView />);
    expect(screen.getByRole('status')).toHaveTextContent('Saving…');

    rulesState.saveState = 'saved';
    rerender(<AlertsView />);
    expect(screen.getByRole('status')).toHaveTextContent('Saved');

    rulesState.saveState = 'error';
    rerender(<AlertsView />);
    expect(screen.getByRole('status')).toHaveTextContent("Couldn't save — try again");
  });

  it('keeps the client table, with links, no-data rows last and no stock columns', () => {
    render(<AlertsView />);

    expect(screen.queryByRole('columnheader', { name: /stock/i })).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /mer/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /cpa/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /spend/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /revenue/i })).toBeInTheDocument();

    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    const lastRow = rows[rows.length - 1];
    expect(within(lastRow).getByRole('link', { name: 'Delta No Data' })).toHaveAttribute(
      'href',
      '/clients/c4',
    );
    expect(within(lastRow).getAllByText('—')).toHaveLength(4);
  });

  it('shows the empty state when no client is breaching a rule', () => {
    mockItems = [makeItem('c1', 'Alpha Brand')];
    render(<AlertsView />);

    expect(screen.getByText('No client is breaking a rule.')).toBeInTheDocument();
  });

  it('explains that there is no data when every client is unevaluated', () => {
    mockItems = [defaultItems()[3]!];
    render(<AlertsView />);

    expect(screen.getByText('No client data in this date range')).toBeInTheDocument();
    expect(screen.queryByText('No client is breaking a rule.')).not.toBeInTheDocument();
  });

  it('shows open low-stock alerts next to the rule breaches, counted separately', () => {
    mockStockAlerts = [
      {
        id: 'stock-1',
        clientId: 'c1',
        clientName: 'Alpha Brand',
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
        sourceAt: '2026-10-28T02:00:00.000Z',
        createdAt: '2026-10-28T02:00:00.000Z',
        resolvedAt: null,
      },
    ];
    render(<AlertsView />);

    // The alert is a first-class entry in the active alerts list, under the client that owns it.
    expect(screen.getByText('Low stock: Field Jacket — Size 101')).toBeInTheDocument();
    expect(screen.getByText('2 left, below the 5-unit threshold')).toBeInTheDocument();

    // The strip counts it as its own figure instead of folding it into the warning count.
    const strip = screen.getByText('Low stock alerts').closest('div')!;
    expect(within(strip).getByText('1')).toBeInTheDocument();
    // The default fixtures have one warning (Gamma Goods' MER drop), which stays at one.
    const warningLabel = screen.getByText('Warning', { selector: 'span.block' });
    expect(within(warningLabel.closest('div')!).getByText('1')).toBeInTheDocument();
  });

  it('leaves the page unchanged when a client has no stock alerts', () => {
    render(<AlertsView />);

    expect(screen.queryByText(/^Low stock: /)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ low stock/)).not.toBeInTheDocument();
    const strip = screen.getByText('Low stock alerts').closest('div')!;
    expect(within(strip).getByText('0')).toBeInTheDocument();
  });

  it('keeps the selected range in the URL', async () => {
    const user = userEvent.setup();
    render(<AlertsView />);

    expect(screen.getByRole('button', { name: '30D' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: '7D' }));

    expect(window.location.search).toBe('?range=7d');
    expect(screen.getByRole('button', { name: '7D' })).toHaveAttribute('aria-pressed', 'true');
  });
});
