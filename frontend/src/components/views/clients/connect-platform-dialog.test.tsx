import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECT_SHOPIFY_STORE, GET_SHOPIFY_SETUP } from '@/lib/graphql';
import type { Client, ShopifySetup } from '@/types';
import { ConnectPlatformDialog } from './connect-platform-dialog';

const mockUseQuery = vi.fn();
const connectShopifyStore = vi.fn();

let mockSetup: ShopifySetup;

const client: Client = { id: 'client-1', name: 'Acme', reportingTimezone: 'UTC' };

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ isAdmin: true }),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { skip?: boolean }) => mockUseQuery(query, options),
    useMutation: (query: unknown) =>
      query === CONNECT_SHOPIFY_STORE
        ? [connectShopifyStore, { loading: false }]
        : [vi.fn(), { loading: false }],
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  mockSetup = {
    platformAppConfigured: true,
    oauthPublicUrl: 'https://oauth.example.com',
    appUrl: 'https://oauth.example.com/shopify',
    redirectUrl: 'https://oauth.example.com/shopify/callback',
    webhookUrl: 'https://oauth.example.com/shopify/webhooks',
  };
  connectShopifyStore.mockResolvedValue({
    data: {
      connectShopifyStore: {
        id: 'int-1',
        clientId: client.id,
        platform: 'shopify',
        sourceAccountId: 'acme.myshopify.com',
        sourceTimezone: 'UTC',
        enabled: true,
        connectionStatus: 'awaiting_install',
        installUrl: 'https://oauth.example.com/shopify/install?shop=acme.myshopify.com',
      },
    },
  });

  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean }) => {
    if (options?.skip) {
      return { data: undefined, loading: false, error: undefined, refetch: vi.fn() };
    }
    if (query === GET_SHOPIFY_SETUP) {
      return { data: { shopifySetup: mockSetup }, loading: false, error: undefined };
    }
    return { data: undefined, loading: false, error: undefined };
  });
});

function renderDialog(onSaved = vi.fn()) {
  render(<ConnectPlatformDialog client={client} onClose={vi.fn()} onSaved={onSaved} />);
  return onSaved;
}

describe('ConnectPlatformDialog Shopify flow', () => {
  it('creates an install link with the platform app and hides custom credentials by default', async () => {
    const user = userEvent.setup();
    const onSaved = renderDialog();

    expect(screen.queryByLabelText(/app client secret/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/app client id/i)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/store domain/i), 'acme.myshopify.com');
    await user.click(screen.getByRole('button', { name: /create install link/i }));

    await waitFor(() => expect(connectShopifyStore).toHaveBeenCalledTimes(1));
    const variables = connectShopifyStore.mock.calls[0][0].variables as Record<string, unknown>;
    expect(variables).toEqual({
      clientId: 'client-1',
      shop: 'acme.myshopify.com',
      sourceTimezone: 'UTC',
    });
    expect(variables).not.toHaveProperty('appClientId');
    expect(variables).not.toHaveProperty('appClientSecret');

    expect(await screen.findByText('Send this link to the merchant')).toBeInTheDocument();
    expect(
      screen.getByText('https://oauth.example.com/shopify/install?shop=acme.myshopify.com'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy link/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onSaved).toHaveBeenCalledWith(expect.stringMatching(/send the install link/i));
  });

  it('reveals optional custom app credentials when the platform app exists', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole('button', { name: /custom app instead/i }));

    expect(screen.getByLabelText(/app client id/i)).not.toBeRequired();
    expect(screen.getByLabelText(/app client secret/i)).not.toBeRequired();
  });

  it('requires and sends the store custom app credentials when no platform app is configured', async () => {
    mockSetup = {
      platformAppConfigured: false,
      oauthPublicUrl: 'https://oauth.example.com',
      appUrl: null,
      redirectUrl: null,
      webhookUrl: null,
    };
    const user = userEvent.setup();
    renderDialog();

    expect(screen.getByText(/shopify dev dashboard/i)).toBeInTheDocument();
    const clientId = screen.getByLabelText(/app client id/i);
    const secret = screen.getByLabelText(/app client secret/i);
    expect(clientId).toBeRequired();
    expect(secret).toBeRequired();
    expect(secret).toHaveAttribute('type', 'password');
    expect(secret).toHaveAttribute('autocomplete', 'off');

    await user.type(screen.getByLabelText(/store domain/i), 'acme');
    await user.type(clientId, 'app-id-123');
    await user.type(secret, 'super-secret');
    await user.click(screen.getByRole('button', { name: /create install link/i }));

    await waitFor(() => expect(connectShopifyStore).toHaveBeenCalledTimes(1));
    expect(connectShopifyStore.mock.calls[0][0].variables).toEqual({
      clientId: 'client-1',
      shop: 'acme',
      sourceTimezone: 'UTC',
      appClientId: 'app-id-123',
      appClientSecret: 'super-secret',
    });
  });

  it('clears the secret after the server rejects the credentials', async () => {
    mockSetup = {
      platformAppConfigured: false,
      oauthPublicUrl: 'https://oauth.example.com',
      appUrl: null,
      redirectUrl: null,
      webhookUrl: null,
    };
    connectShopifyStore.mockRejectedValueOnce(new Error('Invalid app credentials'));
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText(/store domain/i), 'acme');
    await user.type(screen.getByLabelText(/app client id/i), 'app-id-123');
    await user.type(screen.getByLabelText(/app client secret/i), 'super-secret');
    await user.click(screen.getByRole('button', { name: /create install link/i }));

    expect(await screen.findByText(/invalid app credentials/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/app client secret/i)).toHaveValue('');
  });

  it('warns when the server cannot build an install link', async () => {
    connectShopifyStore.mockResolvedValueOnce({
      data: {
        connectShopifyStore: {
          id: 'int-1',
          clientId: client.id,
          platform: 'shopify',
          sourceAccountId: 'acme.myshopify.com',
          sourceTimezone: 'UTC',
          enabled: true,
          connectionStatus: 'not_registered',
          installUrl: null,
        },
      },
    });
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText(/store domain/i), 'acme');
    await user.click(screen.getByRole('button', { name: /create install link/i }));

    expect(await screen.findByText(/SHOPIFY_OAUTH_PUBLIC_URL/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /copy link/i })).not.toBeInTheDocument();
  });
});
