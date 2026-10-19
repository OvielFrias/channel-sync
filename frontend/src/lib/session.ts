import { print } from 'graphql';
import { LOGOUT, REFRESH } from './graphql';

export const ACCESS_TOKEN_KEY = 'accessToken';
export const REFRESH_TOKEN_KEY = 'refreshToken';

const REFRESH_LOCK = 'channel-sync-session-refresh';
const REFRESH_QUERY = print(REFRESH);
const LOGOUT_QUERY = print(LOGOUT);

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

type SessionEvent = 'expired';
type SessionListener = (event: SessionEvent) => void;

const listeners = new Set<SessionListener>();
let generation = 0;
let refreshInFlight: Promise<boolean> | null = null;

export function graphqlUrl(): string {
  return import.meta.env.VITE_GRAPHQL_URL ?? 'http://localhost:4000/';
}

export function readAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function readRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function writeTokens(tokens: StoredTokens): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, tokens.accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

export function sessionGeneration(): number {
  return generation;
}

export function onSessionEvent(listener: SessionListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Bumps the generation and drops tokens so an in-flight refresh cannot resurrect the session. */
export function invalidateSession(): string | null {
  const refreshToken = readRefreshToken();
  generation += 1;
  clearTokens();
  return refreshToken;
}

function emitExpired(): void {
  generation += 1;
  clearTokens();
  for (const listener of listeners) listener('expired');
}

interface GraphQLErrorPayload {
  message: string;
  extensions?: { code?: string };
}

interface GraphQLResult<T> {
  data?: T;
  errors?: GraphQLErrorPayload[];
}

async function graphqlRequest<T>(query: string, variables: Record<string, unknown>): Promise<GraphQLResult<T>> {
  const response = await fetch(graphqlUrl(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`GraphQL HTTP ${response.status}`);
  return response.json() as Promise<GraphQLResult<T>>;
}

function unauthenticated(result: GraphQLResult<unknown>): boolean {
  return !!result.errors?.some((error) => error.extensions?.code === 'UNAUTHENTICATED');
}

function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) return task();
  return locks.request(REFRESH_LOCK, task);
}

async function rotate(started: number): Promise<boolean> {
  if (started !== generation) return false;
  const refreshToken = readRefreshToken();
  if (!refreshToken) return false;

  try {
    const result = await graphqlRequest<{ refresh: StoredTokens }>(REFRESH_QUERY, { refreshToken });
    if (started !== generation || readRefreshToken() !== refreshToken) return false;
    const next = result.data?.refresh;
    if (!next?.accessToken || !next.refreshToken || unauthenticated(result)) {
      emitExpired();
      return false;
    }
    if (started !== generation || readRefreshToken() !== refreshToken) return false;
    writeTokens(next);
    return true;
  } catch {
    if (started !== generation || readRefreshToken() !== refreshToken) return false;
    emitExpired();
    return false;
  }
}

/**
 * One refresh per tab, serialized across tabs with the Web Locks API when it exists.
 * `failedAccessToken` is the bearer that was rejected; a newer token already in
 * localStorage means another tab refreshed and this caller should just retry.
 */
export function refreshSession(failedAccessToken?: string | null): Promise<boolean> {
  if (!refreshInFlight) {
    const started = generation;
    const promise = withRefreshLock(async () => {
      if (started !== generation) return false;
      const latestAccess = readAccessToken();
      if (failedAccessToken && latestAccess && latestAccess !== failedAccessToken) return true;
      return rotate(started);
    }).finally(() => {
      if (refreshInFlight === promise) refreshInFlight = null;
    });
    refreshInFlight = promise;
  }
  return refreshInFlight;
}

export async function revokeSession(refreshToken: string | null): Promise<void> {
  if (!refreshToken) return;
  try {
    await graphqlRequest(LOGOUT_QUERY, { refreshToken });
  } catch {
    // Local cleanup still runs when the server is unreachable.
  }
}

export function resetSessionForTests(): void {
  generation += 1;
  refreshInFlight = null;
  listeners.clear();
}
