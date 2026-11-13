import type http from 'node:http';
import { GraphQLError } from 'graphql';

// Fixed-window counters in memory. One backend process serves the API, so one map covers it;
// a restart clears them, which only ever loosens a limit for a minute or two.
const windows = new Map<string, { count: number; resetAt: number }>();

/** Counts one request against `key`. Returns 0 while under `limit`, else the seconds until the window resets. */
export function retryAfter(key: string, limit: number, windowMs: number, now = Date.now()): number {
  if (windows.size > 10_000) {
    for (const [stale, entry] of windows) if (entry.resetAt <= now) windows.delete(stale);
  }
  let entry = windows.get(key);
  if (!entry || entry.resetAt <= now) windows.set(key, entry = { count: 0, resetAt: now + windowMs });
  entry.count += 1;
  return entry.count > limit ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}

/** The caller's address. Behind Caddy or nginx, the last X-Forwarded-For entry is the address that proxy saw. */
export function clientIp(req: http.IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  const last = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded)?.split(',').pop()?.trim();
  return last || req.socket.remoteAddress || 'unknown';
}

const LOGIN_WINDOW_MS = 15 * 60_000;

/** Sign-in attempts: 30 per address and 10 per email address every 15 minutes. */
export function throttleLogin(email: string, ip?: string): void {
  const wait = Math.max(
    ip ? retryAfter('login:ip:' + ip, 30, LOGIN_WINDOW_MS) : 0,
    retryAfter('login:email:' + email.trim().toLowerCase(), 10, LOGIN_WINDOW_MS),
  );
  if (wait) {
    throw new GraphQLError(`Too many sign-in attempts. Try again in ${Math.ceil(wait / 60)} minutes.`, {
      extensions: { code: 'TOO_MANY_REQUESTS' },
    });
  }
}
