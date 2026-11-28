import { MockedProvider } from '@apollo/client/testing/react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraphQLError } from 'graphql';
import { expect, it } from 'vitest';
import { GET_SHOPIFY_INVENTORY } from '@/lib/graphql';
import type { Integration, ShopifyInventoryPage } from '@/types';
import { InventoryTab } from './InventoryTab';

const store: Integration = {
  id: 'shop', clientId: 'client', platform: 'shopify', sourceAccountId: 'test.myshopify.com', sourceTimezone: 'UTC',
  enabled: true, connectionStatus: 'connected', installUrl: null,
};
const variables = {
  integrationId: store.id, first: 25, search: '', stock: 'ALL', tracking: 'ALL',
  sort: { key: 'default', dir: 'asc' }, variantId: null,
};
const item = (name: string) => ({
  productId: 'p-' + name, variantId: 'v-' + name, productTitle: name, variantTitle: 'Default Title',
  sku: 'SKU-' + name, tracked: true, quantity: 1, stockPlan: null,
});
const caps = Array.from({ length: 25 }, (_, index) => item('Cap ' + index));
const belt = item('Belt');
const cursor = 'offset:25:catalogue';
const request = (vars: object) => ({ query: GET_SHOPIFY_INVENTORY, variables: vars });
const response = (items: ShopifyInventoryPage['items'], nextCursor: string | null) => ({
  data: { shopifyInventory: {
    items, nextCursor, totalCount: 26, filteredCount: 26, truncated: false,
    needsReorderCount: null, nextStockOut: null, runwayAvailable: false, computedAt: null,
  } },
});

it('uses server totals, appends the next page, and requests a fresh first page when sorting changes', async () => {
  render(
    <MockedProvider mocks={[
      { request: request(variables), result: response(caps, cursor) },
      { request: request({ ...variables, after: cursor }), result: response([belt], null) },
      { request: request({ ...variables, sort: { key: 'product', dir: 'asc' } }), result: response([belt, ...caps.slice(0, 24)], cursor) },
    ]}>
      <InventoryTab integrations={[store]} />
    </MockedProvider>,
  );

  expect(await screen.findByText('26 variants')).toBeInTheDocument();
  expect(screen.queryByText('Belt')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('Belt')).toBeInTheDocument();
  expect(screen.getAllByRole('row')).toHaveLength(27);
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'Product' }));
  await waitFor(() => expect(screen.getAllByRole('row')[1]).toHaveTextContent('Belt'));
  expect(screen.getAllByRole('row')).toHaveLength(26);
  expect(screen.getByRole('button', { name: 'Load more' })).toBeInTheDocument();
});

it('starts at the current first page when live inventory changes during pagination', async () => {
  const secondCursor = 'offset:50:catalogue';
  render(
    <MockedProvider mocks={[
      { request: request(variables), result: response(caps, cursor) },
      { request: request({ ...variables, after: cursor }), result: response([belt], secondCursor) },
      { request: request({ ...variables, after: secondCursor }), result: {
        errors: [new GraphQLError('Inventory changed while paging', { extensions: { code: 'INVENTORY_CURSOR_EXPIRED' } })],
      } },
      { request: request(variables), delay: 300, result: response([item('Fresh stock')], null) },
    ]}>
      <InventoryTab integrations={[store]} />
    </MockedProvider>,
  );

  await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('Belt')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(screen.queryByText('Belt')).not.toBeInTheDocument());
  expect(await screen.findByText('Fresh stock')).toBeInTheDocument();
  expect(screen.getAllByRole('row')).toHaveLength(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByText('Inventory changed in Shopify, so the list was reloaded from the top.')).toBeInTheDocument();
});

it('shows forecast unavailable when the selected store has no snapshot coverage in Needs reorder', async () => {
  render(
    <MockedProvider mocks={[{
      request: request({ ...variables, stock: 'REORDER', sort: null }),
      result: { data: { shopifyInventory: {
        ...response([], null).data.shopifyInventory,
        totalCount: 1, filteredCount: 0, computedAt: '2026-10-22T05:00:00Z',
      } } },
    }]}>
      <InventoryTab integrations={[store]} stockPlanning={{ reorderOnly: true, setReorderOnly: () => {} }} />
    </MockedProvider>,
  );

  expect(await screen.findByText('Sales forecast unavailable.')).toBeInTheDocument();
  expect(screen.queryByText('No matching products found.')).not.toBeInTheDocument();
});
