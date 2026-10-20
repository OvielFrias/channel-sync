import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { act } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DemoModeProvider } from '@/context/DemoModeContext';
import { DEMO_BLOCKED_EVENT, DEMO_MODE_KEY } from '@/lib/demoMode';
import { PresentationBanner } from '@/components/PresentationBanner';
import { PresentationView } from './PresentationView';

function renderWithProvider() {
  const client = new ApolloClient({ cache: new InMemoryCache(), link: ApolloLink.empty() });
  return render(
    <ApolloProvider client={client}>
      <DemoModeProvider>
        <PresentationBanner />
        <PresentationView />
      </DemoModeProvider>
    </ApolloProvider>,
  );
}

describe('PresentationView', () => {
  beforeEach(() => localStorage.clear());

  it('turns presentation mode on and off for this browser', async () => {
    const user = userEvent.setup();
    renderWithProvider();

    const toggle = screen.getByRole('switch', { name: 'Presentation mode' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText(/showing sample data/)).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(localStorage.getItem(DEMO_MODE_KEY)).toBe('on');
    expect(screen.getByText(/showing sample data/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(localStorage.getItem(DEMO_MODE_KEY)).toBeNull();
  });

  it('says why when a change was blocked', () => {
    localStorage.setItem(DEMO_MODE_KEY, 'on');
    renderWithProvider();

    act(() => {
      window.dispatchEvent(new Event(DEMO_BLOCKED_EVENT));
    });
    expect(screen.getByText('Turn off presentation mode to make changes.')).toBeInTheDocument();
  });
});
