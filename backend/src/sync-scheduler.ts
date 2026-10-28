import cron from 'node-cron';
import { prisma } from './prisma.js';
import { syncShopifyDailyMetricsFor, syncShopifyOrdersFor } from './shopify-resolvers.js';
import { syncMetaInsightsFor } from './meta-resolvers.js';
import { syncEmailReportsFor } from './services/email-reports.js';
import { checkStockAlerts } from './services/stock-alerts.js';

// Daily at 02:00 UTC unless SYNC_SCHEDULE overrides it; "off" disables scheduled syncing.
const DEFAULT_SCHEDULE = '0 2 * * *';
const SYNC_DAYS = 30;

let running: Promise<void> | null = null;

/** Syncs every enabled, connected integration. One failing integration never stops the others. */
export function syncAllIntegrations(): Promise<void> {
  // The startup run and the daily run must not overlap.
  running ??= runSync().finally(() => { running = null; });
  return running;
}

async function runSync() {
  const started = Date.now();
  const shopify = await prisma.integration.findMany({
    where: { platform: 'shopify', enabled: true,
      shopifyCredential: { is: { encryptedAccessToken: { not: null } } } },
    select: { id: true, sourceAccountId: true, sourceTimezone: true },
  });
  // Live Meta reads need a connection in the client's organization and a registered account currency.
  const meta = await prisma.integration.findMany({
    where: { platform: 'meta_ads', enabled: true, currency: { not: null },
      client: { organization: { metaConnection: { isNot: null } } } },
    select: { id: true, sourceAccountId: true, sourceTimezone: true, currency: true },
  });

  // Klaviyo and Omnisend accounts each read with their own stored key.
  const email = await prisma.integration.findMany({
    where: { platform: { in: ['klaviyo', 'omnisend'] }, enabled: true, emailCredential: { isNot: null } },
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
    await attempt(`${integration.platform} ${integration.sourceAccountId}`, () => syncEmailReportsFor(integration, SYNC_DAYS));
  }
  // Live inventory is read after the metric syncs, so the alerts use the same run's boundaries.
  await attempt('stock alerts', () => checkStockAlerts());
  console.log(`Sync finished: ${shopify.length} Shopify, ${meta.length} Meta, ${email.length} email integrations, ${failed} failed, ${Date.now() - started}ms`);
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
