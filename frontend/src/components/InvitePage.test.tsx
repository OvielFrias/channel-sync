import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvitationPreview } from '@/types';
import { InvitePage } from './InvitePage';

let invitation: InvitationPreview | null;
let lookupError: Error | undefined;
let auth: Record<string, unknown>;
const accept = vi.fn();
const select = vi.fn();
const refetch = vi.fn();

vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/context/OrganizationContext', () => ({ useOrganization: () => ({ select }) }));
vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: { invitation }, loading: false, error: lookupError, refetch }),
    useMutation: () => [accept, { loading: false }],
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/invite#tok-123');
  invitation = { organizationName: 'Agency A', email: 'new@example.test', role: 'ANALYST', expiresAt: '', accountExists: false };
  lookupError = undefined;
  auth = {
    user: null, isLoggedIn: false, error: null,
    login: vi.fn().mockResolvedValue(true), logout: vi.fn(), signupWithInvite: vi.fn().mockResolvedValue(true),
  };
  accept.mockResolvedValue({ data: { acceptOrganizationInvite: { id: 'org-a' } } });
  refetch.mockResolvedValue(undefined);
});

describe('InvitePage', () => {
  it('lets a new person set a password with the link token', async () => {
    const user = userEvent.setup();
    render(<InvitePage />);
    expect(screen.getByRole('heading', { name: 'Join Agency A' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('New password'), 'long-enough-1');
    await user.click(screen.getByRole('button', { name: 'Create account and join' }));
    expect(auth.signupWithInvite).toHaveBeenCalledWith('tok-123', 'long-enough-1');
    expect(window.location.pathname).toBe('/');
  });

  it('signs an existing account in as the invited email, then accepts and selects the organization', async () => {
    invitation = { ...invitation!, accountExists: true };
    const user = userEvent.setup();
    render(<InvitePage />);
    await user.type(screen.getByLabelText('Password'), 'existing-pass-1');
    await user.click(screen.getByRole('button', { name: 'Sign in and join' }));
    expect(auth.login).toHaveBeenCalledWith('new@example.test', 'existing-pass-1');
    expect(accept).toHaveBeenCalledWith({ variables: { token: 'tok-123' } });
    expect(select).toHaveBeenCalledWith('org-a');
  });

  it('refuses a signed-in account with a different email and offers to log out', () => {
    auth = { ...auth, isLoggedIn: true, user: { id: 'u', email: 'someone@example.test', role: 'USER' } };
    render(<InvitePage />);
    expect(screen.getByText(/but you are signed in as someone@example.test/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /join/i })).not.toBeInTheDocument();
  });

  it('accepts for a signed-in account whose email matches in another case', async () => {
    auth = { ...auth, isLoggedIn: true, user: { id: 'u', email: 'New@Example.test', role: 'USER' } };
    render(<InvitePage />);
    await userEvent.click(screen.getByRole('button', { name: 'Join Agency A' }));
    expect(accept).toHaveBeenCalledWith({ variables: { token: 'tok-123' } });
  });

  it('explains an invalid or used link', () => {
    invitation = null;
    render(<InvitePage />);
    expect(screen.getByText(/invalid, expired or already used/)).toBeInTheDocument();
  });

  it('offers to retry a failed invitation lookup', async () => {
    invitation = null;
    lookupError = new Error('Network unavailable');
    render(<InvitePage />);

    expect(screen.getByRole('alert')).toHaveTextContent('The invitation could not be loaded.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});
