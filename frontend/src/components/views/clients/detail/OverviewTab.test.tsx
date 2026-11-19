import { cloneElement, type ReactElement } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientOverview, ClientOverviewDay, Integration } from '@/types';
import { OverviewChartTooltip } from '@/components/OverviewChart';
import { OVERVIEW_CHART_STORAGE_KEY, SERIES } from '@/lib/overview-chart';
import { OverviewTab } from './OverviewTab';

// jsdom has no layout, so give the chart a fixed size and let recharts draw its SVG.
vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number; height?: number }> }) =>
      cloneElement(children, { width: 800, height: 300 }),
  };
});

function makeDay(n: number, overrides: Partial<ClientOverviewDay> = {}): ClientOverviewDay {
  return {
    date: `2026-10-0${n}`,
    spend: 100,
    metaRevenue: 250,
    metaConversions: 4,
    impressions: 1000,
    clicks: 40,
    revenue: 400 + n,
    orders: 8,
    sessions: null,
    emailRevenue: null,
    emailOrders: null,
    emailSends: 0,
    ...overrides,
  };
}

function createOverview(overrides: Partial<ClientOverview> = {}): ClientOverview {
  const days = Array.from({ length: 9 }, (_, i) => makeDay(i + 1));
  days[1] = makeDay(2, { emailRevenue: 321.5, emailOrders: 5, emailSends: 2 });
  days[8] = makeDay(9, { emailRevenue: 75, emailOrders: 1, emailSends: 1 });
  const totals = {
    spend: 900, revenue: 3645, orders: 72, metaRevenue: 2250, metaConversions: 36, impressions: 9000, clicks: 360,
    sessions: null, mer: 4.05, blendedCpa: 12.5, aov: 50.63, metaRoas: 2.5, ctr: 4, cpm: 100, conversionRate: null,
    emailRevenue: 396.5, emailOrders: 6,
  };
  return {
    clientId: 'client-1',
    from: '2026-10-01',
    to: '2026-10-09',
    currency: 'USD',
    mixedCurrency: false,
    isMock: false,
    hasShopify: true,
    hasMeta: true,
    hasEmail: true,
    days,
    emailCampaigns: [
      { date: '2026-10-02', name: 'Fall drop', activityId: 'a1' },
      { date: '2026-10-02', name: null, activityId: 'a2' },
      { date: '2026-10-09', name: 'Restock', activityId: 'a3' },
    ],
    totals,
    previousTotals: totals,
    channels: [
      { integrationId: 'int-shopify', platform: 'shopify', sourceAccountId: 'brand.myshopify.com', spend: 0, revenue: 3645, orders: 72, lastDataAt: null },
      { integrationId: 'int-klaviyo', platform: 'klaviyo', sourceAccountId: 'kl-1', spend: 0, revenue: 0, orders: 0, lastDataAt: null },
    ],
    ...overrides,
  };
}

const integrations: Integration[] = [];

function renderTab(overview = createOverview(), onSelectTab = vi.fn()) {
  const view = render(
    <OverviewTab overview={overview} notes={[]} integrations={integrations} rangeLabel="Oct 1 – Oct 9, 2026" onSelectTab={onSelectTab} />,
  );
  return { ...view, onSelectTab };
}

const legend = () => within(screen.getByTestId('chart-legend'));
const headers = () => screen.getAllByRole('columnheader').map(cell => cell.textContent);
const stored = () => JSON.parse(localStorage.getItem(OVERVIEW_CHART_STORAGE_KEY) ?? 'null');
const marks = (kind: 'bar' | 'line' | 'area') => document.querySelectorAll(`.recharts-${kind}`).length;

async function pickSeries(user: ReturnType<typeof userEvent.setup>, names: string[]) {
  await user.click(screen.getByRole('button', { name: /^Series/ }));
  for (const name of names) await user.click(await screen.findByRole('menuitemcheckbox', { name }));
  await user.keyboard('{Escape}');
}

async function pickChartType(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('button', { name: /^Chart type/ }));
  await user.click(await screen.findByRole('menuitemradio', { name }));
}

beforeEach(() => localStorage.clear());

describe('OverviewTab chart', () => {
  it('draws Revenue, Ad spend and MER as the original combo chart by default', () => {
    renderTab();
    expect(legend().getByText('Revenue')).toBeInTheDocument();
    expect(legend().getByText('Ad spend')).toBeInTheDocument();
    expect(legend().getByText('MER')).toBeInTheDocument();
    expect(screen.getByTestId('overview-chart')).toHaveAttribute('data-chart-type', 'combo');
    // Spend bars, revenue and MER lines.
    expect(marks('bar')).toBe(1);
    expect(marks('line')).toBe(2);
    expect(screen.getByText('Revenue, Ad spend and MER by day.')).toBeInTheDocument();
  });

  it('turns series on and off from the picker, and the table columns follow', async () => {
    const user = userEvent.setup();
    renderTab();
    await pickSeries(user, ['Orders', 'Ad spend', 'Email revenue']);

    expect(legend().getByText('Orders')).toBeInTheDocument();
    expect(legend().getByText('Email revenue')).toBeInTheDocument();
    expect(legend().queryByText('Ad spend')).not.toBeInTheDocument();
    expect(headers()).toEqual(['Date', 'Revenue', 'MER', 'Orders', 'Email revenue', 'Email sends']);
    expect(stored().series).toEqual(['revenue', 'mer', 'orders', 'emailRevenue']);
    // Email revenue is a bar in the combo chart; revenue, MER and orders are lines.
    expect(marks('bar')).toBe(1);
    expect(marks('line')).toBe(3);
  });

  it('keeps the last series on', async () => {
    const user = userEvent.setup();
    renderTab();
    await pickSeries(user, ['Ad spend', 'MER']);
    await user.click(screen.getByRole('button', { name: /^Series/ }));
    expect(await screen.findByRole('menuitemcheckbox', { name: 'Revenue' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('switches between combo, bar, area and line, keeping ratios as lines', async () => {
    const user = userEvent.setup();
    renderTab();

    await pickChartType(user, 'Bar');
    expect(screen.getByTestId('overview-chart')).toHaveAttribute('data-chart-type', 'bar');
    expect(marks('bar')).toBe(2);
    expect(marks('line')).toBe(1);

    await pickChartType(user, 'Area');
    expect(marks('area')).toBe(2);
    expect(marks('bar')).toBe(0);
    expect(marks('line')).toBe(1);

    await pickChartType(user, 'Line');
    expect(marks('line')).toBe(3);
    expect(marks('bar')).toBe(0);
    expect(stored().chartType).toBe('line');
  });

  it('marks email send days and can hide them', async () => {
    const user = userEvent.setup();
    renderTab();
    const toggle = screen.getByRole('button', { name: 'Email sends' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('email-send-markers')).toHaveTextContent('Email sends (2 days)');
    expect(document.querySelectorAll('.recharts-reference-line')).toHaveLength(2);

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('email-send-markers')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.recharts-reference-line')).toHaveLength(0);
    expect(stored().showEmailSends).toBe(false);
  });

  it('offers no email controls, series or columns for a client without email', async () => {
    const user = userEvent.setup();
    const days = createOverview().days.map(day => ({ ...day, emailRevenue: null, emailOrders: null, emailSends: null }));
    renderTab(createOverview({ hasEmail: false, emailCampaigns: [], days }));

    expect(screen.queryByRole('button', { name: 'Email sends' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('email-send-markers')).not.toBeInTheDocument();
    expect(headers()).toEqual(['Date', 'Revenue', 'Ad spend', 'MER']);
    await user.click(screen.getByRole('button', { name: /^Series/ }));
    await screen.findByRole('menuitemcheckbox', { name: 'Revenue' });
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Email revenue' })).not.toBeInTheDocument();
    // Sessions are null on every day, so they are not offered either.
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Sessions' })).not.toBeInTheDocument();
  });

  it('renders an overview from before the email fields existed', () => {
    const { hasEmail: _hasEmail, emailCampaigns: _campaigns, ...rest } = createOverview();
    const days = rest.days.map(({ emailRevenue: _r, emailOrders: _o, emailSends: _s, ...day }) => day);
    renderTab({ ...rest, days } as ClientOverview);
    expect(legend().getByText('Revenue')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Email sends' })).not.toBeInTheDocument();
  });

  it('restores stored choices, and ignores invalid ones', () => {
    localStorage.setItem(OVERVIEW_CHART_STORAGE_KEY, JSON.stringify({ series: ['orders', 'emailRevenue'], chartType: 'area', showEmailSends: false }));
    const first = renderTab();
    expect(screen.getByTestId('overview-chart')).toHaveAttribute('data-chart-type', 'area');
    expect(legend().getByText('Orders')).toBeInTheDocument();
    expect(legend().queryByText('Revenue')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email sends' })).toHaveAttribute('aria-pressed', 'false');
    first.unmount();

    localStorage.setItem(OVERVIEW_CHART_STORAGE_KEY, JSON.stringify({ series: 'orders', chartType: 'pie', showEmailSends: 1 }));
    renderTab();
    expect(screen.getByTestId('overview-chart')).toHaveAttribute('data-chart-type', 'combo');
    expect(legend().getByText('Ad spend')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email sends' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('OverviewChartTooltip', () => {
  const series = SERIES.filter(def => ['revenue', 'mer'].includes(def.key));

  it('lists the campaigns sent that day and that day\'s email revenue, and omits unreported values', () => {
    render(
      <OverviewChartTooltip
        active
        series={series}
        chartType="combo"
        showSends
        payload={[{ payload: { date: '2026-10-02', revenue: 402, mer: null, emailRevenueDay: 321.5,
          sends: [{ date: '2026-10-02', name: 'Fall drop', activityId: 'a1' }, { date: '2026-10-02', name: null, activityId: 'a2' }] } }]}
      />,
    );
    expect(screen.getByText('$402.00')).toBeInTheDocument();
    expect(screen.queryByText('MER')).not.toBeInTheDocument();
    expect(screen.getByText('Email revenue').nextSibling).toHaveTextContent('$321.50');
    expect(screen.getByText('2 campaigns sent')).toBeInTheDocument();
    expect(screen.getByText('Fall drop')).toBeInTheDocument();
    expect(screen.getByText('Untitled campaign')).toBeInTheDocument();
  });

  it('shows no email details when the overlay is off', () => {
    render(
      <OverviewChartTooltip
        active
        series={series}
        chartType="combo"
        showSends={false}
        payload={[{ payload: { date: '2026-10-02', revenue: 402, mer: 4, emailRevenueDay: 321.5,
          sends: [{ date: '2026-10-02', name: 'Fall drop', activityId: 'a1' }] } }]}
      />,
    );
    expect(screen.queryByText('Fall drop')).not.toBeInTheDocument();
    expect(screen.queryByText('Email revenue')).not.toBeInTheDocument();
  });
});

describe('OverviewTab layout and daily table', () => {
  it('scrolls as one area with no nested scroll boxes', () => {
    const { container } = renderTab();
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain('lg:overflow-y-auto');
    expect(root.className).toContain('lg:flex-1');
    expect(container.querySelectorAll('[class*="overflow-y-auto"]')).toHaveLength(1);
    expect(container.querySelector('[class*="max-h-"]')).toBeNull();
  });

  it('shows the latest 7 days, newest first, and expands to all days', async () => {
    const user = userEvent.setup();
    renderTab();
    expect(screen.getByText('Oct 1 – Oct 9, 2026')).toBeInTheDocument();
    const table = screen.getByRole('table');
    const dates = () => within(table).getAllByRole('row').slice(1).map(row => row.firstElementChild?.textContent);
    expect(dates()).toEqual(['Oct 9', 'Oct 8', 'Oct 7', 'Oct 6', 'Oct 5', 'Oct 4', 'Oct 3']);

    const toggle = screen.getByRole('button', { name: 'Show all 9 days' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(dates()).toHaveLength(9);
    expect(screen.getByRole('button', { name: 'Show latest 7' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('adds email revenue and sends columns, with a dash for days the vendor did not report', async () => {
    const user = userEvent.setup();
    renderTab();
    expect(headers()).toEqual(['Date', 'Revenue', 'Ad spend', 'MER', 'Email revenue', 'Email sends']);
    await user.click(screen.getByRole('button', { name: 'Show all 9 days' }));
    const oct2 = screen.getByRole('row', { name: /^Oct 2 / });
    expect(within(oct2).getByText('$321.50')).toBeInTheDocument();
    const sendsCell = within(oct2).getAllByRole('cell').at(-1);
    expect(sendsCell).toHaveTextContent('2');
    expect(sendsCell).toHaveAttribute('title', 'Fall drop\nUntitled campaign');
    const oct3 = screen.getByRole('row', { name: /^Oct 3 / });
    expect(within(oct3).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Oct 3', '$403.00', '$100.00', '4.03x', '—', '0']);
  });
});

describe('OverviewTab channel breakdown', () => {
  it('opens Inventory for Shopify and Email for an email account, without a spend figure for email', async () => {
    const user = userEvent.setup();
    const { onSelectTab } = renderTab();
    const aside = screen.getByRole('complementary');
    await user.click(within(aside).getByRole('button', { name: /brand\.myshopify\.com|brand/ }));
    expect(onSelectTab).toHaveBeenLastCalledWith('inventory');
    const emailRow = within(aside).getByRole('button', { name: /kl-1/ });
    expect(emailRow).toHaveTextContent('Email account');
    expect(emailRow).not.toHaveTextContent('spend');
    await user.click(emailRow);
    expect(onSelectTab).toHaveBeenLastCalledWith('email');
    expect(onSelectTab).not.toHaveBeenCalledWith('orders');
  });
});
