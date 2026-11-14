import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedApp } from '@/types';
import { ConnectedApps } from './ConnectedApps';

let apps: ConnectedApp[];
let connectorUrl: string | null;
const revoke = vi.fn();

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: { connectedApps: apps, mcpConnectorUrl: connectorUrl }, loading: false }),
    useMutation: () => [revoke, { loading: false }],
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  connectorUrl = 'https://api.example.test/mcp';
  apps = [{
    id: 'grant-1', clientName: 'Claude', redirectHost: 'claude.ai',
    createdAt: '2026-11-10T12:00:00.000Z', lastUsedAt: null,
  }];
  revoke.mockResolvedValue({ data: { revokeConnectedApp: true } });
});

describe('ConnectedApps', () => {
  it('shows the connector URL to add in Claude and each connected app with its unverified name', () => {
    render(<ConnectedApps />);
    expect(screen.getByLabelText('MCP connector URL')).toHaveValue('https://api.example.test/mcp');
    expect(screen.getByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('(name not verified)')).toBeInTheDocument();
    expect(screen.getByText(/Returns to claude.ai/)).toBeInTheDocument();
    expect(screen.getByText(/last\s+used never/)).toBeInTheDocument();
  });

  it('guides the user through connecting Claude.ai, Desktop and Claude Code with the connector URL', () => {
    render(<ConnectedApps />);
    expect(screen.getByText(/Settings, Connectors, Add custom connector/)).toBeInTheDocument();
    expect(screen.getByText('claude mcp add --transport http channelsync https://api.example.test/mcp')).toBeInTheDocument();
    expect(screen.getByText(/Owners and admins can also have it approve tags/)).toBeInTheDocument();
  });

  it('revokes an app after confirmation', async () => {
    render(<ConnectedApps />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('It loses access right away.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    expect(revoke).toHaveBeenCalledWith({ variables: { id: 'grant-1' } });
  });

  it('says when no app is connected and when the server has MCP sign-in off', () => {
    apps = [];
    connectorUrl = null;
    render(<ConnectedApps />);
    expect(screen.getByText('No apps are connected.')).toBeInTheDocument();
    expect(screen.getByText(/not set up on this server/)).toBeInTheDocument();
    expect(screen.queryByLabelText('MCP connector URL')).not.toBeInTheDocument();
  });
});
