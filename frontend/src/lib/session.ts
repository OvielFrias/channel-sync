// Token storage and the one place that renews an expired access token.
// Kept free of React and Apollo so it can be tested on its own.

export const SESSION_EXPIRED_EVENT = 'channelsync:session-expired';

const REFRESH_MUTATION =
  'mutation Refresh($refreshToken: String!) { refresh(refreshToken: $refreshToken) { accessToken refreshToken } }';

export function getAccessToken(): string | null {
  return localStorage.getItem('accessToken');
}

export function hasRefreshToken(): boolean {
  return !!localStorage.getItem('refreshToken');
}

export function saveTokens(accessToken: string, refreshToken: string) {
  localStorage.setItem('accessToken', accessToken);
  localStorage.setItem('refreshToken', refreshToken);
}

export function clearTokens() {
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
}

let inFlight: Promise<boolean> | null = null;

/**
 * Swaps the stored refresh token for a new token pair. Concurrent callers share one request,
 * because the server rotates refresh tokens and a second parallel refresh would be rejected.
 * On failure the tokens are cleared and SESSION_EXPIRED_EVENT fires so the UI can show login.
 */
export function refreshSession(uri: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  inFlight ??= (async () => {
    const refreshToken = localStorage.getItem('refreshToken');
    let ok = false;
    if (refreshToken) {
      try {
        const res = await fetchImpl(uri, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'apollo-require-preflight': 'true' },
          body: JSON.stringify({ query: REFRESH_MUTATION, variables: { refreshToken } }),
        });
        const body = await res.json();
        const pair = body?.data?.refresh;
        if (pair?.accessToken && pair?.refreshToken) {
          saveTokens(pair.accessToken, pair.refreshToken);
          ok = true;
        } else {
          console.warn('Session refresh refused:', body?.errors?.[0]?.message ?? res.status);
        }
      } catch (err) {
        console.warn('Session refresh failed:', err);
      }
    }
    if (!ok) {
      clearTokens();
      globalThis.dispatchEvent?.(new Event(SESSION_EXPIRED_EVENT));
    }
    return ok;
  })().finally(() => { inFlight = null; });
  return inFlight;
}

/** True when a GraphQL error list says the request had no valid login. */
export function hasUnauthenticated(errors: ReadonlyArray<{ extensions?: Record<string, unknown> }> | undefined): boolean {
  return !!errors?.some(e => e.extensions?.code === 'UNAUTHENTICATED');
}
