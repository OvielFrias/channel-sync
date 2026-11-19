import type http from 'node:http';
import { isIPv6 } from 'node:net';
import { GraphQLError } from 'graphql';

// Fixed-window counters in memory. One backend process serves the API, so one map covers it;
// a restart clears them, which only ever loosens a limit for a minute or two.
type Windows = Map<string, { count: number; resetAt: number }>;
const windows: Windows = new Map();
// Sign-in counts per email address live apart, so a flood of address keys cannot start them over.
const emailWindows: Windows = new Map();
export const MAX_TRACKED_KEYS = 50_000;
let nextSweep = 0;

function count(map: Windows, key: string, limit: number, windowMs: number, now: number): number {
  if (now >= nextSweep) {
    for (const each of [windows, emailWindows]) for (const [stale, entry] of each) if (entry.resetAt <= now) each.delete(stale);
    nextSweep = now + 60_000;
  }
  // A flood of distinct keys must not exhaust memory: past the cap, start over and accept looser limits briefly.
  if (map.size >= MAX_TRACKED_KEYS && !map.has(key)) map.clear();
  let entry = map.get(key);
  if (!entry || entry.resetAt <= now) map.set(key, entry = { count: 0, resetAt: now + windowMs });
  entry.count += 1;
  return entry.count > limit ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}

/** Counts one request against `key`. Returns 0 while under `limit`, else the seconds until the window resets. */
export function retryAfter(key: string, limit: number, windowMs: number, now = Date.now()): number {
  return count(windows, key, limit, windowMs, now);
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

/** Treat IPv6 privacy addresses within one /64 as a single caller. */
export function addressKey(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const address = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(address);
  if (mapped) {
    const [high, low] = mapped.slice(1).map(part => parseInt(part, 16));
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  const [head, tail] = address.split('::');
  const first = head ? head.split(':') : [];
  if (tail !== undefined) {
    const last = tail ? tail.split(':') : [];
    first.push(...Array<string>(8 - first.length - last.length).fill('0'), ...last);
  }
  return first.slice(0, 4).join(':') + '::/64';
}

const LOGIN_WINDOW_MS = 15 * 60_000;
const emailKey = (email: string) => email.trim().toLowerCase().slice(0, 254);

/**
 * Sign-in attempts: 30 per address and 10 per email address every 15 minutes. The address is
 * checked first, so a blocked address adds no more email keys.
 */
export function throttleLogin(email: string, ip?: string): void {
  const wait = (ip ? retryAfter('login:ip:' + addressKey(ip), 30, LOGIN_WINDOW_MS) : 0)
    || count(emailWindows, emailKey(email), 10, LOGIN_WINDOW_MS, Date.now());
  if (wait) {
    throw new GraphQLError(`Too many sign-in attempts. Try again in ${Math.ceil(wait / 60)} minutes.`, {
      extensions: { code: 'TOO_MANY_REQUESTS' },
    });
  }
}

/** A correct password clears its email's count, so only failures pile up against an account. */
export function loginSucceeded(email: string): void {
  emailWindows.delete(emailKey(email));
}
