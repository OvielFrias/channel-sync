import type { MetaConnection } from '@/types';

const WARNING_MS = 7 * 86_400_000;

/** 'expired' or 'expiring' (within 7 days) for a connected token with an expiry; otherwise null. */
export function metaTokenExpiry(
  connection: MetaConnection | undefined,
  now = Date.now(),
): 'expired' | 'expiring' | null {
  if (!connection?.connected || !connection.expiresAt) return null;
  const left = Date.parse(connection.expiresAt) - now;
  if (left <= 0) return 'expired';
  return left < WARNING_MS ? 'expiring' : null;
}
