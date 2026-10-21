import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_META_CONNECTION } from '@/lib/graphql';
import { ConnectionsView } from './ConnectionsView';

// Meta connection controls follow the role in the selected organization, not the platform role.
const organization = { manages: true };
const metaCalls: { variables?: Record<string, unknown>; skip?: boolean }[] = [];

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ isAdmin: false }) }));
vi.mock('@/context/OrganizationContext', () => ({
  useOrganization: () => ({
    organization: { id: 'org-a', name: 'Agency A' }, organizationId: 'org-a', loading: false, manages: organization.manages,
  }),
}));
vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { variables?: Record<string, unknown>; skip?: boolean }) => {
      if (query === GET_META_CONNECTION) metaCalls.push({ variables: options?.variables, skip: options?.skip });
      return { data: undefined, loading: false, refetch: vi.fn() };
    },
    useMutation: () => [vi.fn(), { loading: false }],
  };
});
vi.mock('@/components/MetaConnectionSection', () => ({
  MetaConnectionSection: ({ title }: { title?: string }) => <div>{title}</div>,
}));

beforeEach(() => {
  metaCalls.length = 0;
  window.history.replaceState({}, '', '/settings/connections');
});

describe('ConnectionsView Meta connection', () => {
  it('shows the selected organization\'s Meta connection to its OWNERs and ADMINs', () => {
    organization.manages = true;
    render(<ConnectionsView />);
    expect(screen.getByText('Meta connection for Agency A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add connection/i })).toBeInTheDocument();
    expect(metaCalls.at(-1)).toEqual({ variables: { organizationId: 'org-a' }, skip: false });
  });

  it('hides the Meta connection controls from analysts', () => {
    organization.manages = false;
    render(<ConnectionsView />);
    expect(screen.queryByText('Meta connection for Agency A')).not.toBeInTheDocument();
    expect(screen.getByText(/Only owners and admins of this organization can connect Meta/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add connection/i })).not.toBeInTheDocument();
    expect(metaCalls.at(-1)?.skip).toBe(true);
  });
});
