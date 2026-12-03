import { existsSync, readFileSync } from 'node:fs';
import { blockedOutboundLog } from './support/env.mjs';

// The suite must never call Shopify, Meta, Klaviyo or Omnisend. The backend runs
// with support/network-guard.mjs, which logs and rejects every non-loopback fetch;
// any entry here means a spec reached for a real provider and the run is a failure.
export default async function globalTeardown(): Promise<void> {
  if (!existsSync(blockedOutboundLog)) return;
  const blocked = readFileSync(blockedOutboundLog, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (blocked.length === 0) return;
  throw new Error(
    `The suite attempted ${blocked.length} outbound third-party request(s); the e2e run must stay offline:\n${blocked.join('\n')}`,
  );
}
