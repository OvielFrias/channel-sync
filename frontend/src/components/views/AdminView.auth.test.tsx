import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AdminView } from './AdminView';

const mockUseAuth = vi.fn();

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: { clients: [] } }),
    useMutation: () => [vi.fn()],
  };
});

describe('AdminView role gating', () => {
  it('disables admin-only membership controls for non-admin users', () => {
    mockUseAuth.mockReturnValue({
      user: { id: '2', email: 'user@example.com', role: 'USER' },
      isAdmin: false,
      loginDemo: vi.fn(),
    });

    render(<AdminView />);
    expect(screen.getByRole('button', { name: /grant access/i })).toBeDisabled();
    expect(screen.getByText(/restricted user/i)).toBeInTheDocument();
  });

  it('hides the non-admin restriction notice for administrators', () => {
    mockUseAuth.mockReturnValue({
      user: { id: '1', email: 'admin@example.com', role: 'ADMIN' },
      isAdmin: true,
      loginDemo: vi.fn(),
    });

    render(<AdminView />);
    expect(screen.queryByText(/only administrators can change memberships/i)).not.toBeInTheDocument();
  });
});
