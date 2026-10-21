import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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
