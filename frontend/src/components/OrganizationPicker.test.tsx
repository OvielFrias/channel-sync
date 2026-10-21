import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_CLIENTS, GET_CLIENTS_OVERVIEW, GET_ORGANIZATIONS } from '@/lib/graphql';
import { ORGANIZATION_KEY, OrganizationProvider, useOrganization } from '@/context/OrganizationContext';
import { RulesProvider } from '@/context/RulesContext';
import { useClientsHealth } from '@/lib/use-clients-health';
import type { Organization } from '@/types';
import { OrganizationPicker } from './OrganizationPicker';

let organizations: Organization[] = [];
const calls: { query: unknown; variables?: Record<string, unknown> }[] = [];

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ isLoggedIn: true }) }));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { variables?: Record<string, unknown> }) => {
      calls.push({ query, variables: options?.variables });
      if (query === GET_ORGANIZATIONS) return { data: { organizations }, loading: false };
      return { data: undefined, loading: false, refetch: vi.fn() };
    },
  };
});

function org(id: string, name: string, myRole: Organization['myRole'] = 'OWNER'): Organization {
  return { id, name, myRole, createdAt: '2026-10-01T00:00:00.000Z', memberCount: 1, clientCount: 0 };
}

function Selected() {
  const { organizationId } = useOrganization();
  useClientsHealth('30d');
  return <output aria-label="Selected organization">{organizationId}</output>;
}

function renderPicker() {
  return render(
    <RulesProvider>
      <OrganizationProvider>
        <OrganizationPicker />
        <Selected />
      </OrganizationProvider>
    </RulesProvider>,
  );
}

const lastVariables = (query: unknown) => calls.filter((call) => call.query === query).at(-1)?.variables;

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  organizations = [org('org-a', 'Agency A'), org('org-b', 'Agency B', 'ANALYST')];
});

describe('OrganizationPicker', () => {
  it('is hidden for a member of one organization, which is still selected', () => {
    organizations = [org('org-a', 'Agency A')];
    renderPicker();
    expect(screen.queryByRole('combobox', { name: 'Organization' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Selected organization')).toHaveTextContent('org-a');
  });

  it('switches organization, remembers the choice, and scopes the client queries to it', async () => {
    renderPicker();
    const picker = screen.getByRole('combobox', { name: 'Organization' });
    expect(picker).toHaveValue('org-a');
    expect(lastVariables(GET_CLIENTS)).toMatchObject({ organizationId: 'org-a' });

    await userEvent.selectOptions(picker, 'org-b');
    expect(picker).toHaveValue('org-b');
    expect(localStorage.getItem(ORGANIZATION_KEY)).toBe('org-b');
    expect(screen.getByLabelText('Selected organization')).toHaveTextContent('org-b');
    expect(lastVariables(GET_CLIENTS)).toMatchObject({ organizationId: 'org-b' });
    expect(lastVariables(GET_CLIENTS_OVERVIEW)).toMatchObject({ organizationId: 'org-b' });
  });

  it('restores the saved organization and falls back to the first when it is gone', () => {
    localStorage.setItem(ORGANIZATION_KEY, 'org-b');
    const { unmount } = renderPicker();
    expect(screen.getByRole('combobox', { name: 'Organization' })).toHaveValue('org-b');
    unmount();

    localStorage.setItem(ORGANIZATION_KEY, 'org-removed');
    renderPicker();
    expect(screen.getByRole('combobox', { name: 'Organization' })).toHaveValue('org-a');
  });

  it('leaves a client page for the client list, since the client belongs to the old organization', async () => {
    window.history.replaceState({}, '', '/clients/client-1');
    renderPicker();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Organization' }), 'org-b');
    expect(window.location.pathname).toBe('/clients');
  });
});
