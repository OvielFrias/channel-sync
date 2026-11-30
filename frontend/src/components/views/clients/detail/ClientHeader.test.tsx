import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Integration } from '@/types';
import { ClientHeader, type ClientHeaderProps } from './ClientHeader';

function props(overrides: Partial<ClientHeaderProps>): ClientHeaderProps {
  return {
    client: { id: 'c1', organizationId: 'o1', name: 'Acme', reportingTimezone: 'UTC' },
    healthStatus: 'stable',
    integrations: [],
    isAdmin: false,
    range: { from: '2026-10-21', to: '2026-11-19', preset: '30d' },
    today: '2026-11-19',
    onSelectRange: vi.fn(),
    onSelectTab: vi.fn(),
    onConnectPlatform: vi.fn(),
    onOpenTimezone: vi.fn(),
    canDelete: false,
    onDeleteClient: vi.fn(),
    ...overrides,
  };
}

describe('ClientHeader delete action', () => {
  it('is hidden without organization owner or admin rights', () => {
    render(<ClientHeader {...props({})} />);
    expect(screen.queryByRole('button', { name: 'Client settings menu' })).not.toBeInTheDocument();
  });

  it('opens the delete confirmation for organization owners and admins', async () => {
    const onDeleteClient = vi.fn();
    const user = userEvent.setup();
    render(<ClientHeader {...props({ canDelete: true, onDeleteClient })} />);

    await user.click(screen.getByRole('button', { name: 'Client settings menu' }));
    expect(screen.queryByText('Reporting timezone')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('menuitem', { name: 'Delete client' }));
    expect(onDeleteClient).toHaveBeenCalledTimes(1);
  });
});

describe('ClientHeader status and connections', () => {
  const metaIntegration: Integration = {
    id: 'int-meta',
    clientId: 'c1',
    platform: 'meta_ads',
    sourceAccountId: 'act_1092837465',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'not_registered',
    installUrl: null,
  };

  it('uses the shared health label and shows every health reason', () => {
    render(
      <ClientHeader
        {...props({
          healthStatus: 'bad',
          healthReasons: [
            'MER 1.5x is below the 2.0x floor',
            'Blended CPA $40.00 is above your $35 ceiling',
          ],
        })}
      />,
    );

    expect(screen.getByText('Needs attention')).toBeInTheDocument();
    expect(screen.getByText(/MER 1\.5x is below/)).toBeInTheDocument();
    expect(screen.getByText(/Blended CPA \$40\.00 is above/)).toBeInTheDocument();
  });

  it('shows "No data" instead of "On track" when the range is empty', () => {
    render(<ClientHeader {...props({ healthStatus: 'stable', healthNoData: true })} />);

    expect(screen.getByText('No data')).toBeInTheDocument();
    expect(screen.queryByText('On track')).not.toBeInTheDocument();
  });

  it('shows the provider and setup state without putting the account ID in the header', async () => {
    const user = userEvent.setup();
    const onSelectTab = vi.fn();
    render(
      <ClientHeader
        {...props({ integrations: [metaIntegration], onSelectTab })}
      />,
    );

    const chip = screen.getByRole('button', { name: 'Meta — Not registered' });
    expect(chip).toHaveTextContent('Meta');
    expect(chip).toHaveTextContent('Not registered');
    expect(chip).toHaveAttribute('title', 'Meta · Not registered');
    expect(chip).not.toHaveTextContent('7465');

    await user.click(chip);
    expect(onSelectTab).toHaveBeenCalledWith('ads');
  });

  it('provides a compact shortcut to the connected email provider', async () => {
    const onSelectTab = vi.fn();
    render(<ClientHeader {...props({
      onSelectTab,
      integrations: [{
        ...metaIntegration,
        platform: 'klaviyo',
        connectionStatus: 'connected',
        accountName: 'A very long email account name',
      }],
    })} />);
    const chip = screen.getByRole('button', { name: 'Klaviyo — Connected' });
    expect(chip).toHaveTextContent(/^Klaviyo$/);

    await userEvent.setup().click(chip);
    expect(onSelectTab).toHaveBeenCalledWith('email');
  });

  it('shows the selected range on the range picker', () => {
    render(<ClientHeader {...props({ range: { from: '2026-10-01', to: '2026-10-31', preset: null } })} />);

    expect(screen.getByRole('button', { name: 'Date range: Oct 1 – Oct 31, 2026' })).toBeInTheDocument();
  });

  it('hides Connect once the client has Shopify, Meta and an email platform', () => {
    const connected = (platform: string): Integration => ({
      ...metaIntegration,
      id: `int-${platform}`,
      platform,
      sourceAccountId: `${platform}-account`,
      connectionStatus: 'connected',
    });
    const { rerender } = render(
      <ClientHeader {...props({ isAdmin: true, integrations: [connected('shopify'), connected('meta_ads')] })} />,
    );
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();

    rerender(
      <ClientHeader
        {...props({
          isAdmin: true,
          integrations: [connected('shopify'), connected('meta_ads'), connected('klaviyo')],
        })}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
  });
});
