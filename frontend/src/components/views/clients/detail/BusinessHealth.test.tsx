import { InMemoryCache } from '@apollo/client';
import type { MockLink } from '@apollo/client/testing';
import { GraphQLError } from 'graphql';
import { MockedProvider } from '@apollo/client/testing/react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BusinessHealthTab } from './BusinessHealthTab';
import { BusinessSettingsTab } from './BusinessSettingsTab';
import type { Expense } from '@/lib/business-health';
import { demoBusinessHealth, demoClients } from '@/lib/demoData';
import { ADD_CLIENT_EXPENSE, END_CLIENT_EXPENSE, GET_BUSINESS_SETTINGS, REPLACE_CLIENT_EXPENSE, SET_BUSINESS_DEFAULTS, UPSERT_PRODUCT_SETTING } from '@/lib/graphql';

const clientId = demoClients[0].id;
const today = '2026-11-18';
const health = demoBusinessHealth(clientId, '2026-11-01', today, Date.parse(today));
const expense: Expense & { __typename: string } = {
  __typename: 'ClientExpense',
  id: 'shipping', name: 'Shipping', amount: '3', startDate: '2026-11-01', endDate: null, type: 'PER_ORDER_FLAT',
};
const savedProduct = {
  __typename: 'ProductSetting', id: 'setting-1',
  productKey: health.stockRunway.find(row => row.productTitle === 'Rosehip Face Oil' && row.variantTitle === 'Large')!.variantId,
  fallbackUnitCost: '25', leadTimeDays: null as number | null,
};
const demoProductSettings = health.stockRunway.filter(row => row.fallbackUnitCost != null).map(row => ({
  ...savedProduct, id: row.variantId, productKey: row.variantId, fallbackUnitCost: row.fallbackUnitCost!,
}));
const settings = (clientExpenses = [expense], productSettings: typeof savedProduct[] = [], defaultLeadTimeDays: number | null = null) => ({
  request: { query: GET_BUSINESS_SETTINGS, variables: { clientId } },
  result: { data: {
    clientExpenses,
    clientProductSettings: [...demoProductSettings, ...productSettings],
    clientBusinessDefaults: defaultLeadTimeDays == null ? null
      : { __typename: 'ClientBusinessDefaults', clientId, defaultLeadTimeDays },
    clientBusinessHealthAlertRules: [
      { __typename: 'BusinessHealthAlertRule', type: 'STOCK_RUNWAY', enabled: true },
      { __typename: 'BusinessHealthAlertRule', type: 'BREAK_EVEN_ROAS', enabled: true },
    ],
  } },
});

type VariantLinks = { focusVariant?: string; openStock?: (variantId: string) => void };

function renderSettings(mocks: MockLink.MockedResponse[] = [settings()], canWrite = true, missingCost = false, cache?: InMemoryCache, links: VariantLinks = {}) {
  const refreshHealth = vi.fn().mockResolvedValue(undefined);
  render(
    <MockedProvider mocks={mocks} cache={cache}>
      <BusinessSettingsTab clientId={clientId} today={today} canWrite={canWrite} health={health}
        healthLoading={false} missingCost={missingCost} setMissingCost={vi.fn()} refreshHealth={refreshHealth} {...links} />
    </MockedProvider>,
  );
  return refreshHealth;
}

describe('Business Health', () => {
  it('links estimates to missing costs and explains unreachable and no-Meta states', () => {
    const openSettings = vi.fn();
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} health={{
      ...health, hasMeta: false, metaRoasAvailable: false, actualMetaRoas: null, breakEvenRoas: null, notReachable: true, belowBreakEven: false,
    }} openSettings={openSettings} />);
    expect(screen.getByText('Not reachable')).toBeInTheDocument();
    const breakEven = screen.getByRole('heading', { name: 'Break-even ROAS' }).closest('section')!;
    expect(within(breakEven).getByText('Estimate')).toBeInTheDocument();
    expect(screen.getByText('Connect Meta to see actual ROAS.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review missing costs' }));
    expect(openSettings).toHaveBeenCalledWith(true);
  });

  it('shows an unavailable comparison when Meta reporting days are incomplete', () => {
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} health={{ ...health, comparisonAvailable: false, metaRoasAvailable: false, actualMetaRoas: null }} openSettings={vi.fn()} />);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText(/complete Meta reporting days/)).toBeInTheDocument();
  });

  it('shows standalone Meta ROAS when Shopify history is unavailable', () => {
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} health={{
      ...health, comparisonAvailable: false, actualMetaRoas: '2', breakEvenRoas: null,
      marginStatus: 'HISTORY_UNAVAILABLE', belowBreakEven: false,
    }} openSettings={vi.fn()} />);
    expect(screen.getByText('2×')).toBeInTheDocument();
    expect(screen.getByText(/Shopify order access/)).toBeInTheDocument();
    expect(screen.queryByText('Below break-even')).not.toBeInTheDocument();
  });

  it('shows profit per order, CAC, and the floor using the client currency', () => {
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} openSettings={vi.fn()} health={{
      ...health, currency: 'GBP', metaRoasAvailable: false,
      profitPerOrder: { orderCount: 2, perOrder: { contributionBeforeAds: '3.25', contributionAfterAds: '-1.40', adSpend: '4.65' } },
      cac: { newCustomers: 1, guestOrdersExcluded: 1, actualNewCustomerCac: '9.30', maxAffordableCac: '3.25', cohortSize: 1,
        isFirstOrderFloor: true, reason: null },
    }} />);
    const profit = within(screen.getByRole('heading', { name: 'Profit per order' }).closest('section')!);
    expect(profit.getByText('£3.25')).toBeInTheDocument();
    expect(profit.getByText('-£1.40')).toBeInTheDocument();
    expect(profit.getByText('Estimate')).toBeInTheDocument();
    const cac = within(screen.getByRole('heading', { name: 'Customer acquisition cost' }).closest('section')!);
    expect(cac.getByText('£9.30')).toBeInTheDocument();
    expect(cac.getByText('£3.25')).toBeInTheDocument();
    expect(cac.getByText('First-order floor')).toBeInTheDocument();
  });

  it.each([
    [true, true, '$0.00'],
    [true, false, 'Synced Meta spend could not be confirmed for this date range.'],
    [false, false, 'Connect Meta to see actual CAC.'],
  ])('shows a confirmed zero CAC or explains unavailable Meta spend', (hasMeta, metaRoasAvailable, expected) => {
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} openSettings={vi.fn()} health={{
      ...health, hasMeta, metaRoasAvailable,
      profitPerOrder: { orderCount: 1, perOrder: { contributionBeforeAds: '9.20', contributionAfterAds: '9.20', adSpend: '0.00' } },
      cac: { ...health.cac!, actualNewCustomerCac: '0.00' },
    }} />);
    const cac = within(screen.getByRole('heading', { name: 'Customer acquisition cost' }).closest('section')!);
    expect(cac.getByText(expected)).toBeInTheDocument();
    if (!metaRoasAvailable) expect(cac.queryByText('$0.00')).not.toBeInTheDocument();
  });

  it('explains when the date range has no orders or Shopify history is incomplete', () => {
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} openSettings={vi.fn()} health={{
      ...health,
      profitPerOrder: { orderCount: 0, perOrder: { contributionBeforeAds: null, contributionAfterAds: null, adSpend: null } },
      cac: { newCustomers: null, guestOrdersExcluded: 0, actualNewCustomerCac: null, maxAffordableCac: null, cohortSize: null,
        isFirstOrderFloor: null, reason: 'history_unavailable' },
    }} />);
    expect(screen.getByText('No Shopify orders in this date range.')).toBeInTheDocument();
    expect(screen.getByText('CAC needs complete Shopify order history.')).toBeInTheDocument();
  });

  it('counts all variants at risk and shows only the five earliest reorder deadlines', () => {
    const stockRunway = [28, 27, 26, 25, 24, 23].map((day) => ({
      ...health.stockRunway[0], variantId: `variant-${day}`, productTitle: `Product ${day}`, variantTitle: 'Default Title',
      stockOutDate: `2026-11-${day}`, leadTimeDays: 7, belowLeadTime: day === 23,
    }));
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} openSettings={vi.fn()} health={{ ...health, stockRunway }} />);

    expect(screen.getByText('6 variants at risk')).toBeInTheDocument();
    const shown = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(shown.map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual([
      'Product 23', 'Product 24', 'Product 25', 'Product 26', 'Product 27',
    ]);
  });

  it('shows an unavailable forecast without a risk count when the sales read fails', () => {
    render(<BusinessHealthTab today={today} openInventory={vi.fn()} openSettings={vi.fn()} health={{ ...health, runwayAvailable: false }} />);

    expect(screen.getByText('Sales forecast unavailable.')).toBeInTheDocument();
    expect(screen.queryByText(/variants? at risk/)).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('reopens the editor from saved settings and sends only changed fields', async () => {
    const { productKey } = savedProduct;
    const updated = { ...savedProduct, leadTimeDays: 9 };
    renderSettings([
      settings(),
      {
        request: { query: UPSERT_PRODUCT_SETTING, variables: { clientId, input: { productKey, fallbackUnitCost: '25' } } },
        result: { data: { upsertProductSetting: savedProduct } },
      },
      settings([expense], [savedProduct]),
      {
        request: { query: UPSERT_PRODUCT_SETTING, variables: { clientId, input: { productKey, leadTimeDays: 9 } } },
        result: { data: { upsertProductSetting: updated } },
      },
      settings([expense], [updated]),
    ]);
    const editName = 'Edit Rosehip Face Oil · Large';
    await screen.findByText('Shipping');
    fireEvent.click(screen.getByRole('button', { name: editName }));
    let dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Fallback unit cost')).toHaveValue('');
    fireEvent.change(dialog.getByLabelText('Fallback unit cost'), { target: { value: '25' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByText('25');

    // The health snapshot passed to the tab still has a blank fallback cost.
    fireEvent.click(screen.getByRole('button', { name: editName }));
    dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Fallback unit cost')).toHaveValue('25');
    fireEvent.change(dialog.getByLabelText('Lead time in days'), { target: { value: '9' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    const row = await screen.findByRole('row', { name: /Rosehip Face Oil · Large.*9 days/ });
    expect(within(row).getByText('25')).toBeInTheDocument();
  });

  it.each(['default', 'product'] as const)('leaves a concurrent %s change intact when saving an untouched dialog', async (kind) => {
    const cache = new InMemoryCache();
    const initial = settings([expense], [{ ...savedProduct, leadTimeDays: 19 }], 19);
    const updated = settings([expense], [{ ...savedProduct, leadTimeDays: 30 }], 30);
    const saveDefault = vi.fn(() => ({ data: { setClientBusinessDefaults: initial.result.data.clientBusinessDefaults } }));
    const refreshHealth = renderSettings([
      initial,
      {
        request: { query: SET_BUSINESS_DEFAULTS, variables: { clientId, input: { defaultLeadTimeDays: 19 } } },
        result: saveDefault,
      },
      initial,
    ], true, false, cache);
    const editName = kind === 'default' ? 'Edit default' : 'Edit Rosehip Face Oil · Large';
    await screen.findByText('Default lead time 19 days');
    fireEvent.click(screen.getByRole('button', { name: editName }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Lead time in days')).toHaveValue(19);

    // Another session saves 30 while this dialog is still open.
    act(() => { cache.writeQuery({ ...updated.request, data: updated.result.data }); });
    expect(dialog.getByLabelText('Lead time in days')).toHaveValue(19);
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saveDefault).not.toHaveBeenCalled();
    expect(refreshHealth).not.toHaveBeenCalled();
    expect(screen.getByText('Default lead time 30 days')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Rosehip Face Oil · Large.*30 days/ })).toBeInTheDocument();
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

  describe('variant links', () => {
    const variantId = (name: string) => health.stockRunway.find(row => `${row.productTitle} · ${row.variantTitle}` === name)!.variantId;
    const rosehip = 'Rosehip Face Oil · Large';
    const calendula = 'Calendula Cleansing Balm · Standard';

    it('links each variant to its stock on the Inventory tab, also for analysts', async () => {
      const openStock = vi.fn();
      renderSettings([settings()], false, false, undefined, { openStock });
      await screen.findByText('Shipping');
      fireEvent.click(screen.getByRole('button', { name: `Stock for ${rosehip}` }));
      expect(openStock).toHaveBeenCalledWith(variantId(rosehip));
    });

    it('scrolls to and highlights the variant opened from Inventory', async () => {
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      try {
        renderSettings([settings()], true, false, undefined, { focusVariant: variantId(calendula) });
        const row = screen.getByRole('row', { name: new RegExp(calendula) });
        expect(row).toHaveAttribute('aria-current', 'true');
        expect(row).toHaveClass('row-flash');
        expect(screen.getAllByRole('row').filter(other => other.getAttribute('aria-current'))).toHaveLength(1);
        expect(scrollIntoView).toHaveBeenCalledOnce();
        expect(scrollIntoView.mock.contexts[0]).toBe(row);
        expect(screen.queryByText(/That variant/)).toBeNull();
      } finally {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
    });

    it('explains when the opened variant is hidden by the missing-cost filter or not listed', async () => {
      const { unmount } = render(<MockedProvider mocks={[settings()]}>
        <BusinessSettingsTab clientId={clientId} today={today} canWrite health={health} healthLoading={false}
          missingCost setMissingCost={vi.fn()} refreshHealth={vi.fn()} focusVariant={variantId(calendula)} />
      </MockedProvider>);
      expect(screen.getByRole('status')).toHaveTextContent('That variant has a cost, so “Products missing a cost” hides it.');
      unmount();
      renderSettings([settings()], true, false, undefined, { focusVariant: 'gid://shopify/ProductVariant/unknown' });
      expect(screen.getByRole('status')).toHaveTextContent('That variant is not in this list.');
      expect(screen.queryByRole('row', { current: true })).toBeNull();
    });
  });
});
