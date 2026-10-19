import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';
import { RulesProvider } from '@/context/RulesContext';

const mockUseAuth = vi.fn();

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: { clients: [] } }),
    useMutation: () => [vi.fn(), { loading: false }],
  };
});

vi.mock('@/components/NotificationCenter', () => ({
  NotificationCenter: () => null,
}));

function authState(overrides: Record<string, unknown> = {}) {
  return {
    user: { id: '1', email: 'user@example.com', role: 'USER' },
    loading: false,
    error: null,
    isAdmin: false,
    isLoggedIn: true,
    login: vi.fn(),
    signup: vi.fn(),
    loginDemo: vi.fn(),
    logout: vi.fn(),
    refetchUser: vi.fn(),
    ...overrides,
  };
}

describe('AppShell auth actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/clients');
  });

  it('redirects to /login after logout', async () => {
    const logout = vi.fn();
    mockUseAuth.mockReturnValue(authState({ logout }));
    const user = userEvent.setup();

    render(
      <RulesProvider>
        <AppShell>
          <div>Content</div>
        </AppShell>
      </RulesProvider>,
    );

    await user.click(screen.getAllByLabelText('Log out')[0]);
    expect(logout).toHaveBeenCalled();
    expect(window.location.pathname).toBe('/login');
  });
});
