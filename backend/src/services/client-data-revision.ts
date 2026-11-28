import type { Prisma } from '../../generated/client.js';
import { prisma } from '../prisma.js';
import { BUSINESS_HEALTH_METRIC_TYPE } from './business-health-alerts.js';
import { STOCK_METRIC_TYPE } from './stock-alerts.js';

type Db = Prisma.TransactionClient | typeof prisma;

/** The client's data revision, or -1 for a client that no longer exists. */
export async function clientDataRevision(db: Db, clientId: string): Promise<number> {
  return (await db.client.findUnique({ where: { id: clientId }, select: { dataRevision: true } }))?.dataRevision ?? -1;
}

/**
 * Called in the transaction that removes a client's source data (a shop erasure, deleted integrations):
 * advances the revision, and removes what was derived from that data, the Business Health snapshot and
 * the Business Health and stock alerts, which name products and stock levels. Alerts that still apply
 * reopen on the next check. Callers drop in-memory reads after the commit (invalidateBusinessHealthReads).
 */
export async function clientDataRemoved(db: Prisma.TransactionClient, clientIds: string[]) {
  const ids = [...new Set(clientIds)];
  if (!ids.length) return;
  await db.client.updateMany({ where: { id: { in: ids } }, data: { dataRevision: { increment: 1 } } });
  await db.businessHealthSnapshot.deleteMany({ where: { clientId: { in: ids } } });
  await db.notification.deleteMany({ where: { clientId: { in: ids }, metricType: { in: [BUSINESS_HEALTH_METRIC_TYPE, STOCK_METRIC_TYPE] } } });
}
