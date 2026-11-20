import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECT_EMAIL_PLATFORM } from '@/lib/graphql';
import type { Client, Integration } from '@/types';
import { ConnectPlatformDialog } from './connect-platform-dialog';

const connectEmailPlatform = vi.fn();
const client: Client = { id: 'client-1', name: 'Acme', reportingTimezone: 'UTC' };

// An organization manager who is not a platform admin.
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ isAdmin: false }),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: undefined, loading: false, error: undefined }),
    useMutation: (query: unknown) =>
      query === CONNECT_EMAIL_PLATFORM ? [connectEmailPlatform, { loading: false }] : [vi.fn(), { loading: false }],
  };
});

beforeEach(() => {
  vi.clearAllMocks();
});

async function chooseKlaviyo(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(screen.getByLabelText(/^platform$/i), 'klaviyo');
}

describe('ConnectPlatformDialog email platforms', () => {
  it('offers Klaviyo and Omnisend to organization managers, without the admin-only Shopify option', () => {
    render(<ConnectPlatformDialog client={client} onClose={vi.fn()} onSaved={vi.fn()} />);
    const options = Array.from(screen.getByLabelText<HTMLSelectElement>(/^platform$/i).options).map((o) => o.value);
    expect(options).toEqual(['meta_ads', 'klaviyo', 'omnisend']);
  });

  it('sends the trimmed key, then reports the connected account', async () => {
    connectEmailPlatform.mockResolvedValue({
      data: { connectEmailPlatform: { id: 'int-1', accountName: 'Acme Klaviyo' } },
    });
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<ConnectPlatformDialog client={client} onClose={vi.fn()} onSaved={onSaved} />);

    await chooseKlaviyo(user);
    const keyField = screen.getByLabelText(/klaviyo api key/i);
    expect(keyField).toHaveAttribute('type', 'password');
    await user.type(keyField, '  pk_test_123  ');
    await user.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Klaviyo connected: Acme Klaviyo.'));
    expect(connectEmailPlatform).toHaveBeenCalledWith({
      variables: { clientId: 'client-1', platform: 'klaviyo', apiKey: 'pk_test_123' },
    });
  });

  it('clears the key field when the provider rejects it', async () => {
    connectEmailPlatform.mockRejectedValue(new Error('Klaviyo rejected this API key.'));
    const user = userEvent.setup();
    render(<ConnectPlatformDialog client={client} onClose={vi.fn()} onSaved={vi.fn()} />);

    await chooseKlaviyo(user);
    await user.type(screen.getByLabelText(/klaviyo api key/i), 'pk_test_bad');
    await user.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByText(/Klaviyo rejected this API key/)).toBeInTheDocument();
    expect(screen.getByLabelText(/klaviyo api key/i)).toHaveValue('');
  });
});

describe('ConnectPlatformDialog with existing connections', () => {
  const connection = (platform: string, clientId = 'client-1'): Integration => ({
    id: `int-${platform}-${clientId}`,
    clientId,
    platform,
    sourceAccountId: `${platform}-account`,
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
  });
  const optionValues = () =>
    Array.from(screen.getByLabelText<HTMLSelectElement>(/^platform$/i).options).map((o) => o.value);

  it('hides both email platforms once one is connected, and says what is already there', () => {
    render(
      <ConnectPlatformDialog
        client={client}
        integrations={[connection('omnisend'), connection('klaviyo', 'other-client')]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    expect(optionValues()).toEqual(['meta_ads']);
    expect(screen.getByText(/Already connected: Omnisend\./)).toBeInTheDocument();
  });

  it('offers nothing when the client has every platform it may connect', () => {
    render(
      <ConnectPlatformDialog
        client={client}
        integrations={[connection('meta_ads'), connection('klaviyo')]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    expect(optionValues()).toEqual([]);
    expect(screen.getByText('Acme has every platform connected.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^connect$/i })).toBeDisabled();
  });
});
