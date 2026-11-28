import { createHash } from 'node:crypto';
import { scanStoreVariants } from './shopify-inventory.js';

const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 64;
const SCAN_DEADLINE_MS = 60_000;
const MAX_ACTIVE_SCANS = 2;
const MAX_QUEUED_SCANS = 8;
// Scans one organization may have running or waiting, so it cannot fill the queue for everyone else.
export const MAX_SCANS_PER_ORGANIZATION = 3;
const organizationScans = new Map<string, number>();

type ScanResult = Awaited<ReturnType<typeof scanStoreVariants>> & { generation: string };
type CompletedScan = { connection: string; expiresAt: number; result: ScanResult; timer: NodeJS.Timeout };
const completed = new Map<string, CompletedScan>();
const inFlight = new Map<string, { integrationId: string; controller: AbortController; read: Promise<ScanResult> }>();
const queue: Array<() => void> = [];
let active = 0;

function removeCompletedScan(integrationId: string) {
  clearTimeout(completed.get(integrationId)?.timer);
  completed.delete(integrationId);
}

export function invalidateInventoryScans(integrationId: string) {
  removeCompletedScan(integrationId);
  for (const scan of inFlight.values()) {
    if (scan.integrationId === integrationId) {
      scan.controller.abort(new Error('Shopify connection changed during the inventory scan. Reload inventory to try again.'));
    }
  }
}

function scheduleScan(integrationId: string, connection: string, controller: AbortController) {
  const { signal } = controller;
  // The deadline covers queue wait, Shopify requests, retries, and their backoff.
  const timer = setTimeout(() => controller.abort(new Error('Shopify inventory scan timed out after 60 seconds.')), SCAN_DEADLINE_MS);
  return new Promise<Awaited<ReturnType<typeof scanStoreVariants>>>((resolve, reject) => {
    const start = () => {
      active++;
      void scanStoreVariants(integrationId, false, { connection, signal }).then(resolve, reject).finally(() => {
        // Keep the slot until the underlying scan stops, even after callers receive an abort.
        active--;
        queue.shift()?.();
      });
    };
    signal.addEventListener('abort', () => {
      const index = queue.indexOf(start);
      if (index !== -1) queue.splice(index, 1);
      reject(signal.reason);
    }, { once: true });
    if (active < MAX_ACTIVE_SCANS) start();
    else queue.push(start);
  }).finally(() => clearTimeout(timer));
}

export async function readInventoryScan(integrationId: string, connection: string, organizationId: string): Promise<ScanResult> {
  const cached = completed.get(integrationId);
  if (cached?.connection === connection && cached.expiresAt > Date.now()) return cached.result;

  const key = JSON.stringify([integrationId, connection]);
  const existing = inFlight.get(key);
  if (existing && !existing.controller.signal.aborted) return existing.read;
  if (queue.length >= MAX_QUEUED_SCANS) throw new Error('Shopify inventory scans are busy. Try again shortly.');
  const ownScans = organizationScans.get(organizationId) ?? 0;
  if (ownScans >= MAX_SCANS_PER_ORGANIZATION) throw new Error('This organization already has inventory scans running. Try again shortly.');
  organizationScans.set(organizationId, ownScans + 1);

  const controller = new AbortController();
  const read = scheduleScan(integrationId, connection, controller).then(inventory => {
    controller.signal.throwIfAborted();
    // A content hash, not a per-scan id: when the cache expires and the store has not
    // changed, a rescan keeps open pagination cursors valid.
    const generation = createHash('sha256').update(JSON.stringify([inventory.truncated, inventory.items])).digest('base64url');
    const result = { ...inventory, generation };
    removeCompletedScan(integrationId);
    const timer = setTimeout(() => completed.delete(integrationId), CACHE_TTL_MS).unref();
    completed.set(integrationId, { connection, expiresAt: Date.now() + CACHE_TTL_MS, result, timer });
    if (completed.size > CACHE_LIMIT) removeCompletedScan(completed.keys().next().value!);
    return result;
  }).finally(() => {
    if (inFlight.get(key)?.controller === controller) inFlight.delete(key);
    const left = (organizationScans.get(organizationId) ?? 1) - 1;
    if (left > 0) organizationScans.set(organizationId, left);
    else organizationScans.delete(organizationId);
  });
  inFlight.set(key, { integrationId, controller, read });
  return read;
}
