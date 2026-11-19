import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { DemoModeProvider } from '@/context/DemoModeContext';
import { demoStockAlerts } from '@/lib/demoData';
import { DEMO_BLOCKED_MESSAGE, handleDemoOperation, storeDemoMode } from '@/lib/demoMode';
import { ROUTES } from '@/lib/routes';
import { NotificationCenter } from './NotificationCenter';
import { PresentationBanner } from './PresentationBanner';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ isLoggedIn: true }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  storeDemoMode(false);
  window.history.replaceState({}, '', '/');
});

it('opens the sample notification destination without a mutation or blocked-change banner', async () => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  storeDemoMode(true);
  const [alert] = demoStockAlerts();
  const mutations: string[] = [];
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink((operation, forward) => {
      if (operation.operationType === 'mutation') mutations.push(operation.operationName ?? '');
      return handleDemoOperation(operation, forward);
    }),
  });
  const user = userEvent.setup();
  render(
    <ApolloProvider client={client}>
      <DemoModeProvider>
        <PresentationBanner />
        <NotificationCenter />
      </DemoModeProvider>
    </ApolloProvider>,
  );

  await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
  await user.click(screen.getByRole('link', { name: new RegExp(alert!.title) }));

  expect(window.location.pathname).toBe(ROUTES.clientDetail(alert!.clientId));
  expect(mutations).toEqual([]);
  expect(screen.getByRole('status')).toHaveTextContent(/showing sample data/);
  expect(screen.queryByText(DEMO_BLOCKED_MESSAGE)).not.toBeInTheDocument();
});
