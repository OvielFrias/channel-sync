import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ClientAccountsView } from './ClientAccountsView';

const mockUseAuth = vi.fn();

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: { clients: [] }, loading: false }),
    useMutation: () => [vi.fn()],
  };
});

vi.mock('@/context/RulesContext', () => ({
  useRules: () => ({ rules: { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 } }),
}));

describe('ClientAccountsView scoped access', () => {
  it('shows scoped empty state for account managers', () => {
    mockUseAuth.mockReturnValue({ isAdmin: false });

    render(<ClientAccountsView />);
    expect(screen.getByText(/no clients are shared with you/i)).toBeInTheDocument();
  });

  it('shows admin empty state for administrators', () => {
    mockUseAuth.mockReturnValue({ isAdmin: true });

    render(<ClientAccountsView />);
    expect(screen.getByText(/add your first client/i)).toBeInTheDocument();
  });
});
