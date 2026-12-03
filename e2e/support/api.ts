import { apiUrl } from './env.mjs';

/**
 * A small GraphQL client for the test process. Used for setup the UI should not
 * be burdened with (an admin granting a user access, seeding a big dataset) and
 * for asserting what the API returns behind a screen. Never for the interaction
 * under test.
 */
export interface GraphQLResult<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

export async function graphql<T = Record<string, unknown>>(
  query: string,
  variables: Record<string, unknown> = {},
  accessToken?: string,
): Promise<GraphQLResult<T>> {
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`GraphQL HTTP ${response.status}`);
  return (await response.json()) as GraphQLResult<T>;
}

export async function login(email: string, password: string): Promise<{ accessToken: string; refreshToken: string; userId: string }> {
  const result = await graphql<{ login: { accessToken: string; refreshToken: string; user: { id: string } } }>(
    `mutation Login($email: String!, $password: String!) {
      login(email: $email, password: $password) { accessToken refreshToken user { id } }
    }`,
    { email, password },
  );
  const payload = result.data?.login;
  if (!payload) throw new Error(`Login failed: ${result.errors?.[0]?.message ?? 'no payload'}`);
  return { accessToken: payload.accessToken, refreshToken: payload.refreshToken, userId: payload.user.id };
}

export async function userIdFor(email: string, accessToken: string): Promise<string> {
  const result = await graphql<{ users: Array<{ id: string; email: string }> }>(
    `query Users { users { id email } }`,
    {},
    accessToken,
  );
  const user = result.data?.users.find((entry) => entry.email === email);
  if (!user) throw new Error(`No user directory entry for ${email}`);
  return user.id;
}

/** Grants or revokes one client assignment, as an admin would under Access & roles. */
export async function setClientAccess(
  accessToken: string,
  variables: { clientId: string; userId: string; assigned: boolean },
): Promise<void> {
  const result = await graphql<{ setClientMembership: boolean }>(
    `mutation SetClientMembership($clientId: ID!, $userId: ID!, $assigned: Boolean!) {
      setClientMembership(clientId: $clientId, userId: $userId, assigned: $assigned)
    }`,
    variables,
    accessToken,
  );
  if (result.errors?.length) throw new Error(result.errors[0].message);
}

export async function clientIdFor(name: string, accessToken: string): Promise<string> {
  const result = await graphql<{ clients: Array<{ id: string; name: string }> }>(
    `query Clients { clients(limit: 500) { id name } }`,
    {},
    accessToken,
  );
  const client = result.data?.clients.find((entry) => entry.name === name);
  if (!client) throw new Error(`No client named ${name}`);
  return client.id;
}

/** The overview totals the dashboard renders, read straight from the API. */
export async function clientTotals(
  accessToken: string,
  variables: { clientId: string; from: string; to: string },
): Promise<{ spend: number; revenue: number; orders: number; mer: number | null }> {
  const result = await graphql<{ clientOverview: { totals: { spend: number; revenue: number; orders: number; mer: number | null } } }>(
    `query ClientOverview($clientId: ID!, $from: String!, $to: String!) {
      clientOverview(clientId: $clientId, from: $from, to: $to) { totals { spend revenue orders mer } }
    }`,
    variables,
    accessToken,
  );
  const totals = result.data?.clientOverview.totals;
  if (!totals) throw new Error(`No overview for ${variables.clientId}: ${result.errors?.[0]?.message ?? 'no data'}`);
  return totals;
}
