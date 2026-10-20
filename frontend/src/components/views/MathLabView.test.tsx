import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MathLabView } from './MathLabView';

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: undefined, refetch: vi.fn() }),
    useMutation: () => [vi.fn(), { loading: false }],
  };
});

vi.mock('@/context/DemoModeContext', () => ({
  useDemoMode: () => ({ on: true, setOn: vi.fn(), blocked: false }),
}));

describe('MathLabView in presentation mode', () => {
  it('disables calculations and says why', () => {
    render(<MathLabView />);
    expect(screen.getByText('Turn off presentation mode to run calculations.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run regression' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save dataset' })).toBeDisabled();
  });
});
