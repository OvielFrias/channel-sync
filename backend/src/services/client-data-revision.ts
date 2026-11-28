import { GraphQLError } from 'graphql';
import type { Prisma } from '../../generated/client.js';
import { prisma } from '../prisma.js';
import { BUSINESS_HEALTH_METRIC_TYPE } from './business-health-alerts.js';
import { STOCK_METRIC_TYPE } from './stock-alerts.js';

type Db = Prisma.TransactionClient | typeof prisma;

/** The client's data revision, or -1 for a client that no longer exists. */
export async function clientDataRevision(db: Db, clientId: string): Promise<number> {
  return (await db.client.findUnique({ where: { id: clientId }, select: { dataRevision: true } }))?.dataRevision ?? -1;
}

async function revisions(clientIds: string[]) {
  const rows = await prisma.client.findMany({ where: { id: { in: clientIds } }, select: { id: true, dataRevision: true } });
  return JSON.stringify(clientIds.map(id => rows.find(row => row.id === id)?.dataRevision ?? -1));
}

/**
 * Runs a read of these clients' data, and discards and repeats it when source data was removed while
 * it ran (a shop erasure, a deleted integration), so data loaded before the removal is never returned.
 */
export async function withClientDataRevisions<T>(clientIds: string[], read: () => Promise<T>): Promise<T> {
  const ids = [...new Set(clientIds)].sort();
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await revisions(ids);
    const result = await read();
    if (await revisions(ids) === before) return result;
  }
  throw new GraphQLError('Client data changed while it was read. Reload to try again.');
}

/**
 * Called in the transaction that removes a client's source data (a shop erasure, deleted integrations):
 * advances the revision and removes the Business Health snapshot built from it. When a Shopify store is
 * removed (`shopifyClientIds`), the alerts that name its products and stock go too: stock alerts and
 * Business Health stock runway alerts; they reopen on the next check if they still apply. Other alerts
 * keep their history. Callers drop in-memory reads after the commit (invalidateBusinessHealthReads).
 */
export async function clientDataRemoved(db: Prisma.TransactionClient, clientIds: string[], shopifyClientIds: string[] = clientIds) {
  const ids = [...new Set(clientIds)];
  if (!ids.length) return;
  await db.client.updateMany({ where: { id: { in: ids } }, data: { dataRevision: { increment: 1 } } });
  await db.businessHealthSnapshot.deleteMany({ where: { clientId: { in: ids } } });
  const shops = [...new Set(shopifyClientIds)];
  if (!shops.length) return;
  await db.notification.deleteMany({ where: { clientId: { in: shops }, OR: [
    { metricType: STOCK_METRIC_TYPE },
    { metricType: BUSINESS_HEALTH_METRIC_TYPE, metricKey: 'stock_runway' },
  ] } });
}
