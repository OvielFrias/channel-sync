import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { InvestigationQueue } from './InvestigationQueue';
import { investigationItem, investigationRules as rules } from '@/test/investigation-fixtures';

describe('InvestigationQueue', () => {
  it('shows ranked evidence, exposure, cautions and next check, and preserves context on click', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const base = investigationItem('base');
    const low = investigationItem('Low spend', { totals: { ...base.summary.totals, mer: 1, spend: 100 } });
    const high = investigationItem('High spend', { totals: { ...base.summary.totals, mer: 1, spend: 10000 }, hasShopify: false });
    render(<InvestigationQueue items={[low, high]} rules={rules} range="90d" />);
    const rows = within(screen.getByRole('list', { name: 'Investigation priority' })).getAllByRole('listitem').filter((li) => li.parentElement?.getAttribute('aria-label') === 'Investigation priority');
    expect(within(rows[0]).getByRole('link', { name: 'High spend' })).toBeInTheDocument();
    expect(rows[0]).toHaveTextContent('MER 1.00x vs 2.00x floor');
    expect(rows[0]).toHaveTextContent('Spend USD 10,000');
    expect(rows[0]).toHaveTextContent('Latest data just now');
    expect(rows[0]).toHaveTextContent('Shopify data missing');
    expect(rows[0]).toHaveTextContent('Next check: Compare spend and store revenue');
    await userEvent.click(screen.getByRole('link', { name: 'Investigate High spend' }));
    expect(window.location.pathname).toBe('/clients/High%20spend');
    expect(new URLSearchParams(window.location.search).get('range')).toBe('90d');
    expect(new URLSearchParams(window.location.search).get('investigate')).toBe('mer');
  });

  it('provides a data investigation instead of an all-clear for clients without data', () => {
    render(<InvestigationQueue items={[investigationItem('Missing', { hasMeta: false })]} rules={rules} range="7d" />);
    expect(screen.getByText('Check data')).toBeInTheDocument();
    expect(screen.queryByText(/All clients are on track/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Investigate Missing' })).toHaveAttribute('href', '/clients/Missing?range=7d&tab=overview&investigate=data');
    expect(screen.getByRole('link', { name: 'View alerts' })).toHaveAttribute('href', '/alerts?range=7d');
  });
});
