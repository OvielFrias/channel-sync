import { Prisma } from '../../generated/client.js';
import { prisma } from '../prisma.js';
import { refreshBusinessHealthSnapshot } from './client-business-health.js';
import { alertTransaction, clientDataRevision } from './client-data-revision.js';
import type { StoreInventoryReads } from './shopify-inventory.js';

export const BUSINESS_HEALTH_METRIC_TYPE = 'business_health';
export const businessHealthRuleTypes = ['STOCK_RUNWAY', 'BREAK_EVEN_ROAS'] as const;
type RuleType = typeof businessHealthRuleTypes[number];
type Client = { id: string; organizationId: string; reportingTimezone: string };

type Crossing = {
  subjectKey: string | null;
  title: string;
  message: string;
};

/** Applies one series' crossings, only while the client's data revision is still `revision`. */
async function reconcile(
  client: Client, metricKey: string, crossings: Crossing[], now: Date, revision: number,
) {
  return alertTransaction(async db => {
    // Source data removed since the read: nothing from it is written (the removal cleared its alerts).
    if (await clientDataRevision(db, client.id) !== revision) return { opened: 0, resolved: 0 };
    return reconcileSeries(db, client, metricKey, crossings, now);
  });
}

async function reconcileSeries(
  prisma: Prisma.TransactionClient, client: Client, metricKey: string, crossings: Crossing[], now: Date,
) {
  const series = { clientId: client.id, metricType: BUSINESS_HEALTH_METRIC_TYPE, metricKey };
  const open = await prisma.notification.findMany({
    where: { ...series, resolvedAt: null },
    select: { id: true, subjectKey: true, title: true, message: true, sourceAt: true },
  });
  const openBySubject = new Map(open.map(row => [row.subjectKey, row]));
  const crossed = new Set(crossings.map(row => row.subjectKey));
  let resolved = 0;
  let opened = 0;
  for (const row of open) {
    if (!crossed.has(row.subjectKey) && row.sourceAt <= now) {
      const result = await prisma.notification.updateMany({ where: { id: row.id, resolvedAt: null }, data: { resolvedAt: now } });
      resolved += result.count;
    }
  }

  for (const crossing of crossings) {
    const existing = openBySubject.get(crossing.subjectKey);
    if (existing) {
      if (existing.sourceAt <= now && (existing.title !== crossing.title || existing.message !== crossing.message)) {
        await prisma.notification.updateMany({
          where: { id: existing.id, resolvedAt: null },
          data: { title: crossing.title, message: crossing.message },
        });
      }
      continue;
    }
    const previous = await prisma.notification.count({
      where: { ...series, subjectKey: crossing.subjectKey, resolvedAt: { not: null } },
    });
    const subject = crossing.subjectKey ? ':' + crossing.subjectKey : '';
    const occurrence = previous ? '#' + (previous + 1) : '';
    try {
      await prisma.notification.create({
        data: {
          ...series, ...crossing,
          organizationId: client.organizationId, severity: 'WARNING', thresholdOperator: 'lt',
          sourceAt: now, dedupeKey: `${metricKey}${subject}${occurrence}`,
        },
      });
      opened++;
    } catch (error) {
      // Another run inserted the same occurrence first.
      if ((error as { code?: string }).code !== 'P2002') throw error;
    }
  }
  return { opened, resolved };
}

export async function checkBusinessHealthAlerts(now = new Date(), clientIds?: string[],
  options: {
    inventoryReads?: StoreInventoryReads;
    failedShopifyOrders?: ReadonlySet<string>;
    syncedMeta?: ReadonlySet<string>;
    comparisonRanges?: ReadonlyMap<string, { from: string; to: string }>;
  } = {},
) {
  const clients = await prisma.client.findMany({
    where: {
      ...(clientIds ? { id: { in: clientIds } } : {}),
      OR: [
        { integrations: { some: {
          platform: 'shopify', enabled: true, shopifyCredential: { is: { encryptedAccessToken: { not: null } } },
        } } },
        { notifications: { some: { metricType: BUSINESS_HEALTH_METRIC_TYPE, resolvedAt: null } } },
      ],
    },
    select: {
      id: true, organizationId: true, reportingTimezone: true,
      stockAlertRules: {
        where: { type: { in: [...businessHealthRuleTypes] }, productKey: '' },
        select: { type: true, enabled: true },
      },
    },
  });
  const totals = { opened: 0, resolved: 0, failed: 0 };
  for (const client of clients) {
    try {
      const enabled = (type: RuleType) => client.stockAlertRules.find(rule => rule.type === type)?.enabled ?? true;
      const runwayEnabled = enabled('STOCK_RUNWAY');
      const roasEnabled = enabled('BREAK_EVEN_ROAS');
      const revision = await clientDataRevision(prisma, client.id);
      const health = await refreshBusinessHealthSnapshot(client, now, options, options.comparisonRanges?.get(client.id));
      // Source data was removed during the refresh: nothing it read is used.
      if (!health) continue;

      if (health.hasShopify && !health.runwayAvailable) totals.failed++;

      const apply = async (metricKey: string, crossings: Crossing[]) => {
        const result = await reconcile(client, metricKey, crossings, now, revision);
        totals.opened += result.opened;
        totals.resolved += result.resolved;
      };

      // A failed Shopify read cannot be evidence of recovery.
      if (!runwayEnabled || health.runwayAvailable) {
        const rows = runwayEnabled ? health.stockRunway : [];
        const crossings = rows.flatMap(row => {
          if (!row.belowLeadTime || row.daysLeft === null) return [];
          const variant = row.variantTitle === 'Default Title' ? row.productTitle : `${row.productTitle} · ${row.variantTitle}`;
          return [{
            subjectKey: row.variantId, title: `Stock runs out before reorder: ${variant}`,
            message: `${row.daysLeft.toFixed(2)} days of stock left with a ${row.leadTimeDays}-day lead time.`,
          }];
        });
        await apply('stock_runway', crossings);
      }

      const actual = health.actualMetaRoas;
      const target = health.breakEvenRoas;
      if (health.comparisonAvailable && (!roasEnabled || (actual != null && target != null))) {
        const crossings = roasEnabled && health.belowBreakEven && actual != null && target != null ? [{
          subjectKey: null, title: 'Meta ROAS below break-even ROAS',
          message: `Meta ROAS is ${new Prisma.Decimal(actual).toFixed(2)}× against a ${new Prisma.Decimal(target).toFixed(2)}× break-even ROAS${health.isEstimate ? ' (estimate)' : ''}.`,
        }] : [];
        await apply('break_even_roas', crossings);
      }

    } catch (error) {
      totals.failed++;
      console.error(`Business health alerts failed for client ${client.id}:`, error);
    }
  }
  return totals;
}
