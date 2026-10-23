import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';
import { SettingsView } from './views/SettingsView';
import { RulesProvider } from '@/context/RulesContext';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', email: 'admin@example.com', role: 'ADMIN' },
    loading: false,
    error: null,
    isAdmin: true,
    isLoggedIn: true,
    login: vi.fn(),
    signup: vi.fn(),
    loginDemo: vi.fn(),
    logout: vi.fn(),
    refetchUser: vi.fn(),
  }),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: undefined, loading: false, error: undefined }),
    useMutation: () => [vi.fn(), { loading: false }],
  };
});

vi.mock('@/components/NotificationCenter', () => ({
  NotificationCenter: () => null,
}));

vi.mock('@/components/MetaConnectionSection', () => ({
  MetaConnectionSection: ({ title }: { title?: string }) => <div>{title ?? 'Meta Connection'}</div>,
}));

vi.mock('./views/integrations/ShopifyAppPanel', () => ({
  ShopifyAppPanel: () => <div>Shopify App Panel</div>,
}));

function setLocation(path: string) {
  window.history.replaceState({}, '', path);
  window.dispatchEvent(new Event('channel-sync:navigate'));
}

describe('AppShell navigation', () => {
  beforeEach(() => {
    setLocation('/clients');
  });

  it('shows a Settings gear instead of an Integrations nav item', () => {
    render(
      <RulesProvider>
        <AppShell>
          <div>Content</div>
        </AppShell>
      </RulesProvider>,
    );

    expect(screen.queryByRole('link', { name: /integrations/i })).not.toBeInTheDocument();

    const settingsLinks = screen.getAllByRole('link', { name: 'Settings' });
    expect(settingsLinks.length).toBeGreaterThan(0);
    for (const link of settingsLinks) {
      expect(link).toHaveAttribute('href', '/settings');
    }
  });

  it('on /settings/connections the desktop sidebar shows "Back to app" and a Settings nav with Connections marked aria-current="page", and does NOT show main NAV_ITEMS', () => {
    setLocation('/settings/connections');
    render(
      <RulesProvider>
        <AppShell>
          <div>Settings Content</div>
        </AppShell>
      </RulesProvider>,
    );

    const sidebar = screen.getByTestId('desktop-sidebar');
    const backLink = within(sidebar).getByRole('link', { name: /back to app/i });
    expect(backLink).toHaveAttribute('href', '/');

    const settingsNav = within(sidebar).getByRole('navigation', { name: 'Settings' });
    const connectionsLink = within(settingsNav).getByRole('link', { name: 'Connections' });
    expect(connectionsLink).toHaveAttribute('href', '/settings/connections');
    expect(connectionsLink).toHaveAttribute('aria-current', 'page');

    // Does NOT show the main NAV_ITEMS or Developer link in the sidebar
    expect(within(sidebar).queryByRole('link', { name: 'Overview' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('link', { name: 'Clients' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('link', { name: 'Trends' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('link', { name: 'Alerts' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('link', { name: 'Developer' })).not.toBeInTheDocument();

    // The gear button should look active
    const gear = within(sidebar).getByRole('link', { name: 'Settings' });
    expect(gear).toHaveAttribute('aria-current', 'page');
  });

  it('on / the normal nav shows and the settings nav does not', () => {
    setLocation('/');
    render(
      <RulesProvider>
        <AppShell>
          <div>Home Content</div>
        </AppShell>
      </RulesProvider>,
    );

    const sidebar = screen.getByTestId('desktop-sidebar');

    // Normal nav items are present
    const overviewLink = within(sidebar).getByRole('link', { name: 'Overview' });
    expect(overviewLink).toHaveAttribute('aria-current', 'page');
    expect(within(sidebar).getByRole('link', { name: 'Clients' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('link', { name: 'Trends' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('link', { name: 'Alerts' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('link', { name: 'Developer' })).toBeInTheDocument();

    // Settings nav and Back to app link are NOT present
    expect(within(sidebar).queryByRole('navigation', { name: 'Settings' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('link', { name: /back to app/i })).not.toBeInTheDocument();

    // Settings gear is not marked aria-current
    const gear = within(sidebar).getByRole('link', { name: 'Settings' });
    expect(gear).not.toHaveAttribute('aria-current');
  });

  it('swaps to settings sidebar on /settings and legacy /integrations', () => {
    for (const path of ['/settings', '/integrations']) {
      setLocation(path);
      const { unmount } = render(
        <RulesProvider>
          <AppShell>
            <div>Content</div>
          </AppShell>
        </RulesProvider>,
      );

      const sidebar = screen.getByTestId('desktop-sidebar');
      expect(within(sidebar).getByRole('link', { name: /back to app/i })).toBeInTheDocument();

      const settingsNav = within(sidebar).getByRole('navigation', { name: 'Settings' });
      const connectionsLink = within(settingsNav).getByRole('link', { name: 'Connections' });
      expect(connectionsLink).toHaveAttribute('aria-current', 'page');
      expect(within(sidebar).queryByRole('link', { name: 'Overview' })).not.toBeInTheDocument();

      unmount();
    }
  });

  it('renders Connections inside the settings layout on /settings and legacy /integrations', () => {
    for (const path of ['/settings', '/integrations']) {
      setLocation(path);
      const { unmount } = render(
        <RulesProvider>
          <AppShell>
            <SettingsView />
          </AppShell>
        </RulesProvider>,
      );

      const sidebar = screen.getByTestId('desktop-sidebar');
      expect(within(sidebar).getByRole('link', { name: /back to app/i })).toBeInTheDocument();
      expect(within(sidebar).getByRole('navigation', { name: 'Settings' })).toBeInTheDocument();

      // Content area renders Connections heading and description
      expect(screen.getByRole('heading', { name: 'Connections' })).toBeInTheDocument();
      expect(
        screen.getByText(/Agency accounts and each client/i),
      ).toBeInTheDocument();

      unmount();
    }
  });

  it('provides mobile settings header on settings paths and MoreSheet has a Settings row', async () => {
    setLocation('/settings/connections');
    const user = userEvent.setup();

    render(
      <RulesProvider>
        <AppShell>
          <div>Settings Content</div>
        </AppShell>
      </RulesProvider>,
    );

    // Mobile header shows "Back to app" and compact pill list
    const mobileNav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(mobileNav).getByRole('link', { name: 'Connections' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // MoreSheet replaces Connections with Settings linking to /settings
    const moreButton = screen.getByRole('button', { name: /more/i });
    await user.click(moreButton);

    const sheetContent = await screen.findByRole('dialog');
    const settingsRow = within(sheetContent).getByRole('link', { name: 'Settings' });
    expect(settingsRow).toHaveAttribute('href', '/settings');
    expect(within(sheetContent).queryByRole('link', { name: 'Connections' })).not.toBeInTheDocument();
  });
});
