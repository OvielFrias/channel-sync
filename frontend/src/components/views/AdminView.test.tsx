import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET_CLIENTS, GET_USERS } from '@/lib/graphql';
import { AdminView } from './AdminView';

const mockUseAuth = vi.fn();
const mockUseQuery = vi.fn();
const mockRefetch = vi.fn();
const mockSetMembership = vi.fn();

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: (query: unknown, options?: { skip?: boolean }) => mockUseQuery(query, options),
    useMutation: () => [mockSetMembership, { loading: false }],
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  mockUseAuth.mockReturnValue({
    user: { id: 'admin-1', email: 'admin@example.com', role: 'ADMIN' },
    isAdmin: true,
    loginDemo: vi.fn(),
  });
  mockSetMembership.mockResolvedValue({ data: { setClientMembership: true } });
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_CLIENTS) {
      return {
        data: {
          clients: [
            { id: 'client-1', name: 'Acme', reportingTimezone: 'UTC' },
            { id: 'client-2', name: 'Beta', reportingTimezone: 'UTC' },
          ],
        },
        refetch: mockRefetch,
      };
    }
    if (query === GET_USERS) {
      return {
        data: {
          users: [
            { id: 'user-1', email: 'ana@example.com', role: 'USER', clientIds: ['client-1'] },
            { id: 'user-2', email: 'bo@example.com', role: 'ADMIN', clientIds: [] },
          ],
        },
        refetch: mockRefetch,
      };
    }
    return { data: undefined, refetch: mockRefetch };
  });
});

describe('AdminView users and memberships', () => {
  it('picks users by email instead of asking for a raw id', () => {
    render(<AdminView />);

    expect(screen.queryByLabelText('User ID')).not.toBeInTheDocument();
    const picker = screen.getByLabelText('User');
    expect(picker).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'ana@example.com' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'bo@example.com (admin)' })).toBeInTheDocument();
  });

  it('lists each client member and revokes them from that row', async () => {
    const user = userEvent.setup();
    render(<AdminView />);

    expect(screen.getByTitle('user-1')).toHaveTextContent('ana@example.com');
    expect(screen.queryByText('user-1')).not.toBeInTheDocument();
    expect(screen.queryByText('client-1')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Revoke ana@example.com from Acme' }));
    expect(await screen.findByText(/revoked access for ana@example.com/i)).toBeInTheDocument();

    expect(mockSetMembership).toHaveBeenCalledWith({
      variables: { clientId: 'client-1', userId: 'user-1', assigned: false },
    });
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('grants access for the picked user and client', async () => {
    const user = userEvent.setup();
    render(<AdminView />);

    await user.selectOptions(screen.getByLabelText('User'), 'user-2');
    await user.selectOptions(screen.getByLabelText('Client'), 'client-2');
    await user.click(screen.getByRole('button', { name: 'Grant access' }));

    expect(mockSetMembership).toHaveBeenCalledWith({
      variables: { clientId: 'client-2', userId: 'user-2', assigned: true },
    });
  });
});
