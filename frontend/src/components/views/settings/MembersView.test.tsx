import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CREATE_ORGANIZATION_INVITE,
  GET_ORGANIZATION_INVITES,
  GET_ORGANIZATION_MEMBERS,
  REMOVE_ORGANIZATION_MEMBER,
  REVOKE_ORGANIZATION_INVITE,
  SET_ORGANIZATION_MEMBER,
} from '@/lib/graphql';
import type { OrganizationRole } from '@/types';
import { MembersView } from './MembersView';

let myRole: OrganizationRole = 'OWNER';
const mutations = new Map<unknown, ReturnType<typeof vi.fn>>();
const queryOptions: { query: unknown; skip?: boolean }[] = [];

vi.mock('@/context/OrganizationContext', () => ({
  useOrganization: () => ({
    organization: { id: 'org-a', name: 'Agency A', myRole },
    organizationId: 'org-a',
    manages: myRole !== 'ANALYST',
  }),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { skip?: boolean }) => {
      queryOptions.push({ query, skip: options?.skip });
      if (options?.skip) return { data: undefined };
      if (query === GET_ORGANIZATION_MEMBERS) {
        return { data: { organizationMembers: [
          { userId: 'u-owner', email: 'owner@example.test', role: 'OWNER', createdAt: '' },
          { userId: 'u-analyst', email: 'analyst@example.test', role: 'ANALYST', createdAt: '' },
        ] } };
      }
      if (query === GET_ORGANIZATION_INVITES) {
        return { data: { organizationInvites: [
          { id: 'inv-1', email: 'pending@example.test', role: 'ADMIN', expiresAt: '2026-10-28T00:00:00.000Z', createdAt: '' },
        ] } };
      }
      return { data: undefined };
    },
    useMutation: (document: unknown) => {
      if (!mutations.has(document)) {
        mutations.set(document, vi.fn().mockResolvedValue({
          data: { createOrganizationInvite: { token: 'one-time-token' } },
        }));
      }
      return [mutations.get(document), { loading: false }];
    },
  };
});

beforeEach(() => {
  myRole = 'OWNER';
  mutations.clear();
  queryOptions.length = 0;
});

const optionValues = (select: HTMLElement) => within(select).getAllByRole('option').map((option) => option.getAttribute('value'));

describe('MembersView', () => {
  it('lists members and pending invites of the selected organization', () => {
    render(<MembersView />);
    expect(screen.getByText('owner@example.test')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Role for analyst@example.test' })).toHaveValue('ANALYST');
    expect(screen.getByText('pending@example.test')).toBeInTheDocument();
  });

  it('creates an invite for the selected organization and shows a copyable link', async () => {
    const user = userEvent.setup();
    // After setup, which installs its own clipboard stub.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<MembersView />);

    await user.type(screen.getByLabelText('Email address'), 'new@example.test');
    await user.selectOptions(screen.getByLabelText('Role'), 'ADMIN');
    await user.click(screen.getByRole('button', { name: 'Create invite link' }));

    expect(mutations.get(CREATE_ORGANIZATION_INVITE)).toHaveBeenCalledWith({
      variables: { organizationId: 'org-a', email: 'new@example.test', role: 'ADMIN' },
    });
    const link = `${window.location.origin}/invite#one-time-token`;
    expect(screen.getByLabelText('Invite link')).toHaveValue(link);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(link);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('changes roles, revokes invites and removes members in the selected organization', async () => {
    const user = userEvent.setup();
    render(<MembersView />);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Role for analyst@example.test' }), 'ADMIN');
    expect(mutations.get(SET_ORGANIZATION_MEMBER)).toHaveBeenCalledWith({
      variables: { organizationId: 'org-a', email: 'analyst@example.test', role: 'ADMIN' },
    });

    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(mutations.get(REVOKE_ORGANIZATION_INVITE)).toHaveBeenCalledWith({ variables: { id: 'inv-1' } });

    const analystRow = screen.getByText('analyst@example.test').closest('li')!;
    await user.click(within(analystRow).getByRole('button', { name: 'Remove' }));
    await user.click(screen.getByRole('button', { name: 'Remove member' }));
    expect(mutations.get(REMOVE_ORGANIZATION_MEMBER)).toHaveBeenCalledWith({
      variables: { organizationId: 'org-a', userId: 'u-analyst' },
    });
  });

  it('does not offer OWNER to an ADMIN or let it change or remove an owner', () => {
    myRole = 'ADMIN';
    render(<MembersView />);
    expect(optionValues(screen.getByLabelText('Role'))).toEqual(['ADMIN', 'ANALYST']);
    expect(optionValues(screen.getByRole('combobox', { name: 'Role for analyst@example.test' }))).toEqual(['ADMIN', 'ANALYST']);
    // The owner's role is shown but an admin can neither change it nor remove the owner.
    expect(screen.queryByRole('combobox', { name: 'Role for owner@example.test' })).not.toBeInTheDocument();
    const ownerRow = screen.getByText('owner@example.test').closest('li')!;
    expect(within(ownerRow).queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    const analystRow = screen.getByText('analyst@example.test').closest('li')!;
    expect(within(analystRow).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  it('hides member management from an ANALYST and does not load members or invites', () => {
    myRole = 'ANALYST';
    render(<MembersView />);
    expect(screen.getByText(/Only owners and admins/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText('owner@example.test')).not.toBeInTheDocument();
    expect(queryOptions.every((call) => call.skip)).toBe(true);
  });
});
