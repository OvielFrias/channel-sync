import { apiUrl } from './env.mjs';

/**
 * A small GraphQL client for the test process. Used to read what the API returns
 * behind a screen so a spec can compare it with what a person sees, and to seed
 * data the UI should not be burdened with. Never for the interaction under test.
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

export async function login(email: string, password: string): Promise<{ accessToken: string; refreshToken: string }> {
  const result = await graphql<{ login: { accessToken: string; refreshToken: string } }>(
    `mutation Login($email: String!, $password: String!) {
      login(email: $email, password: $password) { accessToken refreshToken }
    }`,
    { email, password },
  );
  const payload = result.data?.login;
  if (!payload) throw new Error(`Login failed: ${result.errors?.[0]?.message ?? 'no payload'}`);
  return payload;
}

/** The overview totals the dashboard renders, read straight from the API. */
export async function clientTotals(
  accessToken: string,
  variables: { clientId: string; from: string; to: string },
): Promise<{ spend: number; revenue: number; orders: number; mer: number | null }> {
  const result = await graphql<{
    clientOverview: { totals: { spend: number; revenue: number; orders: number; mer: number | null } };
  }>(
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
