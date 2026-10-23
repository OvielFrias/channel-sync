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
    activeRange: '30d',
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

  it('gives each connection chip an accessible state and tooltip', async () => {
    const user = userEvent.setup();
    const onSelectTab = vi.fn();
    render(
      <ClientHeader
        {...props({ integrations: [metaIntegration], onSelectTab })}
      />,
    );

    const chip = screen.getByRole('button', { name: /act_1092837465.*Not registered/i });
    expect(chip).toHaveAttribute('title', 'act_1092837465 · Not registered');

    await user.click(chip);
    expect(onSelectTab).toHaveBeenCalledWith('ads');
  });

  it('marks the active date range for assistive technology', () => {
    render(<ClientHeader {...props({ activeRange: '90d' })} />);

    expect(screen.getByRole('button', { name: '90D' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '30D' })).toHaveAttribute('aria-pressed', 'false');
  });
});
