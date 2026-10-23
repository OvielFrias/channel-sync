import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONNECT_META,
  DISCONNECT_META,
  GET_ALL_INTEGRATIONS,
  GET_META_AD_ACCOUNTS,
  GET_META_CONNECTION,
  START_META_OAUTH,
} from '@/lib/graphql';
import { MetaConnectionSection } from './MetaConnectionSection';

const queries: { query: unknown; variables?: Record<string, unknown> }[] = [];
const mutations = new Map<unknown, ReturnType<typeof vi.fn>>();
const refetches = new Map<unknown, unknown[] | undefined>();

vi.mock('@/context/OrganizationContext', () => ({ useOrganization: () => ({ organizationId: 'org-a' }) }));
vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { variables?: Record<string, unknown> }) => {
      queries.push({ query, variables: options?.variables });
      if (query === GET_META_CONNECTION) {
        return { data: { metaConnection: { connected: true, name: 'Reader', updatedAt: null, expiresAt: null } }, refetch: vi.fn() };
      }
      return { data: { metaAdAccounts: [] } };
    },
    useMutation: (document: unknown, options?: { refetchQueries?: unknown[] }) => {
      refetches.set(document, options?.refetchQueries);
      if (!mutations.has(document)) mutations.set(document, vi.fn().mockResolvedValue({ data: {} }));
      return [mutations.get(document), { loading: false }];
    },
  };
});

beforeEach(() => {
  queries.length = 0;
  mutations.clear();
});

describe('MetaConnectionSection', () => {
  it('reads the selected organization\'s connection and ad accounts', () => {
    render(<MetaConnectionSection title="Meta connection for Agency A" />);
    expect(screen.getByText('Reader')).toBeInTheDocument();
    for (const query of [GET_META_CONNECTION, GET_META_AD_ACCOUNTS]) {
      expect(queries.find((call) => call.query === query)?.variables).toEqual({ organizationId: 'org-a' });
    }
  });

  it('reconnects, replaces the token and disconnects for the selected organization only', async () => {
    const user = userEvent.setup();
    render(<MetaConnectionSection />);

    await user.click(screen.getByRole('button', { name: 'Reconnect with Facebook' }));
    expect(mutations.get(START_META_OAUTH)).toHaveBeenCalledWith({ variables: { organizationId: 'org-a' } });

    await user.click(screen.getByText(/replace with a system user token/));
    await user.type(screen.getByLabelText('System user access token'), 'test-system-token');
    await user.click(screen.getByRole('button', { name: 'Save token' }));
    expect(mutations.get(CONNECT_META)).toHaveBeenCalledWith({
      variables: { accessToken: 'test-system-token', organizationId: 'org-a' },
    });

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }));
    expect(mutations.get(DISCONNECT_META)).toHaveBeenCalledWith({ variables: { organizationId: 'org-a' } });
  });

  it('refreshes the connection list after connecting or disconnecting, since Meta statuses follow the connection', () => {
    render(<MetaConnectionSection />);
    expect(refetches.get(CONNECT_META)).toContain(GET_ALL_INTEGRATIONS);
    expect(refetches.get(DISCONNECT_META)).toContain(GET_ALL_INTEGRATIONS);
  });
});
