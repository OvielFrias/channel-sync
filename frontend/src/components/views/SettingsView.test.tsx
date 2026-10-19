import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from './SettingsView';

vi.mock('./integrations/ConnectionsView', () => ({
  ConnectionsView: () => <div data-testid="connections-view">Connections Section Content</div>,
}));

function setLocation(path: string) {
  window.history.replaceState({}, '', path);
  window.dispatchEvent(new Event('channel-sync:navigate'));
}

describe('SettingsView', () => {
  beforeEach(() => {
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
});
