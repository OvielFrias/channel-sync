import type http from 'node:http';
import { GraphQLError } from 'graphql';

// Fixed-window counters in memory. One backend process serves the API, so one map covers it;
// a restart clears them, which only ever loosens a limit for a minute or two.
const windows = new Map<string, { count: number; resetAt: number }>();
export const MAX_TRACKED_KEYS = 50_000;
let nextSweep = 0;

/** Counts one request against `key`. Returns 0 while under `limit`, else the seconds until the window resets. */
export function retryAfter(key: string, limit: number, windowMs: number, now = Date.now()): number {
  if (now >= nextSweep) {
    for (const [stale, entry] of windows) if (entry.resetAt <= now) windows.delete(stale);
    nextSweep = now + 60_000;
  }
  // A flood of distinct keys must not exhaust memory: past the cap, start over and accept looser limits briefly.
  if (windows.size >= MAX_TRACKED_KEYS && !windows.has(key)) windows.clear();
  let entry = windows.get(key);
  if (!entry || entry.resetAt <= now) windows.set(key, entry = { count: 0, resetAt: now + windowMs });
  entry.count += 1;
  return entry.count > limit ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}

/**
 * The caller's address: the last X-Forwarded-For entry, which is the address the proxy directly in
 * front of the backend saw. Caddy replaces the header, and the frontend's nginx resolves the client
 * from Caddy's header and forwards only that address, so either way the entry is the real caller.
 */
export function clientIp(req: http.IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  const last = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded)?.split(',').pop()?.trim();
  return last || req.socket.remoteAddress || 'unknown';
}

const LOGIN_WINDOW_MS = 15 * 60_000;
const emailKey = (email: string) => 'login:email:' + email.trim().toLowerCase().slice(0, 254);

/**
 * Sign-in attempts: 30 per address and 10 per email address every 15 minutes. The address is
 * checked first, so a blocked address adds no more email keys.
 */
export function throttleLogin(email: string, ip?: string): void {
  const wait = (ip ? retryAfter('login:ip:' + ip, 30, LOGIN_WINDOW_MS) : 0) || retryAfter(emailKey(email), 10, LOGIN_WINDOW_MS);
  if (wait) {
    throw new GraphQLError(`Too many sign-in attempts. Try again in ${Math.ceil(wait / 60)} minutes.`, {
      extensions: { code: 'TOO_MANY_REQUESTS' },
    });
  }
}

/** A correct password clears its email's count, so only failures pile up against an account. */
export function loginSucceeded(email: string): void {
  windows.delete(emailKey(email));
}
