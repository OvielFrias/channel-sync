import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_ALL_INTEGRATIONS, GET_CLIENTS, GET_ORGANIZATIONS } from '@/lib/graphql';
import type { Client, Integration, Organization } from '@/types';
import { ConnectionsView } from './ConnectionsView';

const mockUseAuth = vi.fn();
const mockUseQuery = vi.fn();
const mockRefetch = vi.fn();

let mockClients: Client[] = [];
let mockIntegrations: Integration[] = [];
let mockOrganizations: Organization[] = [];
let integrationsLoading = false;
let integrationsError: Error | null = null;
const clientCalls: { variables?: { limit?: number } }[] = [];

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { skip?: boolean; variables?: { limit?: number } }) =>
      mockUseQuery(query, options),
    useMutation: () => [vi.fn(), { loading: false }],
    useApolloClient: () => ({ query: vi.fn() }),
  };
});

vi.mock('@/components/MetaConnectionSection', () => ({
  MetaConnectionSection: ({ title }: { title?: string }) => <div>{title ?? 'Connection'}</div>,
}));

vi.mock('./ShopifyAppPanel', () => ({
  ShopifyAppPanel: () => <div>Shopify app panel</div>,
}));

function integration(overrides: Partial<Integration>): Integration {
  return {
    id: 'int-shopify',
    clientId: 'client-1',
    platform: 'shopify',
    sourceAccountId: 'shop.myshopify.com',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clientCalls.length = 0;
  mockClients = [{ id: 'client-1', name: 'Acme', reportingTimezone: 'UTC' }];
  mockIntegrations = [];
  mockOrganizations = [];
  integrationsLoading = false;
  integrationsError = null;
  mockUseAuth.mockReturnValue({ isAdmin: true });
  window.history.replaceState({}, '', '/settings/connections');

  mockUseQuery.mockImplementation(
    (query: unknown, options?: { skip?: boolean; variables?: { limit?: number } }) => {
      if (options?.skip) {
        return { data: undefined, loading: false, error: undefined, refetch: mockRefetch };
      }
      if (query === GET_CLIENTS) {
        clientCalls.push({ variables: options?.variables });
        return { data: { clients: mockClients }, loading: false, error: undefined, refetch: mockRefetch };
      }
      if (query === GET_ORGANIZATIONS) {
        return { data: { organizations: mockOrganizations }, loading: false, error: undefined, refetch: mockRefetch };
      }
      if (query === GET_ALL_INTEGRATIONS) {
        return {
          data: { allIntegrations: mockIntegrations },
          loading: integrationsLoading,
          error: integrationsError,
          refetch: mockRefetch,
        };
      }
      return { data: undefined, loading: false, error: undefined, refetch: mockRefetch };
    },
  );
});

describe('ConnectionsView', () => {
  it('shows a connections empty state and loads every client for name lookups', () => {
    render(<ConnectionsView />);

    expect(screen.getByText('No connections yet')).toBeInTheDocument();
    expect(document.querySelector('.animate-pulse')).not.toBeInTheDocument();
    expect(clientCalls[0]?.variables).toEqual({ limit: 500 });
  });

  it('offers an install link while a store waits for the merchant', async () => {
    const awaiting = integration({
      id: 'int-awaiting',
      sourceAccountId: 'awaiting.myshopify.com',
      connectionStatus: 'awaiting_install',
      installUrl: 'https://oauth.example.com/shopify/install?shop=awaiting.myshopify.com',
    });
    mockIntegrations = [awaiting];
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(<ConnectionsView />);

    expect(screen.getByText('Awaiting merchant install')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open/i })).toHaveAttribute('href', awaiting.installUrl);

    await user.click(screen.getByRole('button', { name: /copy install link/i }));
    expect(writeText).toHaveBeenCalledWith(awaiting.installUrl);
    expect(await screen.findByRole('button', { name: /copied/i })).toBeInTheDocument();
  });

  it('offers Finish setup for a Shopify store that was never registered', () => {
    mockIntegrations = [
      integration({
        id: 'int-new',
        sourceAccountId: 'new-store.myshopify.com',
        connectionStatus: 'not_registered',
      }),
    ];

    render(<ConnectionsView />);

    expect(screen.getByText('Not registered')).toBeInTheDocument();
    expect(screen.getByText(/create a new install link/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /finish setup/i })).toBeInTheDocument();
    expect(screen.queryByText(/shopify:register/i)).not.toBeInTheDocument();
  });

  it('sends View data to the client detail page', async () => {
    mockIntegrations = [integration({ id: 'int-connected' })];
    const user = userEvent.setup();

    render(<ConnectionsView />);

    await user.click(screen.getByRole('button', { name: /view data/i }));
    expect(window.location.pathname).toBe('/clients/client-1');
  });

  it('shows a success banner for the OAuth return and strips the query string', () => {
    window.history.replaceState(
      {},
      '',
      '/settings/connections?shopify=connected&shop=acme.myshopify.com',
    );

    render(<ConnectionsView />);

    expect(screen.getByRole('status')).toHaveTextContent(/shopify connected/i);
    expect(screen.getByRole('status')).toHaveTextContent(/acme\.myshopify\.com/i);
    expect(mockRefetch).toHaveBeenCalled();
    expect(window.location.pathname).toBe('/settings/connections');
    expect(window.location.search).toBe('');
  });

  it('maps an install error reason to a human-readable banner', () => {
    window.history.replaceState(
      {},
      '',
      '/settings/connections?shopify=error&reason=invalid_state',
    );

    render(<ConnectionsView />);

    expect(screen.getByRole('alert')).toHaveTextContent(/install link expired/i);
    expect(window.location.search).toBe('');
  });

  it('shows a banner for the Meta OAuth return and strips the query string', () => {
    window.history.replaceState({}, '', '/settings/connections?meta=connected');

    render(<ConnectionsView />);

    expect(screen.getByRole('status')).toHaveTextContent(/meta connected/i);
    expect(window.location.pathname).toBe('/settings/connections');
    expect(window.location.search).toBe('');
  });

  it('maps a Meta OAuth error reason to a human-readable banner', () => {
    window.history.replaceState({}, '', '/settings/connections?meta=error&reason=denied');

    render(<ConnectionsView />);

    expect(screen.getByRole('alert')).toHaveTextContent(/cancelled or the permissions were declined/i);
    expect(window.location.search).toBe('');
  });

  it('links each client name to the client page', () => {
    mockIntegrations = [integration({ id: 'int-connected' })];

    render(<ConnectionsView />);

    expect(screen.getByRole('link', { name: 'Acme' })).toHaveAttribute('href', '/clients/client-1');
  });

  it('puts needs-action rows first and filters the table to them', async () => {
    mockClients = [
      { id: 'client-1', name: 'Acme', reportingTimezone: 'UTC' },
      { id: 'client-2', name: 'Beta', reportingTimezone: 'UTC' },
    ];
    mockIntegrations = [
      integration({ id: 'int-beta', clientId: 'client-2', sourceAccountId: 'beta.myshopify.com' }),
      integration({ id: 'int-acme', clientId: 'client-1' }),
      integration({
        id: 'int-acme-new',
        clientId: 'client-1',
        platform: 'meta_ads',
        sourceAccountId: 'act_123',
        connectionStatus: 'not_registered',
      }),
    ];
    const user = userEvent.setup();

    const { container } = render(<ConnectionsView />);

    const rowText = () =>
      Array.from(container.querySelectorAll('tbody tr')).map((row) => row.textContent ?? '');
    expect(rowText()[0]).toContain('Acme');
    expect(rowText()[0]).toContain('Not registered');
    expect(rowText()[1]).toContain('Acme');
    expect(rowText()[2]).toContain('Beta');

    await user.click(screen.getByRole('button', { name: 'Needs action (1)' }));
    expect(rowText()).toHaveLength(1);
    expect(rowText()[0]).toContain('act_123');

    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(rowText()).toHaveLength(3);
  });

  it('offers Remove only to owners and admins of the client organization', async () => {
    mockClients = [
      { id: 'client-1', organizationId: 'org-own', name: 'Acme', reportingTimezone: 'UTC' },
      { id: 'client-2', organizationId: 'org-read', name: 'Beta', reportingTimezone: 'UTC' },
    ];
    mockIntegrations = [
      integration({ id: 'int-1', clientId: 'client-1' }),
      integration({ id: 'int-2', clientId: 'client-2', sourceAccountId: 'beta.myshopify.com' }),
    ];
    mockOrganizations = [
      { id: 'org-own', name: 'Own', createdAt: '', myRole: 'OWNER', memberCount: 1, clientCount: 1 },
      { id: 'org-read', name: 'Read', createdAt: '', myRole: 'ANALYST', memberCount: 1, clientCount: 1 },
    ];
    const user = userEvent.setup();

    render(<ConnectionsView />);

    const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
    expect(removeButtons).toHaveLength(1);
    await user.click(removeButtons[0]);
    expect(await screen.findByRole('dialog')).toHaveTextContent(/Remove Shopify shop\.myshopify\.com from Acme/);
    expect(screen.getByRole('dialog')).toHaveTextContent(/cannot be undone/);
  });
});
