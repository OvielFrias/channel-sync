import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from './SettingsView';

vi.mock('./integrations/ConnectionsView', () => ({
  ConnectionsView: () => <div data-testid="connections-view">Connections Section Content</div>,
}));
vi.mock('./settings/MetaAppView', () => ({
  MetaAppView: () => <div data-testid="meta-app-view">Meta app</div>,
}));
vi.mock('./settings/PresentationView', () => ({
  PresentationView: () => <div data-testid="presentation-view">Presentation</div>,
}));

const auth = { isAdmin: true };
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));

function setLocation(path: string) {
  window.history.replaceState({}, '', path);
  window.dispatchEvent(new Event('channel-sync:navigate'));
}

describe('SettingsView', () => {
  beforeEach(() => {
    auth.isAdmin = true;
    setLocation('/settings');
  });

  it('renders Connections for /settings without stacked headers or horizontal tab strip', () => {
    setLocation('/settings');
    render(<SettingsView />);

    expect(screen.getByTestId('connections-view')).toBeInTheDocument();
    // Exactly one page-level title: no redundant Settings PageHeader or section tab strip
    expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: /settings/i })).not.toBeInTheDocument();
  });

  it('renders Connections for /settings/connections', () => {
    setLocation('/settings/connections');
    render(<SettingsView />);

    expect(screen.getByTestId('connections-view')).toBeInTheDocument();
  });

  it('renders Connections for legacy /integrations', () => {
    setLocation('/integrations');
    render(<SettingsView />);

    expect(screen.getByTestId('connections-view')).toBeInTheDocument();
  });

  it('renders the Meta app section for platform admins', () => {
    setLocation('/settings/meta');
    render(<SettingsView />);

    expect(screen.getByTestId('meta-app-view')).toBeInTheDocument();
  });

  it('sends non-admins on /settings to Presentation', () => {
    auth.isAdmin = false;
    setLocation('/settings');
    render(<SettingsView />);

    expect(screen.getByTestId('presentation-view')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings/presentation');
  });

  it('never renders the Meta app section for non-admins', () => {
    auth.isAdmin = false;
    setLocation('/settings/meta');
    render(<SettingsView />);

    expect(screen.queryByTestId('meta-app-view')).not.toBeInTheDocument();
    expect(screen.getByTestId('presentation-view')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings/presentation');
  });

  it('lets non-admins open Connections and Presentation directly', () => {
    auth.isAdmin = false;
    setLocation('/settings/connections');
    const { unmount } = render(<SettingsView />);
    expect(screen.getByTestId('connections-view')).toBeInTheDocument();
    unmount();

    setLocation('/settings/presentation');
    render(<SettingsView />);
    expect(screen.getByTestId('presentation-view')).toBeInTheDocument();
  });
});
