import type { MockLink } from '@apollo/client/testing';
import { GraphQLError } from 'graphql';
import { MockedProvider } from '@apollo/client/testing/react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BusinessHealthTab } from './BusinessHealthTab';
import { BusinessSettingsTab } from './BusinessSettingsTab';
import type { Expense } from '@/lib/business-health';
import { demoBusinessHealth, demoClients } from '@/lib/demoData';
import { ADD_CLIENT_EXPENSE, END_CLIENT_EXPENSE, GET_BUSINESS_SETTINGS, REPLACE_CLIENT_EXPENSE } from '@/lib/graphql';

const clientId = demoClients[0].id;
const today = '2026-11-18';
const health = demoBusinessHealth(clientId, '2026-11-01', today, Date.parse(today));
const expense: Expense & { __typename: string } = {
  __typename: 'ClientExpense',
  id: 'shipping', name: 'Shipping', amount: '3', startDate: '2026-11-01', endDate: null, type: 'PER_ORDER_FLAT',
};
const settings = (clientExpenses = [expense]) => ({
  request: { query: GET_BUSINESS_SETTINGS, variables: { clientId } },
  result: { data: {
    clientExpenses,
    clientBusinessDefaults: null,
    clientBusinessHealthAlertRules: [
      { __typename: 'BusinessHealthAlertRule', type: 'STOCK_RUNWAY', enabled: true },
      { __typename: 'BusinessHealthAlertRule', type: 'BREAK_EVEN_ROAS', enabled: true },
    ],
  } },
});

function renderSettings(mocks: MockLink.MockedResponse[] = [settings()], canWrite = true, missingCost = false) {
  const refreshHealth = vi.fn().mockResolvedValue(undefined);
  render(
    <MockedProvider mocks={mocks}>
      <BusinessSettingsTab clientId={clientId} today={today} canWrite={canWrite} health={health}
        healthLoading={false} missingCost={missingCost} setMissingCost={vi.fn()} refreshHealth={refreshHealth} />
    </MockedProvider>,
  );
  return refreshHealth;
}

describe('Business Health', () => {
  it('links estimates to missing costs and explains unreachable and no-Meta states', () => {
    const openSettings = vi.fn();
    render(<BusinessHealthTab health={{
      ...health, hasMeta: false, actualMetaRoas: null, breakEvenRoas: null, notReachable: true, belowBreakEven: false,
    }} openSettings={openSettings} />);
    expect(screen.getByText('Not reachable')).toBeInTheDocument();
    expect(screen.getByText('Estimate')).toBeInTheDocument();
    expect(screen.getByText('Connect Meta to see actual ROAS.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review missing costs' }));
    expect(openSettings).toHaveBeenCalledWith(true);
  });

  it('shows an unavailable comparison when Meta reporting days are incomplete', () => {
    render(<BusinessHealthTab health={{ ...health, comparisonAvailable: false, actualMetaRoas: '9.87' }} openSettings={vi.fn()} />);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText(/needs complete Meta reporting days/)).toBeInTheDocument();
    expect(screen.queryByText('9.87×')).not.toBeInTheDocument();
  });

  it('shows only variants missing both costs and hides write actions for analysts', async () => {
    renderSettings([settings()], false, true);
    await screen.findByText('Shipping');
    expect(screen.queryByRole('button', { name: 'Add expense' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^edit/i })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Stock runs out before reorder' })).toBeDisabled();
    const table = within(screen.getAllByRole('table')[1]);
    expect(table.getAllByRole('row')).toHaveLength(2);
    expect(table.getByText('Rosehip Face Oil · Large')).toBeInTheDocument();
    expect(table.queryByText('Calendula Cleansing Balm · Standard')).toBeNull();
  });

  it('shows expense validation errors and refreshes the list after adding', async () => {
    const input = { name: 'Processing', type: 'PER_ORDER_PERCENT' as const, amount: '2.9', startDate: today };
    const added = { ...expense, ...input, id: 'processing' };
    const initial = settings();
    const refreshHealth = renderSettings([
      initial,
      {
        request: { query: ADD_CLIENT_EXPENSE, variables: { clientId, input: { ...input, amount: '101' } } },
        result: { errors: [new GraphQLError('Percent amount must be at most 100')] },
      },
      {
        request: { query: ADD_CLIENT_EXPENSE, variables: { clientId, input } },
        result: { data: { addClientExpense: added } },
      },
      settings([expense, added]),
    ]);
    await screen.findByText('Shipping');
    fireEvent.click(screen.getByRole('button', { name: 'Add expense' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Expense name'), { target: { value: input.name } });
    fireEvent.change(dialog.getByLabelText('Type'), { target: { value: input.type } });
    fireEvent.change(dialog.getByLabelText('Amount'), { target: { value: '101' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Percent amount must be at most 100');
    fireEvent.change(dialog.getByLabelText('Amount'), { target: { value: input.amount } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('2.9%')).toBeInTheDocument();
    expect(refreshHealth).toHaveBeenCalledOnce();
  });

  it.each(['end', 'replace'] as const)('submits %s with effective dates and displays the closed row', async (kind) => {
    const endDate = kind === 'end' ? '2026-11-16' : '2026-11-17';
    const closed = { ...expense, endDate };
    const input = { name: expense.name, type: expense.type, amount: expense.amount, startDate: today };
    const replacement = { ...expense, ...input, id: 'shipping-new' };
    const initial = settings();
    renderSettings([
      initial,
      (kind === 'end'
        ? { request: { query: END_CLIENT_EXPENSE, variables: { id: expense.id, endDate } }, result: { data: { endClientExpense: closed } } }
        : { request: { query: REPLACE_CLIENT_EXPENSE, variables: { id: expense.id, input } }, result: { data: { replaceClientExpense: replacement } } }
      ),
      settings(kind === 'end' ? [closed] : [closed, replacement]),
    ]);
    fireEvent.click(await screen.findByRole('button', { name: `${kind === 'end' ? 'End' : 'Replace'} Shipping` }));
    const dialog = within(screen.getByRole('dialog'));
    if (kind === 'end') fireEvent.change(dialog.getByLabelText('End date'), { target: { value: endDate } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Ended')).toBeInTheDocument();
    expect(screen.getByText(endDate)).toBeInTheDocument();
  });
});
