import { appendFileSync } from 'node:fs';

// Loaded into the backend with `node --import`. The suite must never reach Shopify,
// Meta, Klaviyo or Omnisend: the demo seed and the backend's mock sync path supply
// everything the UI needs. An attempt is logged (a global teardown fails the run if
// anything tried) and rejected, so a missing stub shows up as a visible error.
const logFile = process.env.E2E_BLOCKED_OUTBOUND_LOG;
const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
const realFetch = globalThis.fetch;

function targetOf(input) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && 'url' in input) return String(input.url);
  return '';
}

globalThis.fetch = async (input, init) => {
  const target = targetOf(input);
  let hostname = '';
  try {
    hostname = new URL(target).hostname;
  } catch {
    // Not a URL (should not happen); treat it as remote.
  }
  if (localHosts.has(hostname)) return realFetch(input, init);

  const line = `${new Date().toISOString()} blocked ${target}\n`;
  if (logFile) appendFileSync(logFile, line);
  console.error(`[e2e] Blocked outbound request: ${target}`);
  throw new Error(`E2E runs offline: blocked outbound request to ${target}`);
};
