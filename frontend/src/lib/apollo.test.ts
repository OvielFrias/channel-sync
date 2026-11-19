import { ApolloClient, gql } from '@apollo/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApolloClient } from './apollo';
import { GET_ALERT_RULES, GET_CLIENTS, GET_DATASETS, LOGIN, UPDATE_ALERT_RULES } from './graphql';
import { ACCESS_TOKEN_KEY, REFRESH_TOKEN_KEY, resetSessionForTests } from './session';

function operation(query: string): string {
  return query.match(/(?:query|mutation)\s+(\w+)/)?.[1] ?? '';
}

function authorization(init?: RequestInit): string {
  return new Headers(init?.headers).get('authorization') ?? '';
}

function json(body: unknown, status = 200): Response {
  return new Response(status === 401 ? 'unauthorized' : JSON.stringify(body), {
    status,
    headers: { 'content-type': status === 401 ? 'text/plain' : 'application/json' },
  });
}

it('sends cached alert rules as mutation input without their cache metadata', async () => {
  const rules = { roasDrop: 20, merFloor: 2, cpaCeiling: 35, stockDays: 14 };
  const cached = { ...rules, __typename: 'AlertRules' };
  const client = createApolloClient();
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.operationName === 'GetAlertRules') return json({ data: { alertRules: cached } });
    return json({ data: { updateAlertRules: cached } });
  });
  vi.stubGlobal('fetch', fetchMock);
  try {
    await client.query({ query: GET_ALERT_RULES });
    const data = client.readQuery<{ alertRules: typeof cached }>({ query: GET_ALERT_RULES });
    expect(data?.alertRules).toEqual(cached);
    await client.mutate({ mutation: UPDATE_ALERT_RULES, variables: { input: data?.alertRules } });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).variables).toEqual({ input: rules });
    expect(client.readQuery({ query: GET_ALERT_RULES })).toEqual({ alertRules: cached });
  } finally {
    client.stop();
    vi.unstubAllGlobals();
  }
});

it('removes metadata from nested mutation input arrays while preserving field values', async () => {
  const client = createApolloClient();
  const mutation = gql`
    mutation SaveNested($inputs: [NestedInput!]!, $dataJson: String!) {
      saveNested(inputs: $inputs, dataJson: $dataJson)
    }
  `;
  const item = { __typename: 'Item', type: 'rule', typename: '__typename', enabled: false, count: 0, note: null };
  const dataJson = '{"__typename":"user data"}';
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    json({ data: { saveNested: true } }),
  );
  vi.stubGlobal('fetch', fetchMock);
  try {
    await client.mutate({ mutation, variables: { inputs: [{ __typename: 'Group', items: [item] }], dataJson } });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).variables).toEqual({
      inputs: [{ items: [{ type: 'rule', typename: '__typename', enabled: false, count: 0, note: null }] }],
      dataJson,
    });
    expect(item.__typename).toBe('Item');
  } finally {
    client.stop();
    vi.unstubAllGlobals();
  }
});

describe('auth refresh link', () => {
  let client: ApolloClient;

  beforeEach(() => {
    localStorage.clear();
    resetSessionForTests();
    localStorage.setItem(ACCESS_TOKEN_KEY, 'expired-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'refresh-1');
    client = createApolloClient();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refreshes a GraphQL UNAUTHENTICATED response once and retries with the new token', async () => {
    const clientAuth: string[] = [];
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      if (operation(body.query) === 'Refresh') {
        refreshes += 1;
        return json({ data: { refresh: { accessToken: 'access-2', refreshToken: 'refresh-2' } } });
      }
      clientAuth.push(authorization(init));
      if (clientAuth.length === 1) {
        return json({
          data: null,
          errors: [{ message: 'Unauthorized', extensions: { code: 'UNAUTHENTICATED' } }],
        });
      }
      return json({ data: { clients: [{ id: 'c1', name: 'A', reportingTimezone: 'UTC' }] } });
    }));

    const result = await client.query<{ clients: { id: string; name: string; reportingTimezone: string }[] }>({
      query: GET_CLIENTS,
      fetchPolicy: 'network-only',
    });
    expect(result.data?.clients).toEqual([{ id: 'c1', name: 'A', reportingTimezone: 'UTC' }]);
    expect(refreshes).toBe(1);
    expect(clientAuth).toEqual(['Bearer expired-access', 'Bearer access-2']);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe('access-2');
  });

  it('uses a single refresh for concurrent HTTP 401s', async () => {
    const attempts = { GetClients: 0, GetDatasets: 0 };
    let refreshes = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      const name = operation(body.query);
      if (name === 'Refresh') {
        refreshes += 1;
        await gate;
        return json({ data: { refresh: { accessToken: 'access-2', refreshToken: 'refresh-2' } } });
      }
      const attempt = ++attempts[name as 'GetClients' | 'GetDatasets'];
      if (attempt === 1) return json({}, 401);
      if (name === 'GetClients') return json({ data: { clients: [{ id: 'c1', name: 'A', reportingTimezone: 'UTC' }] } });
      return json({ data: { datasets: [{ id: 'd1', name: 'Set', dataJson: '{}', createdAt: '2026-01-01T00:00:00.000Z' }] } });
    }));

    const pending = Promise.all([
      client.query<{ clients: { id: string }[] }>({ query: GET_CLIENTS, fetchPolicy: 'network-only' }),
      client.query<{ datasets: { id: string }[] }>({ query: GET_DATASETS, fetchPolicy: 'network-only' }),
    ]);
    await vi.waitFor(() => {
      expect(attempts.GetClients).toBe(1);
      expect(attempts.GetDatasets).toBe(1);
      expect(refreshes).toBe(1);
    });
    release();
    const [clients, datasets] = await pending;
    expect(clients.data?.clients[0].id).toBe('c1');
    expect(datasets.data?.datasets[0].id).toBe('d1');
    expect(refreshes).toBe(1);
    expect(attempts.GetClients).toBe(2);
    expect(attempts.GetDatasets).toBe(2);
  });

  it('does not refresh a failed login', async () => {
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      if (operation(body.query) === 'Refresh') refreshes += 1;
      return json({ errors: [{ message: 'Invalid credentials', extensions: { code: 'UNAUTHENTICATED' } }] });
    }));

    await expect(client.mutate({
      mutation: LOGIN,
      variables: { email: 'admin@example.com', password: 'wrong-password' },
    })).rejects.toThrow(/Invalid credentials/);
    expect(refreshes).toBe(0);
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBe('refresh-1');
  });
});
