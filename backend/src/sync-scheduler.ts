import cron from 'node-cron';
import { prisma } from './prisma.js';
import { syncShopifyDailyMetricsFor, syncShopifyOrdersFor } from './shopify-resolvers.js';
import { syncMetaInsightsFor } from './meta-resolvers.js';
import { syncEmailReportsFor } from './services/email-reports.js';
import { checkBusinessHealthAlerts } from './services/business-health-alerts.js';
import { checkStockAlerts } from './services/stock-alerts.js';

// Daily at 02:00 UTC unless SYNC_SCHEDULE overrides it; "off" disables scheduled syncing.
const DEFAULT_SCHEDULE = '0 2 * * *';
const SYNC_DAYS = 30;
// Email insights compare sends across a year; the reports cover at most one year.
const EMAIL_SYNC_DAYS = 365;

let running: Promise<void> | null = null;
let tail: Promise<void> = Promise.resolve();
const firstSyncs = new Set<string>();

// Runs one sync at a time, so first syncs, the startup run and the daily run never overlap.
function queued(job: () => Promise<void>): Promise<void> {
  const result = tail.then(job);
  tail = result.catch(() => {});
  return result;
}

/** Syncs every enabled, connected integration. One failing integration never stops the others. */
export function syncAllIntegrations(): Promise<void> {
  running ??= queued(() => runSync()).finally(() => { running = null; });
  return running;
}

/**
 * Starts the first sync for newly connected integrations without making the caller wait.
 * Integrations that are disabled or not fully connected are skipped, as in the daily run.
 * SYNC_SCHEDULE=off turns this off too.
 */
export function startFirstSync(integrationIds: string[]): Promise<void> {
  if (process.env.SYNC_SCHEDULE?.trim() === 'off') return Promise.resolve();
  const ids = integrationIds.filter(id => !firstSyncs.has(id));
  if (!ids.length) return Promise.resolve();
  ids.forEach(id => firstSyncs.add(id));
  return queued(() => runSync(ids))
    .catch(error => console.error('First sync failed:', error))
    .finally(() => ids.forEach(id => firstSyncs.delete(id)));
}

/** Resolves once every sync queued so far has finished. */
export function syncQueueIdle(): Promise<void> {
  return tail;
}

async function runSync(only?: string[]) {
  const started = Date.now();
  const scope = only ? { id: { in: only } } : {};
  const shopify = await prisma.integration.findMany({
    where: { ...scope, platform: 'shopify', enabled: true,
      shopifyCredential: { is: { encryptedAccessToken: { not: null } } } },
    select: { id: true, clientId: true, sourceAccountId: true, sourceTimezone: true },
  });
  // Live Meta reads need a connection in the client's organization and a registered account currency.
  const meta = await prisma.integration.findMany({
    where: { ...scope, platform: 'meta_ads', enabled: true, currency: { not: null },
      client: { organization: { metaConnection: { isNot: null } } } },
    select: { id: true, clientId: true, sourceAccountId: true, sourceTimezone: true, currency: true },
  });

  // Klaviyo and Omnisend accounts each read with their own stored key.
  const email = await prisma.integration.findMany({
    where: { ...scope, platform: { in: ['klaviyo', 'omnisend'] }, enabled: true, emailCredential: { isNot: null } },
    select: { id: true, platform: true, sourceAccountId: true, sourceTimezone: true, currency: true },
  });

  let failed = 0;
  const attempt = async (label: string, sync: () => Promise<unknown>) => {
    try {
      console.log(`Sync ${label}:`, JSON.stringify(await sync()));
    } catch (error) {
      failed++;
      console.error(`Sync ${label} failed:`, error instanceof Error ? error.message : error);
    }
  };
  for (const integration of shopify) {
    await attempt(`shopify ${integration.sourceAccountId} orders`, () => syncShopifyOrdersFor(integration, SYNC_DAYS));
    await attempt(`shopify ${integration.sourceAccountId} daily`, () => syncShopifyDailyMetricsFor(integration, SYNC_DAYS));
  }
  for (const integration of meta) {
    await attempt(`meta ${integration.sourceAccountId}`, () => syncMetaInsightsFor(integration, SYNC_DAYS, false));
  }
  for (const integration of email) {
    await attempt(`${integration.platform} ${integration.sourceAccountId}`, () => syncEmailReportsFor(integration, EMAIL_SYNC_DAYS));
  }
  // Live inventory is read after the metric syncs, so the alerts use the same run's boundaries.
  // A first sync checks only the clients of the stores it just connected.
  if (!only || shopify.length) {
    const clientIds = only ? [...new Set(shopify.map(integration => integration.clientId))] : undefined;
    await attempt('stock alerts', () => checkStockAlerts(new Date(), { clientIds }));
  }
  if (!only || shopify.length || meta.length) {
    const clientIds = only ? [...new Set([...shopify, ...meta].map(integration => integration.clientId))] : undefined;
    await attempt('business health alerts', () => checkBusinessHealthAlerts(new Date(), clientIds));
  }
  console.log(`${only ? 'First sync' : 'Sync'} finished: ${shopify.length} Shopify, ${meta.length} Meta, ${email.length} email integrations, ${failed} failed, ${Date.now() - started}ms`);
}

/** Runs one sync now, then on the schedule. */
export function startSyncScheduler() {
  const schedule = process.env.SYNC_SCHEDULE?.trim() || DEFAULT_SCHEDULE;
  if (schedule === 'off') return;
  if (!cron.validate(schedule)) {
    console.error(`Invalid SYNC_SCHEDULE "${schedule}": scheduled sync disabled`);
    return;
  }
  const run = () => syncAllIntegrations().catch(error => console.error('Sync failed:', error));
  void run();
  cron.schedule(schedule, run, { name: 'daily-sync', timezone: 'UTC', noOverlap: true });
  console.log(`Sync scheduled: "${schedule}" UTC`);
}
