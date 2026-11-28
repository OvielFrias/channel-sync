import { prisma } from '../prisma.js';
import { fetchStoreInventory, type ShopifyInventoryItem, type StoreInventoryReads } from './shopify-inventory.js';
import { serializeBusinessHealthRead } from './client-business-health.js';
import { alertTransaction, clientDataRevision } from './client-data-revision.js';

// Low-stock alerts are opened and closed here, once per scheduled check.

export const STOCK_METRIC_TYPE = 'inventory';
export const STOCK_METRIC_KEY = 'stock_units';

export interface StockCheckResult {
  clientsChecked: number;
  opened: number;
  refreshed: number;
  resolved: number;
  failed: number;
}

/** The threshold that governs one variant: variant rule, then product rule, then the client default. */
function thresholdFor(item: ShopifyInventoryItem, rules: Map<string, number>): number | null {
  return rules.get(item.variantId) ?? rules.get(item.productId) ?? rules.get('') ?? null;
}

// The first occurrence of an alert for a variant owns the plain key; a later crossing after a
// recovery gets the next numbered key, so history stays auditable and unique per client.
export function stockDedupeKey(variantId: string, occurrence: number): string {
  return occurrence <= 1 ? `low_stock:${variantId}` : `low_stock:${variantId}#${occurrence}`;
}

export function stockAlertText(item: ShopifyInventoryItem, threshold: number) {
  const variant = item.variantTitle && item.variantTitle !== 'Default Title' ? ` — ${item.variantTitle}` : '';
  return {
    title: `Low stock: ${item.productTitle}${variant}`,
    message: `${item.quantity} left, below the ${threshold}-unit threshold`,
  };
}

/**
 * One pass of the low-stock check: opens one alert per variant that falls below its threshold,
 * keeps an already-open alert updated instead of duplicating it, and resolves alerts whose
 * variant is back above its threshold, is no longer tracked, or is no longer sold. A store that
 * cannot be read is skipped so its alerts are never resolved on missing data.
 *
 * `clientIds` bounds the run to those clients, which is how an on-demand check stays inside the
 * caller's authority. The scheduled run passes nothing and covers every client with a rule.
 */
export async function checkStockAlerts(
  now: Date = new Date(),
  options: { clientIds?: string[]; inventoryReads?: StoreInventoryReads } = {},
): Promise<StockCheckResult> {
  const result: StockCheckResult = { clientsChecked: 0, opened: 0, refreshed: 0, resolved: 0, failed: 0 };

  // Clients with a rule to apply, plus clients still carrying an open alert after their last
  // rule was disabled or deleted, so those alerts can be closed too.
  const clients = await prisma.client.findMany({
    where: {
      ...(options.clientIds ? { id: { in: options.clientIds } } : {}),
      OR: [
        { stockAlertRules: { some: { type: 'STOCK_UNITS', enabled: true } } },
        { notifications: { some: { metricType: STOCK_METRIC_TYPE, metricKey: STOCK_METRIC_KEY, resolvedAt: null } } },
        ...(options.inventoryReads ? [{ integrations: { some: {
          platform: 'shopify', enabled: true, shopifyCredential: { is: { encryptedAccessToken: { not: null } } },
        } } }] : []),
      ],
    },
    select: {
      id: true,
      organizationId: true,
      stockAlertRules: { where: { type: 'STOCK_UNITS', enabled: true }, select: { productKey: true, thresholdUnits: true } },
      _count: { select: { notifications: {
        where: { metricType: STOCK_METRIC_TYPE, metricKey: STOCK_METRIC_KEY, resolvedAt: null },
      } } },
      integrations: {
        where: {
          platform: 'shopify', enabled: true,
          shopifyCredential: { is: { encryptedAccessToken: { not: null } } },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      },
    },
    orderBy: { id: 'asc' },
  });

  for (const client of clients) {
    const rules = new Map(client.stockAlertRules.flatMap(rule => rule.thresholdUnits == null ? [] : [[rule.productKey, rule.thresholdUnits]]));
    const inventory = new Map<string, ShopifyInventoryItem>();
    let readable = true;
    const revision = await clientDataRevision(prisma, client.id);
    const readInventory = async () => {
      for (const integration of client.integrations) {
        try {
          const items = await fetchStoreInventory(integration.id, !!options.inventoryReads);
          options.inventoryReads?.set(integration.id, { status: 'fulfilled', value: items, dataRevision: revision });
          for (const item of items) {
            if (!inventory.has(item.variantId)) inventory.set(item.variantId, item);
          }
        } catch (error) {
          options.inventoryReads?.set(integration.id, { status: 'rejected', reason: error, dataRevision: revision });
          readable = false;
          result.failed++;
          console.error(`Stock check failed for client ${client.id}:`, error instanceof Error ? error.message : error);
        }
      }
    };
    if (options.inventoryReads) await serializeBusinessHealthRead(client.id, readInventory);
    else await readInventory();
    if (!client.stockAlertRules.length && !client._count.notifications) continue;
    // Without a store to read there is no evidence either way, so its alerts stay untouched.
    if (!readable || !client.integrations.length) continue;
    result.clientsChecked++;
    // The alerts are written in one transaction, and only while no source data was removed since the
    // inventory was read: an erasure meanwhile leaves no alert naming the erased store's products.
    const counts = await alertTransaction(async prisma => {
    const counts = { opened: 0, refreshed: 0, resolved: 0 };
    if (await clientDataRevision(prisma, client.id) !== revision) return counts;
    const result = counts;

    const open = await prisma.notification.findMany({
      where: { clientId: client.id, metricType: STOCK_METRIC_TYPE, metricKey: STOCK_METRIC_KEY, resolvedAt: null },
      select: {
        id: true, subjectKey: true, currentValue: true, thresholdValue: true, title: true, message: true,
      },
    });
    const openByVariant = new Map(open.map(row => [row.subjectKey ?? '', row]));
    const pastOccurrences = new Map((await prisma.notification.groupBy({
      by: ['subjectKey'],
      where: { clientId: client.id, metricType: STOCK_METRIC_TYPE, metricKey: STOCK_METRIC_KEY, resolvedAt: { not: null } },
      _count: { _all: true },
    })).map(row => [row.subjectKey ?? '', row._count._all]));
    // An alert whose variant left the store's catalogue (or whose rule is gone) can never be
    // restocked, so it is resolved with the rest.
    for (const row of open) {
      const item = inventory.get(row.subjectKey ?? '');
      const threshold = item ? thresholdFor(item, rules) : null;
      if (threshold == null || !item) {
        await prisma.notification.update({ where: { id: row.id }, data: { resolvedAt: now } });
        result.resolved++;
      }
    }

    for (const item of inventory.values()) {
      const threshold = thresholdFor(item, rules);
      if (threshold == null) continue;
      const existing = openByVariant.get(item.variantId);
      const low = item.tracked && item.quantity != null && item.quantity < threshold;

      if (!low) {
        // Restocked, or no longer tracked: an open alert stops being true.
        if (existing) {
          await prisma.notification.update({ where: { id: existing.id }, data: { resolvedAt: now } });
          result.resolved++;
        }
        continue;
      }

      const { title, message } = stockAlertText(item, threshold);
      if (existing) {
        // Still below: the same alert follows the stock, and never duplicates itself.
        const currentValue = BigInt(item.quantity as number);
        const thresholdValue = BigInt(threshold);
        if (existing.currentValue !== currentValue || existing.thresholdValue !== thresholdValue
            || existing.title !== title || existing.message !== message) {
          await prisma.notification.update({
            where: { id: existing.id },
            data: { currentValue, thresholdValue, title, message },
          });
          result.refreshed++;
        }
        continue;
      }

      // Each past resolution of this variant bumps the occurrence, so no key is ever reused.
      const previous = pastOccurrences.get(item.variantId) ?? 0;
      try {
        await prisma.notification.create({
          data: {
            organizationId: client.organizationId,
            clientId: client.id,
            severity: 'WARNING',
            title,
            message,
            metricType: STOCK_METRIC_TYPE,
            metricKey: STOCK_METRIC_KEY,
            subjectKey: item.variantId,
            currentValue: BigInt(item.quantity as number),
            valueScale: 0,
            thresholdValue: BigInt(threshold),
            thresholdOperator: 'lt',
            sourceAt: now,
            dedupeKey: stockDedupeKey(item.variantId, previous + 1),
          },
        });
        result.opened++;
      } catch (error) {
        // A concurrent check opened this variant first; its alert already covers the crossing.
        if ((error as { code?: string }).code !== 'P2002') throw error;
      }
    }
    return counts;
    });
    result.opened += counts.opened;
    result.refreshed += counts.refreshed;
    result.resolved += counts.resolved;
  }
  return result;
}
