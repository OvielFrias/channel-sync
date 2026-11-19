import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OAuthAuthorizationRequest } from '@/types';
import { OAuthConsentView } from './OAuthConsentView';

let request: OAuthAuthorizationRequest | null;
let presenting: boolean;
const queried = vi.fn();
const approve = vi.fn();
const deny = vi.fn();
const assign = vi.fn();

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', email: 'alice@example.test', role: 'USER' } }) }));
vi.mock('@/context/DemoModeContext', () => ({ useDemoMode: () => ({ on: presenting }) }));
vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (_query: unknown, options: { skip?: boolean; variables: unknown }) => {
      if (!options.skip) queried(options.variables);
      return { data: options.skip ? undefined : { oauthAuthorizationRequest: request }, loading: false };
    },
    useMutation: (mutation: { definitions: { name?: { value: string } }[] }) =>
      [mutation.definitions[0].name?.value === 'ApproveOAuthAuthorization' ? approve : deny, { loading: false }],
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  presenting = false;
  window.history.replaceState({}, '', '/consent?request=req-1');
  vi.stubGlobal('location', { ...window.location, search: '?request=req-1', assign });
  request = {
    clientName: 'Claude', redirectHost: 'claude.ai', scopes: ['mcp'],
    expiresAt: '2026-11-13T19:00:00.000Z', consentToken: 'csrf-1',
  };
  approve.mockResolvedValue({ data: { approveOAuthAuthorization: 'https://api.example.test/oauth/complete?request=req-1&approval=a1' } });
  deny.mockResolvedValue({ data: { denyOAuthAuthorization: 'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s1' } });
});
afterEach(() => vi.unstubAllGlobals());

describe('OAuthConsentView', () => {
  it('shows the app as unverified with where the browser goes next and what it can do', () => {
    render(<OAuthConsentView />);
    expect(queried).toHaveBeenCalledWith({ id: 'req-1' });
    expect(screen.getByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('Unverified')).toBeInTheDocument();
    expect(screen.getByText(/has not checked who runs it/)).toBeInTheDocument();
    expect(screen.getByText(/If someone sent you this link, choose Deny/)).toBeInTheDocument();
    expect(screen.getByText('claude.ai')).toBeInTheDocument();
    expect(screen.getByText(/See and work with the clients and data you can open/)).toBeInTheDocument();
    expect(screen.getByText(/Signed in as alice@example.test/)).toBeInTheDocument();
  });

  it('approves with the consent token and sends the browser to the API to finish there', async () => {
    render(<OAuthConsentView />);
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(approve).toHaveBeenCalledWith({ variables: { id: 'req-1', consentToken: 'csrf-1' } });
    expect(assign).toHaveBeenCalledWith('https://api.example.test/oauth/complete?request=req-1&approval=a1');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
  });

  it('denies with the consent token and sends the browser back with access_denied', async () => {
    render(<OAuthConsentView />);
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(deny).toHaveBeenCalledWith({ variables: { id: 'req-1', consentToken: 'csrf-1' } });
    expect(approve).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith('https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s1');
  });

  it('keeps the user on the page with the error when approving fails', async () => {
    approve.mockRejectedValue(new Error('This consent page is out of date. Start again from Claude.'));
    render(<OAuthConsentView />);
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(screen.getByRole('alert')).toHaveTextContent('out of date');
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('says an expired or used request has to start again from Claude', () => {
    request = null;
    render(<OAuthConsentView />);
    expect(screen.getByText(/expired or was already used/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
  });

  it('refuses to load inside a frame, so it cannot be clickjacked', () => {
    vi.stubGlobal('top', {});
    render(<OAuthConsentView />);
    expect(screen.getByText(/cannot be shown inside another site/)).toBeInTheDocument();
    expect(queried).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
  });

  it('asks to turn presentation mode off instead of loading the request', () => {
    presenting = true;
    render(<OAuthConsentView />);
    expect(screen.getByText(/Turn off presentation mode/)).toBeInTheDocument();
    expect(queried).not.toHaveBeenCalled();
  });

  it('sets a no-referrer policy while it is open', () => {
    const { unmount } = render(<OAuthConsentView />);
    expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    unmount();
    expect(document.head.querySelector('meta[name="referrer"]')).toBeNull();
  });
});
