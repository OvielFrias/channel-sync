import { ApolloProvider } from '@apollo/client/react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApolloClient } from '../lib/apollo';
import { resetSessionForTests } from '../lib/session';
import { AuthProvider, useAuth } from './AuthContext';

vi.mock('../lib/demo', () => ({ demoCredentials: () => null }));

function Probe() {
  const auth = useAuth();
  return (
    <div>
      <span data-testid="status">{auth.status}</span>
      <button type="button" onClick={() => void auth.loginDemo('admin')}>demo-admin</button>
    </div>
  );
}

describe('demo login gating', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSessionForTests();
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
      if (String(body.query).includes('mutation Login')) {
        throw new Error('demo login should not call the network');
      }
      return new Response(JSON.stringify({ data: { me: null } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('does not log in when demo credentials are unavailable', async () => {
    render(
      <ApolloProvider client={createApolloClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </ApolloProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('unauthenticated'));
    fireEvent.click(screen.getByRole('button', { name: 'demo-admin' }));
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('unauthenticated'));
    expect(localStorage.getItem('accessToken')).toBeNull();
  });
});
