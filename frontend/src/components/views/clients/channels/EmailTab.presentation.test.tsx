import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { addDays, isoDay } from '@/lib/demoBrands';
import { demoClients } from '@/lib/demoData';
import { demoEmailPerformance } from '@/lib/demoEmail';
import { handleDemoOperation, storeDemoMode } from '@/lib/demoMode';
import { ConnectedApps } from '@/components/views/settings/ConnectedApps';
import { EmailTab } from './EmailTab';

afterEach(() => storeDemoMode(false));

function renderWithSampleData(ui: React.ReactNode) {
  storeDemoMode(true);
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink((operation, forward) => handleDemoOperation(operation, forward)),
  });
  return render(<ApolloProvider client={client}>{ui}</ApolloProvider>);
}

it('shows a sample email account with insights, tag states and the email itself', async () => {
  const clientId = demoClients.find((client) => client.name.startsWith('Copperleaf'))!.id;
  const to = addDays(isoDay(Date.now()), -1);
  const from = addDays(to, -89);
  renderWithSampleData(<EmailTab clientId={clientId} from={from} to={to} />);

  expect(await screen.findByRole('heading', { name: 'Klaviyo · Copperleaf Coffee Co.' })).toBeInTheDocument();
  expect(screen.queryByText(/No Klaviyo or Omnisend account/)).not.toBeInTheDocument();
  expect(await screen.findByText('Winning combinations')).toBeInTheDocument();
  expect(await screen.findAllByText(/^Designed · Offer · /)).not.toHaveLength(0);
  expect(screen.queryByText(/Tag format, intent and products on more emails/)).not.toBeInTheDocument();

  const [campaigns, automations] = ['Campaigns', 'Automations (flows)'].map((title) => screen.getByRole('heading', { name: title }).closest('section')!);
  expect(within(campaigns).getAllByRole('row').length).toBeGreaterThan(5);
  expect(within(automations).getByText('Abandoned Checkout')).toBeInTheDocument();
  expect(screen.getAllByText('Suggested by Claude').length).toBeGreaterThan(0);

  const [account] = demoEmailPerformance(clientId, from, to);
  const linked = account.campaigns.find((campaign) => campaign.linkHandles.length > 0)!;
  await userEvent.setup().click(within(campaigns).getByRole('button', { name: linked.name! }));
  const frame = await screen.findByTitle(`Email: ${linked.name}`);
  expect(frame.getAttribute('srcdoc')).toContain(`/products/${linked.linkHandles[0]}`);
});

it('shows the sample Claude connector and connected app', async () => {
  renderWithSampleData(<ConnectedApps />);
  expect(await screen.findByRole('textbox', { name: 'MCP connector URL' })).toHaveValue('https://api.example.com/mcp');
  expect(screen.getByText(/Returns to claude\.ai/)).toBeInTheDocument();
});
