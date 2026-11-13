import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationRouter } from './App';
import { RulesProvider } from '@/context/RulesContext';

const mockUseAuth = vi.fn();

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@/components/views/OverviewView', () => ({
  OverviewView: () => <div data-testid="overview-view">Overview</div>,
}));
vi.mock('@/components/views/ClientAccountsView', () => ({
  ClientAccountsView: () => <div data-testid="clients-view">Clients</div>,
}));
vi.mock('@/components/views/ClientDetailView', () => ({
  ClientDetailView: () => <div data-testid="client-detail-view">Client detail</div>,
}));
vi.mock('@/components/views/TrendsView', () => ({
  TrendsView: () => <div data-testid="trends-view">Trends</div>,
}));
vi.mock('@/components/views/AlertsView', () => ({
  AlertsView: () => <div data-testid="alerts-view">Alerts</div>,
}));
vi.mock('@/components/views/SettingsView', () => ({
  SettingsView: () => <div data-testid="settings-view">Settings</div>,
}));
vi.mock('@/components/views/DeveloperView', () => ({
  DeveloperView: () => <div data-testid="developer-view">Developer</div>,
}));

vi.mock('@/components/views/OAuthConsentView', () => ({
  OAuthConsentView: () => <div data-testid="consent-view">Consent</div>,
}));

vi.mock('@/components/LoginPage', () => ({
  LoginPage: () => <div data-testid="login-page">Login</div>,
}));

vi.mock('@/components/AppShell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="app-shell">{children}</div>
  ),
}));

function setLocation(path: string) {
  window.history.replaceState({}, '', path);
  window.dispatchEvent(new Event('channel-sync:navigate'));
}

function renderRouter() {
  return render(
    <RulesProvider>
      <ApplicationRouter />
    </RulesProvider>,
  );
}

function authState(overrides: Partial<ReturnType<typeof mockUseAuth>>) {
  const { loading = false, isLoggedIn = false } = overrides;
  return {
    status: loading ? 'loading' : isLoggedIn ? 'authenticated' : 'unauthenticated',
    user: null,
    loading: false,
    error: null,
    isAdmin: false,
    isLoggedIn: false,
    login: vi.fn(),
    signup: vi.fn(),
    loginDemo: vi.fn(),
    logout: vi.fn(),
    refetchUser: vi.fn(),
    ...overrides,
  };
}

describe('ApplicationRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLocation('/');
  });

  it('shows a loading boundary while session resolves', () => {
    mockUseAuth.mockReturnValue(authState({ loading: true }));
    renderRouter();
    expect(screen.getByTestId('auth-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('overview-view')).not.toBeInTheDocument();
  });

  it('redirects expired sessions to /login with next', async () => {
    mockUseAuth.mockReturnValue(authState({ status: 'expired' }));
    setLocation('/trends');
    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/login');
      expect(window.location.search).toBe('?next=%2Ftrends');
    });
    expect(screen.queryByTestId('trends-view')).not.toBeInTheDocument();
  });

  it('redirects unauthenticated users to /login with next', async () => {
    mockUseAuth.mockReturnValue(authState({ isLoggedIn: false }));
    setLocation('/clients?tab=active');
    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/login');
      expect(window.location.search).toBe('?next=%2Fclients%3Ftab%3Dactive');
    });
    expect(screen.queryByTestId('clients-view')).not.toBeInTheDocument();
  });

  it('renders login on /login when unauthenticated', () => {
    mockUseAuth.mockReturnValue(authState({ isLoggedIn: false }));
    setLocation('/login?next=%2Ftrends');
    renderRouter();
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
  });

  it('does not render protected views while unauthenticated', () => {
    mockUseAuth.mockReturnValue(authState({ isLoggedIn: false }));
    setLocation('/trends');
    renderRouter();
    expect(screen.queryByTestId('trends-view')).not.toBeInTheDocument();
  });

  it('redirects authenticated users away from /login to safe next', async () => {
    mockUseAuth.mockReturnValue(
      authState({
        isLoggedIn: true,
        user: { id: '1', email: 'a@example.com', role: 'ADMIN' },
      }),
    );
    setLocation('/login?next=%2Falerts');
    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/alerts');
    });
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
  });

  it('falls back to home for unsafe next paths', async () => {
    mockUseAuth.mockReturnValue(
      authState({
        isLoggedIn: true,
        user: { id: '1', email: 'a@example.com', role: 'ADMIN' },
      }),
    );
    setLocation('/login?next=%2F%2Fevil.com');
    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
  });

  it('renders the protected shell when authenticated', () => {
    mockUseAuth.mockReturnValue(
      authState({
        isLoggedIn: true,
        user: { id: '1', email: 'a@example.com', role: 'USER' },
      }),
    );
    setLocation('/trends');
    renderRouter();
    expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    expect(screen.getByTestId('trends-view')).toBeInTheDocument();
  });

  it('sends a signed-out user from the consent page to log in, then back to the same request', async () => {
    mockUseAuth.mockReturnValue(authState({ isLoggedIn: false }));
    setLocation('/consent?request=req-1');
    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/login');
      expect(window.location.search).toBe('?next=%2Fconsent%3Frequest%3Dreq-1');
    });
    expect(screen.queryByTestId('consent-view')).not.toBeInTheDocument();
  });

  it('renders the consent page for a signed-in user outside the app shell', () => {
    mockUseAuth.mockReturnValue(
      authState({
        isLoggedIn: true,
        user: { id: '1', email: 'a@example.com', role: 'USER' },
      }),
    );
    setLocation('/consent?request=req-1');
    renderRouter();
    expect(screen.getByTestId('consent-view')).toBeInTheDocument();
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();
  });

  it('renders Settings on both settings routes', () => {
    mockUseAuth.mockReturnValue(
      authState({
        isLoggedIn: true,
        isAdmin: true,
        user: { id: '1', email: 'a@example.com', role: 'ADMIN' },
      }),
    );

    setLocation('/settings');
    const first = renderRouter();
    expect(screen.getByTestId('settings-view')).toBeInTheDocument();
    first.unmount();

    setLocation('/settings/connections');
    renderRouter();
    expect(screen.getByTestId('settings-view')).toBeInTheDocument();
  });

  it('renders Settings → Connections for legacy integration aliases', () => {
    mockUseAuth.mockReturnValue(
      authState({
        isLoggedIn: true,
        isAdmin: true,
        user: { id: '1', email: 'a@example.com', role: 'ADMIN' },
      }),
    );

    for (const path of [
      '/integrations',
      '/integrations/shopify',
      '/integrations/meta',
      '/shopify',
      '/meta-ads',
    ]) {
      setLocation(path);
      const { unmount } = renderRouter();
      expect(screen.getByTestId('settings-view')).toBeInTheDocument();
      unmount();
    }
  });
});
