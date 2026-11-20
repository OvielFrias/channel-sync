import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ClientOverview, ClientOverviewTotals } from '@/types';
import { KpiStrip } from './KpiStrip';

const totals: ClientOverviewTotals = {
  spend: 1000, revenue: 3000, orders: 30, metaRevenue: 0, metaConversions: 0, impressions: 0, clicks: 0, sessions: null,
  mer: 3, blendedCpa: 33.33, aov: 100, metaRoas: null, ctr: null, cpm: null, conversionRate: null,
};
const overview: ClientOverview = {
  clientId: 'c1', from: '2026-10-21', to: '2026-11-19', currency: 'USD', mixedCurrency: false, isMock: false,
  hasShopify: true, hasMeta: true, days: [], totals, previousTotals: totals, channels: [],
};

const labels = () => screen.getAllByText(/^(Revenue|Ad spend|MER|Blended CPA|Orders|AOV)$/).map((el) => el.textContent);

describe('KpiStrip', () => {
  beforeEach(() => localStorage.clear());

  it('collapses to one line and remembers it', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<KpiStrip overview={overview} />);
    expect(screen.getByText('$3,000')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Collapse summary' }));
    const line = screen.getByRole('group', { name: 'Summary' });
    expect(within(line).getByText('$3,000')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show summary' })).toHaveAttribute('aria-expanded', 'false');

    unmount();
    render(<KpiStrip overview={overview} />);
    expect(screen.getByRole('group', { name: 'Summary' })).toBeInTheDocument();
  });

  it('hides chosen metrics, keeps at least one, and remembers the choice', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<KpiStrip overview={overview} />);
    await user.click(screen.getByRole('button', { name: 'Choose summary metrics' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'AOV' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Blended CPA' }));
    await user.keyboard('{Escape}');
    expect(labels()).toEqual(['Revenue', 'Ad spend', 'MER', 'Orders']);

    unmount();
    localStorage.setItem('channelsync:kpi-tiles', JSON.stringify(['MER']));
    render(<KpiStrip overview={overview} />);
    expect(labels()).toEqual(['MER']);
    await user.click(screen.getByRole('button', { name: 'Choose summary metrics' }));
    expect(screen.getByRole('menuitemcheckbox', { name: 'MER' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('ignores unreadable saved choices', () => {
    localStorage.setItem('channelsync:kpi-tiles', '{not json');
    localStorage.setItem('channelsync:kpi-collapsed', '"yes"');
    render(<KpiStrip overview={overview} />);
    expect(labels()).toHaveLength(6);
    expect(screen.queryByRole('group', { name: 'Summary' })).not.toBeInTheDocument();
  });

  it('offers email tiles only for clients with an email account', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<KpiStrip overview={overview} />);
    expect(screen.queryByText('Email revenue')).not.toBeInTheDocument();
    unmount();

    render(<KpiStrip overview={{
      ...overview, hasEmail: true,
      totals: { ...totals, emailRevenue: 1200, emailOrders: null },
      previousTotals: { ...totals, emailRevenue: 1000, emailOrders: null },
    }} />);
    expect(screen.getByText('$1,200')).toBeInTheDocument();
    expect(screen.getByText('Email revenue').parentElement).toHaveTextContent('20.0%');
    // Orders the provider has not reported read "—", not 0.
    const orders = screen.getByText('Email orders').parentElement!;
    expect(within(orders).getByText('—')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose summary metrics' }));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Email revenue' })).toBeInTheDocument();
  });

  it('stays expanded and shows a hidden tile while investigating it', () => {
    localStorage.setItem('channelsync:kpi-collapsed', 'true');
    localStorage.setItem('channelsync:kpi-tiles', JSON.stringify(['Revenue']));
    render(<KpiStrip overview={overview} investigationFocus="cpa" />);
    expect(labels()).toEqual(['Revenue', 'Blended CPA']);
    expect(screen.queryByRole('button', { name: 'Collapse summary' })).not.toBeInTheDocument();
  });
});
