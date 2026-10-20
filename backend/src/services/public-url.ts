// Two public addresses drive every redirect: the API (OAuth callbacks land here) and
// the frontend (browsers are sent back here). In single-box mode they are the same host.

/** Public origin of the API, or undefined when unset. `SHOPIFY_OAUTH_PUBLIC_URL` is the legacy name. */
export function apiPublicUrl(): string | undefined {
  return (process.env.API_PUBLIC_URL || process.env.SHOPIFY_OAUTH_PUBLIC_URL || undefined)?.replace(/\/+$/, '');
}

/** Origin of the web app, or undefined when unset (dev and single-box mode). */
export function frontendOrigin(): string | undefined {
  return process.env.FRONTEND_ORIGIN?.replace(/\/+$/, '') || undefined;
}

/** Where OAuth callbacks send the browser back: FRONTEND_PUBLIC_URL overrides FRONTEND_ORIGIN. */
export function frontendPublicUrl(): string | undefined {
  return process.env.FRONTEND_PUBLIC_URL?.trim().replace(/\/+$/, '') || frontendOrigin();
}

/** The redirect URI to register with the provider, or null while no public URL is configured. */
export function redirectUri(provider: 'shopify' | 'meta'): string | null {
  const base = apiPublicUrl();
  return base ? new URL(`/${provider}/callback`, base).toString() : null;
}
