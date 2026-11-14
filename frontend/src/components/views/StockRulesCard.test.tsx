import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DELETE_STOCK_ALERT_RULE,
  GET_STOCK_ALERT_RULES,
  RUN_STOCK_ALERT_CHECK,
  UPSERT_STOCK_ALERT_RULE,
} from '@/lib/graphql';
import type { Client, StockAlertRule } from '@/types';
import { StockRulesCard } from './StockRulesCard';

const clients: Client[] = [
  { id: 'c1', name: 'Alpha Brand', reportingTimezone: 'UTC' },
  { id: 'c2', name: 'Beta Apparel', reportingTimezone: 'UTC' },
];

let rulesByClient: Record<string, StockAlertRule[]> = {};
let mutationError: Error | null = null;
const mutations = new Map<unknown, ReturnType<typeof vi.fn>>();

function rule(clientId: string, id: string, productKey: string, thresholdUnits: number): StockAlertRule {
  return {
    id, clientId, productKey, thresholdUnits, enabled: true,
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { variables?: { clientId?: string } }) => {
      if (query !== GET_STOCK_ALERT_RULES) return { data: undefined };
      return { data: { stockAlertRules: rulesByClient[options?.variables?.clientId ?? ''] ?? [] }, refetch: vi.fn() };
    },
    useMutation: (document: unknown) => {
      if (!mutations.has(document)) {
        mutations.set(document, vi.fn().mockImplementation(async () => {
          if (mutationError) throw mutationError;
          return { data: null };
        }));
      }
      return [mutations.get(document), { loading: false }];
    },
  };
});

const upsert = () => mutations.get(UPSERT_STOCK_ALERT_RULE);
const remove = () => mutations.get(DELETE_STOCK_ALERT_RULE);

beforeEach(() => {
  mutationError = null;
  mutations.clear();
  rulesByClient = {
    c1: [
      rule('c1', 'rule-default', '', 12),
      rule('c1', 'rule-product', 'gid://shopify/Product/10', 20),
    ],
    c2: [rule('c2', 'rule-b', '', 3)],
  };
});

describe('StockRulesCard', () => {
  it('shows the client default and its overrides', () => {
    render(<StockRulesCard clients={clients} canEdit />);

    expect(screen.getByLabelText('Default low-stock threshold in units')).toHaveValue(12);
    // Overrides show a readable name instead of a raw Shopify global id.
    expect(screen.getByText('Product 10')).toBeInTheDocument();
    expect(screen.getByText('20 units')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove override for Product 10' })).toBeInTheDocument();
  });

  it('switches to another client and loads its own thresholds', async () => {
    const user = userEvent.setup();
    render(<StockRulesCard clients={clients} canEdit />);

    await user.selectOptions(screen.getByLabelText('Client'), 'c2');

    expect(screen.getByLabelText('Default low-stock threshold in units')).toHaveValue(3);
    expect(screen.getByText('Every variant uses the default.')).toBeInTheDocument();
  });

  it('saves the default when the field loses focus with a changed value', async () => {
    const user = userEvent.setup();
    render(<StockRulesCard clients={clients} canEdit />);

    const input = screen.getByLabelText('Default low-stock threshold in units');
    await user.clear(input);
    await user.type(input, '7');
    await user.tab();

    expect(upsert()).toHaveBeenCalledWith({
      variables: { clientId: 'c1', input: { thresholdUnits: 7 } },
    });
  });

  it('rejects a threshold that is not a whole number of units', async () => {
    const user = userEvent.setup();
    render(<StockRulesCard clients={clients} canEdit />);

    const input = screen.getByLabelText('Default low-stock threshold in units');
    await user.clear(input);
    await user.type(input, '2.5');
    await user.tab();

    expect(screen.getByRole('alert')).toHaveTextContent('Use a whole number of units from 0 to 1,000,000.');
    expect(upsert()).not.toHaveBeenCalled();
  });

  it('adds a per-product override for the selected client and clears the form', async () => {
    const user = userEvent.setup();
    render(<StockRulesCard clients={clients} canEdit />);

    await user.type(screen.getByLabelText('Product or variant id'), 'gid://shopify/ProductVariant/101');
    await user.type(screen.getByLabelText('Override threshold in units'), '4');
    await user.click(screen.getByRole('button', { name: 'Add override' }));

    expect(upsert()).toHaveBeenCalledWith({
      variables: {
        clientId: 'c1',
        input: { productKey: 'gid://shopify/ProductVariant/101', thresholdUnits: 4 },
      },
    });
    await waitFor(() => expect(screen.getByLabelText('Product or variant id')).toHaveValue(''));
    expect(screen.getByLabelText('Override threshold in units')).toHaveValue(null);
  });

  it('requires a product id for an override', async () => {
    const user = userEvent.setup();
    render(<StockRulesCard clients={clients} canEdit />);

    // The browser's own required check covers the empty field, so only the units are typed.
    await user.type(screen.getByLabelText('Override threshold in units'), '4');
    await user.click(screen.getByRole('button', { name: 'Add override' }));

    expect(upsert()).not.toHaveBeenCalled();
  });

  it('deletes an override', async () => {
    const user = userEvent.setup();
    render(<StockRulesCard clients={clients} canEdit />);

    await user.click(screen.getByRole('button', { name: 'Remove override for Product 10' }));

    expect(remove()).toHaveBeenCalledWith({ variables: { id: 'rule-product' } });
  });

  it('toggles the default rule off and back on', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<StockRulesCard clients={clients} canEdit />);

    await user.click(screen.getByRole('button', { name: 'Disable' }));
    expect(upsert()).toHaveBeenCalledWith({
      variables: { clientId: 'c1', input: { thresholdUnits: 12, enabled: false } },
    });

    unmount();
    rulesByClient.c1![0] = { ...rulesByClient.c1![0]!, enabled: false };
    render(<StockRulesCard clients={clients} canEdit />);
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    expect(upsert()).toHaveBeenLastCalledWith({
      variables: { clientId: 'c1', input: { thresholdUnits: 12, enabled: true } },
    });
  });

  it('is read-only for a user who cannot manage the client', () => {
    render(<StockRulesCard clients={clients} canEdit={false} />);

    expect(screen.getByLabelText('Default low-stock threshold in units')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Disable' })).toBeDisabled();
    expect(screen.queryByLabelText('Product or variant id')).not.toBeInTheDocument();
    expect(
      screen.getByText("Only owners and admins of this client's organization can change stock thresholds."),
    ).toBeInTheDocument();
  });

  it('runs the stock check on demand and reports what it did', async () => {
    const user = userEvent.setup();
    mutations.set(RUN_STOCK_ALERT_CHECK, vi.fn().mockResolvedValue({
      data: { runStockAlertCheck: { clientsChecked: 2, opened: 1, refreshed: 0, resolved: 3, failed: 0 } },
    }));
    render(<StockRulesCard clients={clients} canEdit />);

    await user.click(screen.getByRole('button', { name: 'Check stock now' }));

    expect(mutations.get(RUN_STOCK_ALERT_CHECK)).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('1 opened, 3 resolved, 2 checked.');
  });

  it('reports a failed check without losing the thresholds on screen', async () => {
    const user = userEvent.setup();
    mutations.set(RUN_STOCK_ALERT_CHECK, vi.fn().mockRejectedValue(new Error('offline')));
    render(<StockRulesCard clients={clients} canEdit />);

    await user.click(screen.getByRole('button', { name: 'Check stock now' }));

    expect(screen.getByRole('status')).toHaveTextContent("Couldn't check stock — try again.");
    expect(screen.getByLabelText('Default low-stock threshold in units')).toHaveValue(12);
  });

  it('prompts for a client when the agency has none', () => {
    render(<StockRulesCard clients={[]} canEdit />);

    expect(screen.getByText('Add a client before setting stock thresholds.')).toBeInTheDocument();
  });
});
