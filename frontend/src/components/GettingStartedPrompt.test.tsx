import { MockedProvider } from '@apollo/client/testing/react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GET_ONBOARDING_STATE, UPDATE_ONBOARDING, type OnboardingUpdate } from '@/lib/graphql';
import { AppShell } from './AppShell';
import { GettingStartedPrompt } from './GettingStartedPrompt';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ isLoggedIn: true, user: { id: 'u1', email: 'admin@example.com', role: 'ADMIN' } }),
}));

vi.mock('@/lib/use-clients-health', () => ({
  useClientsHealth: () => ({ items: [], stockAlerts: [] }),
}));

vi.mock('./NotificationCenter', () => ({ NotificationCenter: () => null }));

const DATE = '2026-11-18T00:00:00Z';
const INITIAL = {
  __typename: 'OnboardingState',
  tutorialVersion: 1,
  dismissedAt: null as string | null,
  completedAt: null as string | null,
  restartedAt: null as string | null,
  lastStep: 0,
};

function onboardingQuery(state: Partial<typeof INITIAL> = {}) {
  return {
    request: { query: GET_ONBOARDING_STATE },
    result: { data: { onboardingState: { ...INITIAL, ...state } } },
  };
}

function onboardingUpdate(variables: OnboardingUpdate, state: Partial<typeof INITIAL>) {
  return {
    request: { query: UPDATE_ONBOARDING, variables },
    result: { data: { updateOnboarding: { ...INITIAL, ...state } } },
  };
}

describe('GettingStartedPrompt', () => {
  it('welcomes a first-time user and saves progress in both directions', async () => {
    const user = userEvent.setup();
    render(
      <MockedProvider mocks={[
        onboardingQuery(),
        onboardingUpdate({ lastStep: 1 }, { lastStep: 1 }),
        onboardingUpdate({ lastStep: 0 }, { lastStep: 0 }),
      ]}>
        <GettingStartedPrompt />
      </MockedProvider>,
    );

    await user.click(await screen.findByRole('button', { name: 'Start tutorial' }));
    expect(screen.getByText(/Step 1 of 4 · Start with the portfolio overview/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Overview' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/Step 2 of 4 · Explore a client workspace/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText(/Step 1 of 4 · Start with the portfolio overview/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByText(/Step 1 of 4 · Start with the portfolio overview/)).toBeInTheDocument();
  });

  it('resumes from the saved step and hides after completion', async () => {
    const user = userEvent.setup();
    render(
      <MockedProvider mocks={[
        onboardingQuery({ lastStep: 3 }),
        onboardingUpdate({ completed: true, lastStep: 3 }, { completedAt: DATE, lastStep: 3 }),
      ]}>
        <GettingStartedPrompt />
      </MockedProvider>,
    );

    await user.click(await screen.findByRole('button', { name: 'Resume tutorial' }));
    expect(screen.getByText(/Step 4 of 4/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish tutorial' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Get Started Tutorial' })).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: 'Get Started Tutorial' })).not.toBeInTheDocument();
  });

  it('reopens a dismissed tutorial at step one only after a successful restart', async () => {
    const user = userEvent.setup();
    render(
      <MockedProvider mocks={[
        onboardingQuery({ dismissedAt: DATE, lastStep: 2 }),
        { request: { query: UPDATE_ONBOARDING, variables: { restart: true } }, error: new Error('Offline') },
        onboardingUpdate({ restart: true }, { restartedAt: DATE }),
      ]}>
        <AppShell><div /></AppShell>
      </MockedProvider>,
    );

    const restart = await screen.findByRole('button', { name: 'Restart getting started' });
    expect(screen.queryByRole('heading', { name: 'Get Started Tutorial' })).not.toBeInTheDocument();
    await user.click(restart);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t restart the tutorial');
    expect(screen.queryByRole('heading', { name: 'Get Started Tutorial' })).not.toBeInTheDocument();

    await user.click(restart);
    await user.click(await screen.findByRole('button', { name: 'Start tutorial' }));
    expect(screen.getByText(/Step 1 of 4/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Restart getting started' })).not.toBeInTheDocument();
  });
});
