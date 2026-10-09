import { useState } from 'react';
import { gql } from '@apollo/client';
import { useQuery } from '@apollo/client/react';
import { Card } from './components/ui';

// Test page for the Shopify connector (issue #2): pick a connected store and see its live orders.
// Uses the login saved by the main page, so log in at / first.

interface Client { id: string; name: string }
interface Integration { id: string; platform: string; sourceAccountId: string }
interface ShopifyOrder {
  id: string; name: string; createdAt: string; financialStatus: string | null;
  totalPrice: string; totalDiscounts: string; currency: string;
}

const CLIENTS = gql`query { clients { id name } }`;
const INTEGRATIONS = gql`query($clientId: ID!) { integrations(clientId: $clientId) { id platform sourceAccountId } }`;
const SHOPIFY_ORDERS = gql`query($integrationId: ID!) {
  shopifyOrders(integrationId: $integrationId, first: 25) { id name createdAt financialStatus totalPrice totalDiscounts currency }
}`;

// Display only: amounts stay decimal strings everywhere else.
function formatMoney(amount: string, currency: string) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(amount));
}

const selectClass = 'rounded-md border border-neutral-300 px-3 py-2 text-sm';

export default function ShopifyPage() {
  const [clientId, setClientId] = useState('');
  const [integrationId, setIntegrationId] = useState('');

  const clients = useQuery<{ clients: Client[] }>(CLIENTS);
  const integrations = useQuery<{ integrations: Integration[] }>(INTEGRATIONS, { variables: { clientId }, skip: !clientId });
  const orders = useQuery<{ shopifyOrders: ShopifyOrder[] }>(SHOPIFY_ORDERS, { variables: { integrationId }, skip: !integrationId });

  const stores = integrations.data?.integrations.filter(integration => integration.platform === 'shopify') ?? [];
  const error = clients.error ?? integrations.error ?? orders.error;

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6">
      <h1 className="text-2xl font-bold">Shopify connector test</h1>
      <Card>
        <div className="flex flex-wrap gap-2">
          <select className={selectClass} value={clientId} onChange={event => { setClientId(event.target.value); setIntegrationId(''); }}>
            <option value="">Choose a client</option>
            {clients.data?.clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select>
          <select className={selectClass} value={integrationId} disabled={!stores.length} onChange={event => setIntegrationId(event.target.value)}>
            <option value="">{clientId && !stores.length ? 'No Shopify stores' : 'Choose a store'}</option>
            {stores.map(store => <option key={store.id} value={store.id}>{store.sourceAccountId}</option>)}
          </select>
        </div>
        {error && <p className="mt-3 text-sm text-red-600">{error.message} (logged in at <a className="underline" href="/">/</a>?)</p>}
      </Card>

      {orders.loading && <Card><p className="text-sm">Loading orders from Shopify…</p></Card>}
      {orders.data && (
        <Card>
          <table className="w-full text-left text-sm">
            <thead className="text-neutral-500">
              <tr><th className="py-1">Order</th><th>Created</th><th>Status</th><th className="text-right">Discounts</th><th className="text-right">Total</th></tr>
            </thead>
            <tbody>
              {orders.data.shopifyOrders.map(order => (
                <tr key={order.id} className="border-t border-neutral-100">
                  <td className="py-1 font-medium">{order.name}</td>
                  <td>{new Date(order.createdAt).toLocaleString()}</td>
                  <td>{order.financialStatus ?? '—'}</td>
                  <td className="text-right">{formatMoney(order.totalDiscounts, order.currency)}</td>
                  <td className="text-right">{formatMoney(order.totalPrice, order.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!orders.data.shopifyOrders.length && <p className="text-sm">No orders in the last 60 days.</p>}
        </Card>
      )}
    </div>
  );
}
