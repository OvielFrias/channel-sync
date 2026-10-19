import type { ReactNode } from 'react';
import { ApolloProvider, useQuery } from '@apollo/client/react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignInForm } from '../components/AuthModal';
import { LoginPage } from '../components/LoginPage';
import { AdminView } from '../components/views/AdminView';
import { createApolloClient } from '../lib/apollo';
import { GET_CLIENTS } from '../lib/graphql';
import { resetSessionForTests } from '../lib/session';
import type { User } from '../types';
import { AuthProvider, useAuth } from './AuthContext';

interface Body {
  query: string;
  variables?: Record<string, unknown>;
}

interface Recorded {
  name: string;
  variables?: Record<string, unknown>;
  authorization: string;
}

const sessions = new Map<string, User>();
let requests: Recorded[] = [];
let failLogout = false;
let client = createApolloClient();

function operation(query: string): string {
  return query.match(/(?:query|mutation)\s+(\w+)/)?.[1] ?? '';
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function person(id: string, role: 'ADMIN' | 'USER', email: string): User {
  return { id, email, role, createdAt: '2026-01-01T00:00:00.000Z' };
}

function issue(id: string, role: 'ADMIN' | 'USER', email: string) {
  const accessToken = `access-${id}`;
  const refreshToken = `refresh-${id}`;
  const user = person(id, role, email);
  sessions.set(accessToken, user);
  return { accessToken, refreshToken, user };
}

function handle(body: Body, authorization: string): Response {
  const name = operation(body.query);
  requests.push({ name, variables: body.variables, authorization });
  if (name === 'Me') {
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    return json({ data: { me: sessions.get(token) ?? null } });
  }
  if (name === 'Login' || name === 'Signup') {
    const email = String(body.variables?.email ?? '');
    const password = String(body.variables?.password ?? '');
    if (password === 'wrong-password') {
      return json({ errors: [{ message: 'Invalid credentials', extensions: { code: 'UNAUTHENTICATED' } }] });
    }
    const role = email.startsWith('admin') ? 'ADMIN' : 'USER';
    const id = role === 'ADMIN' ? 'admin' : email.split('@')[0] || 'user';
    return json({ data: { [name === 'Login' ? 'login' : 'signup']: issue(id, role, email) } });
  }
  if (name === 'Refresh') {
    const token = String(body.variables?.refreshToken ?? '');
    if (token.includes('expired')) {
      return json({ errors: [{ message: 'Invalid refresh token', extensions: { code: 'UNAUTHENTICATED' } }] });
    }
    return json({ data: { refresh: issue('restored', 'ADMIN', 'restored@example.com') } });
  }
  if (name === 'Logout') {
    if (failLogout) throw new Error('logout failed');
    return json({ data: { logout: true } });
  }
  if (name === 'GetClients') {
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    const id = token === 'access-user' ? 'user-client' : token === 'access-admin' ? 'admin-client' : '';
    const clients = id ? [{ id, name: id, reportingTimezone: 'UTC' }] : [];
    return json({ data: { clients } });
  }
  return json({ data: {} });
}

function Clients() {
  const { data } = useQuery<{ clients: { id: string }[] }>(GET_CLIENTS, { fetchPolicy: 'network-only' });
  return <span data-testid="clients">{data?.clients.map((item) => item.id).join(',') ?? ''}</span>;
}

function Probe() {
  const auth = useAuth();
  return (
    <div>
      <span data-testid="status">{auth.status}</span>
      <span data-testid="email">{auth.user?.email ?? ''}</span>
      <span data-testid="admin">{String(auth.isAdmin)}</span>
      <span data-testid="logged-in">{String(auth.isLoggedIn)}</span>
      <span data-testid="error">{auth.error ?? ''}</span>
      {auth.status === 'authenticated' && !auth.loading ? <Clients /> : null}
      <button type="button" onClick={() => void auth.login('admin@example.com', 'password123')}>login-admin</button>
      <button type="button" onClick={() => void auth.login('user@example.com', 'password123')}>login-user</button>
      <button type="button" onClick={() => void auth.login('admin@example.com', 'wrong-password')}>login-bad</button>
      <button type="button" onClick={() => void auth.signup('new@example.com', 'password123')}>signup</button>
      <button type="button" onClick={() => void auth.loginDemo('admin')}>demo-admin</button>
      <button type="button" onClick={() => void auth.logout()}>logout</button>
    </div>
  );
}

function renderWithAuth(ui: ReactNode = <Probe />) {
  client = createApolloClient();
  return render(
    <ApolloProvider client={client}>
      <AuthProvider>{ui}</AuthProvider>
    </ApolloProvider>,
  );
}

async function expectStatus(status: string) {
  await waitFor(() => expect(screen.getByTestId('status').textContent).toBe(status));
}

describe('AuthProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    sessions.clear();
    requests = [];
    failLogout = false;
    resetSessionForTests();
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Body;
      const authorization = new Headers(init?.headers).get('authorization') ?? '';
      return handle(body, authorization);
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('stays unauthenticated on startup without a token', async () => {
    renderWithAuth();
    await expectStatus('unauthenticated');
    expect(screen.getByTestId('logged-in').textContent).toBe('false');
    expect(screen.getByTestId('email').textContent).toBe('');
    expect(requests.some((request) => request.name === 'Refresh')).toBe(false);
  });

  it('logs in and signs up', async () => {
    renderWithAuth();
    await expectStatus('unauthenticated');
    fireEvent.click(screen.getByRole('button', { name: 'login-admin' }));
    await expectStatus('authenticated');
    expect(screen.getByTestId('email').textContent).toBe('admin@example.com');
    expect(screen.getByTestId('admin').textContent).toBe('true');
    expect(localStorage.getItem('accessToken')).toBe('access-admin');

    fireEvent.click(screen.getByRole('button', { name: 'signup' }));
    await waitFor(() => expect(screen.getByTestId('email').textContent).toBe('new@example.com'));
    expect(screen.getByTestId('admin').textContent).toBe('false');
    expect(localStorage.getItem('accessToken')).toBe('access-new');
  });

  it('reports invalid credentials without storing tokens', async () => {
    renderWithAuth();
    await expectStatus('unauthenticated');
    fireEvent.click(screen.getByRole('button', { name: 'login-bad' }));
    await waitFor(() => expect(screen.getByTestId('error').textContent).toMatch(/Invalid credentials/));
    expect(screen.getByTestId('status').textContent).toBe('unauthenticated');
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(requests.some((request) => request.name === 'Refresh')).toBe(false);
  });

  it('restores a session when the access token is expired and refresh succeeds', async () => {
    localStorage.setItem('accessToken', 'expired-access');
    localStorage.setItem('refreshToken', 'refresh-ok');
    renderWithAuth();
    await expectStatus('authenticated');
    expect(screen.getByTestId('email').textContent).toBe('restored@example.com');
    expect(requests.filter((request) => request.name === 'Refresh')).toHaveLength(1);
    expect(localStorage.getItem('accessToken')).toBe('access-restored');
  });

  it('expires the session when refresh fails', async () => {
    localStorage.setItem('accessToken', 'expired-access');
    localStorage.setItem('refreshToken', 'refresh-expired');
    renderWithAuth();
    const clearStore = vi.spyOn(client, 'clearStore');
    await expectStatus('expired');
    expect(screen.getByTestId('logged-in').textContent).toBe('false');
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(localStorage.getItem('refreshToken')).toBeNull();
    await waitFor(() => expect(clearStore).toHaveBeenCalled());
  });

  it('clears tokens and cached client data when logout fails on the server', async () => {
    failLogout = true;
    renderWithAuth();
    await expectStatus('unauthenticated');
    fireEvent.click(screen.getByRole('button', { name: 'login-admin' }));
    await waitFor(() => expect(screen.getByTestId('clients').textContent).toBe('admin-client'));
    client.writeQuery({
      query: GET_CLIENTS,
      data: { clients: [{ __typename: 'Client', id: 'secret-client', name: 'Secret', reportingTimezone: 'UTC' }] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'logout' }));
    await expectStatus('unauthenticated');
    await waitFor(() => expect(localStorage.getItem('refreshToken')).toBeNull());
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(JSON.stringify(client.cache.extract())).not.toContain('secret-client');
    expect(requests.some((request) => request.name === 'Logout')).toBe(true);
  });

  it('drops the previous account from the cache when switching users', async () => {
    renderWithAuth();
    await expectStatus('unauthenticated');
    fireEvent.click(screen.getByRole('button', { name: 'login-admin' }));
    await waitFor(() => expect(screen.getByTestId('clients').textContent).toBe('admin-client'));
    fireEvent.click(screen.getByRole('button', { name: 'login-user' }));
    await waitFor(() => expect(screen.getByTestId('clients').textContent).toBe('user-client'));
    expect(screen.getByTestId('email').textContent).toBe('user@example.com');
    expect(JSON.stringify(client.cache.extract())).not.toContain('admin-client');
  });

  it('signs in with the development demo account', async () => {
    renderWithAuth();
    await expectStatus('unauthenticated');
    fireEvent.click(screen.getByRole('button', { name: 'demo-admin' }));
    await expectStatus('authenticated');
    const login = requests.find((request) => request.name === 'Login');
    expect(login?.variables).toMatchObject({ email: 'admin@example.com', password: 'admin1234' });
  });

  it('shows demo controls in development', async () => {
    renderWithAuth(<LoginPage />);
    expect(await screen.findByRole('button', { name: 'Agency admin' })).toBeTruthy();
    cleanup();
    renderWithAuth(<SignInForm />);
    expect(screen.getByRole('button', { name: 'Admin' })).toBeTruthy();
    cleanup();
    renderWithAuth(<AdminView />);
    expect(await screen.findByRole('button', { name: /Switch to admin/ })).toBeTruthy();
  });
});
