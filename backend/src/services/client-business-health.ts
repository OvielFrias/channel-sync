import { Prisma } from '../../generated/client.js';
import { GraphQLError } from 'graphql';
import { prisma } from '../prisma.js';
import { clientDataRevision } from './client-data-revision.js';
import { decimalText } from '../shopify-resolvers.js';
import { actualMetaRoas, breakEven, Decimal, fixedExpenses, stockRunway, type MetaMoney } from './business-health.js';
import { addDays, localMidnightInstant, storeDate } from './shopify-daily.js';
import { calculateCac, calculateProfit, defaultPaybackDays } from './business-health-profit.js';
import {
  businessHealthExpenses, businessHealthFallbackCosts, businessHealthStores, customerKey,
  eligibleShopifyOrders, hasOrderBackfill, storedBusinessHealthActivity,
} from './business-health-orders.js';
import { fetchStoreInventory, type ShopifyInventoryItem, type StoreInventoryReads } from './shopify-inventory.js';
import { ATTRIBUTION_KEY } from './meta-metric-mapping.js';

type HealthClient = { id: string; reportingTimezone: string };
type Range = { from: string; to: string };
type ReadOptions = {
  inventoryReads?: StoreInventoryReads; syncedMeta?: ReadonlySet<string>; skipInventory?: boolean; failedShopifyOrders?: ReadonlySet<string>;
  // Set by refreshBusinessHealthSnapshot: inventory read under another revision is not used.
  dataRevision?: number;
};

export const BUSINESS_HEALTH_FORMULA_VERSION = 2;

const CACHE_TTL_MS = 2 * 60_000;
const CACHE_LIMIT = 256;
const SNAPSHOT_MAX_AGE_MS = 36 * 60 * 60_000;
const pendingReads = new Map<string, Promise<unknown>>();

export async function serializeBusinessHealthRead<T>(clientId: string, read: () => Promise<T>): Promise<T> {
  const pending = (pendingReads.get(clientId) ?? Promise.resolve()).catch(() => {}).then(read);
  pendingReads.set(clientId, pending);
  try {
    return await pending;
  } finally {
    if (pendingReads.get(clientId) === pending) pendingReads.delete(clientId);
  }
}

export function isBusinessHealthSnapshotStale(computedAt: Date, now: Date) {
  return now.getTime() - computedAt.getTime() >= SNAPSHOT_MAX_AGE_MS;
}

export function closedBusinessHealthRange(client: Pick<HealthClient, 'reportingTimezone'>, now: Date, days: number): Range {
  const today = storeDate(now.getTime(), client.reportingTimezone);
  return { from: addDays(today, -days), to: addDays(today, -1) };
}

export async function fetchClientBusinessHealth(
  client: HealthClient, { from, to }: Range, now = new Date(), options: ReadOptions = {},
) {
  const { id: clientId, reportingTimezone } = client;
  const today = storeDate(now.getTime(), reportingTimezone);
  const salesThrough = to < today ? to : addDays(today, -1);
  const velocityStart = addDays(today, -30);
  const weekStart = addDays(today, -7);
  // Only include whole reporting days that are entirely inside the permission window.
  const recentHistoryStart = addDays(storeDate(now.getTime() - 60 * 86_400_000, reportingTimezone), 1);
  const [stores, settings, defaults, expenses, metaRows, metaAccounts] = await Promise.all([
    businessHealthStores(clientId),
    prisma.productSetting.findMany({ where: { clientId } }),
    prisma.clientBusinessDefault.findUnique({ where: { clientId } }),
    businessHealthExpenses(clientId, { from, to: salesThrough }),
    prisma.metric.findMany({
      where: {
        integration: { clientId, enabled: true, platform: 'meta_ads' },
        isMock: false,
        granularity: 'day',
        sourceKey: { gte: 'day:' + from, lte: 'day:' + salesThrough },
        OR: [
          { metricKey: 'ad_spend', attributionKey: 'none' },
          { metricKey: 'conversion_value', attributionKey: ATTRIBUTION_KEY },
        ],
      },
      select: { integrationId: true, sourceKey: true, metricKey: true, valueScaled: true, scale: true, currency: true },
    }),
    prisma.integration.findMany({
      where: { clientId, enabled: true, platform: 'meta_ads' },
      select: { id: true, currency: true, sourceTimezone: true, businessHealthMetaSync: true },
    }),
  ]);
  const hasShopify = stores.length > 0;
  const hasBackfill = stores.every(hasOrderBackfill);
  const rangeCovered = (start: string) => hasBackfill && stores.every(({ shopifyOrderSync: state }) =>
    state!.historyComplete || state!.readAllOrdersGranted || start >= recentHistoryStart);
  const historyAvailable = rangeCovered(from);
  const ordersAvailable = stores.every(store => !options.failedShopifyOrders?.has(store.id));
  const settingsByVariant = new Map(settings.map(setting => [setting.productKey, setting]));
  const storedMeta = new Map<string, Partial<MetaMoney>>();
  const accounts = new Map(metaAccounts.map(account => [account.id, account]));
  for (const row of metaRows) {
    if (row.currency !== accounts.get(row.integrationId)?.currency) continue;
    const key = row.integrationId + ':' + row.sourceKey.slice(4);
    const values = storedMeta.get(key) ?? {};
    values[row.metricKey === 'ad_spend' ? 'spend' : 'revenue'] = decimalText(row.valueScaled, row.scale);
    storedMeta.set(key, values);
  }
  const meta: MetaMoney[] = [];
  const metaByDay: { day: string; spend: string }[] = [];
  let metaCovered = metaAccounts.length > 0 && from <= salesThrough;
  const metaCurrencies = new Set(metaAccounts.flatMap(account => account.currency ? [account.currency] : []));
  for (const account of metaAccounts) {
    const sync = account.businessHealthMetaSync;
    const freshDays = sync?.days as Record<string, MetaMoney> | undefined;
    if (!account.currency) {
      metaCovered = false;
      continue;
    }
    const accountToday = storeDate(now.getTime(), account.sourceTimezone);
    const syncFailed = options.syncedMeta && (!options.syncedMeta.has(account.id) || !sync?.succeeded);
    if (salesThrough >= accountToday || syncFailed) metaCovered = false;
    for (let day = from; day <= salesThrough && day < accountToday; day = addDays(day, 1)) {
      const saved = storedMeta.get(account.id + ':' + day);
      const comparison = options.syncedMeta || (sync && day >= sync.from && day <= sync.to) ? freshDays?.[day] : saved;
      // Spend contributes to profit and CAC even when purchase value is missing.
      const spend = comparison?.spend ?? saved?.spend;
      if (spend != null) metaByDay.push({ day, spend });
      if (comparison?.spend == null || comparison.revenue == null) metaCovered = false;
      else meta.push({ spend: comparison.spend, revenue: comparison.revenue });
    }
  }
  const range = { from, to: salesThrough };
  const velocityRange = { from: velocityStart, to: addDays(today, -1) };
  const salesAvailable = hasShopify && rangeCovered(velocityStart) && ordersAvailable;
  const activity = await storedBusinessHealthActivity(
    stores,
    [...(historyAvailable ? [range] : []), ...(salesAvailable && !options.skipInventory ? [velocityRange] : [])],
    historyAvailable ? range : { from: today, to: salesThrough },
    reportingTimezone,
  );
  const refundOrderIds = new Set(activity.refunds.map(refund => refund.orderId));
  const currencies = new Set(stores.flatMap(store => store.currency ? [store.currency] : []));
  if (defaults?.currency) currencies.add(defaults.currency.toUpperCase());
  const sold = new Map<string, { units30: number; units7: number }>();
  for (const order of activity.orders) {
    if ((order.day >= from && order.day <= salesThrough && order.lines.length > 0) || refundOrderIds.has(order.id)) {
      if (order.currency) currencies.add(order.currency);
    }
    if (order.day < velocityStart || order.day >= today) continue;
    for (const line of order.lines) {
      if (line.variantId === null) continue;
      const key = order.storeId + ':' + line.variantId;
      const units = sold.get(key) ?? { units30: 0, units7: 0 };
      units.units30 += line.units;
      if (order.day >= weekStart) units.units7 += line.units;
      sold.set(key, units);
    }
  }
  if (!currencies.size && metaCurrencies.size === 1) {
    for (const value of metaCurrencies) currencies.add(value);
  }

  const stockRunwayRows = [];
  let inventoryAvailable = hasShopify && !options.skipInventory;
  for (const store of options.skipInventory ? [] : stores) {
    let items: ShopifyInventoryItem[];
    try {
      if (options.inventoryReads) {
        const inventory = options.inventoryReads.get(store.id);
        if (inventory?.status !== 'fulfilled') throw inventory?.reason ?? new Error('No inventory from this stock check');
        if (options.dataRevision !== undefined && inventory.dataRevision !== options.dataRevision) {
          throw new Error('Inventory was read before the client\'s data changed');
        }
        items = inventory.value;
      } else {
        items = await fetchStoreInventory(store.id, true);
      }
    } catch (error) {
      inventoryAvailable = false;
      console.error(`Business health inventory read failed for integration ${store.id}:`, error instanceof Error ? error.message : error);
      continue;
    }

    for (const item of items) {
      const setting = settingsByVariant.get(item.variantId);
      const units = sold.get(store.id + ':' + item.variantId);
      const runway = stockRunway(today, item.quantity, units?.units30 ?? 0, units?.units7 ?? 0,
        setting?.leadTimeDays ?? null, defaults?.defaultLeadTimeDays ?? null);
      stockRunwayRows.push({
        ...item,
        ...runway,
        velocity30: salesAvailable ? runway.velocity30 : null,
        velocity7: salesAvailable ? runway.velocity7 : null,
        units30: salesAvailable ? units?.units30 ?? 0 : null,
        units7: salesAvailable ? units?.units7 ?? 0 : null,
        fallbackUnitCost: setting?.fallbackUnitCost ?? null,
        variantLeadTimeDays: setting?.leadTimeDays ?? null,
      });
    }
  }

  const currency = currencies.size === 1 ? [...currencies][0] : null;
  const runwayAvailable = inventoryAvailable && salesAvailable;
  const compatibleMeta = metaCurrencies.size <= 1 && (!currency || !metaCurrencies.size || metaCurrencies.has(currency));
  const marginStatus = !hasShopify ? 'NO_SHOPIFY'
    : !historyAvailable ? 'HISTORY_UNAVAILABLE'
    : !ordersAvailable ? 'UNAVAILABLE'
    : currencies.size > 1 ? 'MIXED_CURRENCY' : 'READY';
  const metaRoasAvailable = metaCovered && metaCurrencies.size === 1;
  const comparisonAvailable = marginStatus === 'READY' && metaRoasAvailable && compatibleMeta;
  const comparisonMeta = comparisonAvailable ? meta : [];
  const actual = actualMetaRoas(metaRoasAvailable ? meta : []);
  const profit = marginStatus === 'READY' ? calculateProfit({
    ...activity, expenses, fallbackCosts: businessHealthFallbackCosts(settings),
  }, range, metaByDay, !compatibleMeta) : null;
  const margin = profit ? breakEven(profit.totals.netSales, profit.totals.contributionBeforeAds, comparisonMeta) : null;
  const cacMetaSpend = compatibleMeta
    ? metaByDay.reduce((sum, row) => sum.plus(row.spend), new Decimal(0)).toFixed() : null;
  return {
    clientId, from, to, currency, hasShopify, hasMeta: metaAccounts.length > 0, inventoryAvailable, runwayAvailable,
    marginStatus,
    stockRunway: inventoryAvailable ? stockRunwayRows.sort((a, b) => Number(b.belowLeadTime) - Number(a.belowLeadTime)
      || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity)
      || a.productTitle.localeCompare(b.productTitle) || a.variantTitle.localeCompare(b.variantTitle)) : [],
    breakEvenRoas: margin?.breakEvenRoas ?? null,
    actualMetaRoas: actual.ratio,
    metaRoasAvailable,
    comparisonAvailable,
    metaCurrencyMismatch: !compatibleMeta,
    notReachable: margin?.notReachable ?? false,
    costCoverage: profit?.coverage.costCoverage ?? null,
    isEstimate: profit?.coverage.isEstimate ?? false,
    profitPerOrder: profit?.profitPerOrder ?? null,
    cacMetaSpend,
    belowBreakEven: margin?.belowBreakEven ?? false,
    fixedExpenses: currencies.size <= 1 ? fixedExpenses(expenses, from, salesThrough) : null,
    breakEvenInputs: margin && {
      netSales: margin.netSales, contribution: margin.contribution,
      metaSpend: comparisonAvailable ? actual.spend.toFixed() : null,
      metaRevenue: comparisonAvailable ? actual.revenue.toFixed() : null,
    },
  };
}

type HealthRead = Omit<Awaited<ReturnType<typeof fetchClientBusinessHealth>>, 'breakEvenInputs'>;
type CacRead = ReturnType<typeof calculateCac> | null;
type TabRead = HealthRead & { computedAt: string | null; defaultCac?: CacRead };
const cache = new Map<string, { clientId: string; expiresAt: number; health: TabRead }>();

// Bumped whenever a client's stored data changes underneath a read (such as a shop erasure), so a read
// or refresh that started before it never stores what it computed.
const generations = new Map<string, number>();
const generation = (clientId: string) => generations.get(clientId) ?? 0;

export function invalidateBusinessHealthReads(clientId: string) {
  generations.set(clientId, generation(clientId) + 1);
  for (const [key, entry] of cache) {
    if (entry.clientId === clientId) cache.delete(key);
  }
}

export async function refreshBusinessHealthSnapshot(
  client: HealthClient, now: Date, options: ReadOptions, range = closedBusinessHealthRange(client, now, 30),
) {
  return serializeBusinessHealthRead(client.id, async () => {
    const startedGeneration = generation(client.id);
    const startedRevision = await clientDataRevision(prisma, client.id);
    const { breakEvenInputs, ...health } = await fetchClientBusinessHealth(client, range, now, { ...options, dataRevision: startedRevision });
    const defaultCac = await readBusinessHealthCac(client, health, defaultPaybackDays, now).catch(error => {
      console.error(`Business health CAC read failed for client ${client.id}:`, error);
      return undefined;
    });
    const data = {
      reportingTimezone: client.reportingTimezone, formulaVersion: BUSINESS_HEALTH_FORMULA_VERSION, computedAt: new Date(),
      read: { ...health, ...(defaultCac !== undefined && { defaultCac }) },
      runwayAvailable: health.runwayAvailable, comparisonAvailable: health.comparisonAvailable,
      lowRunwayCount: health.stockRunway.filter(row => row.belowLeadTime).length,
      belowBreakEven: health.belowBreakEven, isEstimate: health.isEstimate,
      breakEvenInputs: breakEvenInputs ?? Prisma.DbNull,
    };
    // Neither stored nor returned when source data was removed since this refresh started (a shop
    // erasure, a deleted integration): what it read may include that data. The revision is compared in
    // the write's transaction, so a removal commits either before it (and is seen) or after it (and
    // deletes the snapshot). null tells the caller (alerts) to use nothing from this run.
    if (generation(client.id) !== startedGeneration) return null;
    const written = await prisma.$transaction(async db => {
      if (await clientDataRevision(db, client.id) !== startedRevision) return false;
      await db.businessHealthSnapshot.upsert({
        where: { clientId: client.id },
        create: { clientId: client.id, ...data },
        update: data,
      });
      return true;
    });
    invalidateBusinessHealthReads(client.id);
    return written ? health : null;
  });
}

export async function readScheduledBusinessHealthSnapshot(client: HealthClient, now: Date) {
  const snapshot = await prisma.businessHealthSnapshot.findUnique({
    where: { clientId: client.id },
    select: { formulaVersion: true, reportingTimezone: true, computedAt: true, read: true },
  });
  if (!snapshot || snapshot.formulaVersion !== BUSINESS_HEALTH_FORMULA_VERSION
    || snapshot.reportingTimezone !== client.reportingTimezone || isBusinessHealthSnapshotStale(snapshot.computedAt, now)) {
    return null;
  }
  return { health: snapshot.read as HealthRead, computedAt: snapshot.computedAt };
}

/**
 * Business Health for a range. Discarded and read again when the client's source data was removed while
 * it was read, so a read that loaded data before a shop erasure is never returned after it.
 */
export async function readClientBusinessHealth(client: HealthClient, range: Range, now = new Date()): Promise<TabRead> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const revision = await clientDataRevision(prisma, client.id);
    const health = await readClientBusinessHealthOnce(client, range, now, revision);
    if (await clientDataRevision(prisma, client.id) === revision) return health;
  }
  throw new GraphQLError('Business Health changed while it was read. Reload to try again.');
}

async function readClientBusinessHealthOnce(client: HealthClient, range: Range, now: Date, revision: number): Promise<TabRead> {
  const scheduledRange = closedBusinessHealthRange(client, now, 30);
  if (range.from === scheduledRange.from && range.to === scheduledRange.to) {
    const snapshot = await readScheduledBusinessHealthSnapshot(client, now);
    if (snapshot) {
      // The client's reporting day can roll over between scheduled runs. Keep the
      // actual snapshot range so the tab shows the same 30 days as the alerts.
      const health = snapshot.health;
      const { metaRoasAvailable } = health;
      const metaFailed = metaRoasAvailable && await prisma.businessHealthMetaSync.count({
        where: { succeeded: false, integration: { clientId: client.id, enabled: true } },
      }) > 0;
      return {
        ...health, metaRoasAvailable, computedAt: snapshot.computedAt.toISOString(),
        ...(metaFailed ? { metaRoasAvailable: false, comparisonAvailable: false, actualMetaRoas: null, belowBreakEven: false } : {}),
      };
    }
    const { breakEvenInputs: _, ...health } = await fetchClientBusinessHealth(client, range, now, { skipInventory: true });
    return { ...health, computedAt: null };
  }

  // The revision is part of the key, so an entry cached before a removal (by this or another process)
  // is never a hit after it.
  const key = JSON.stringify([client.id, revision, client.reportingTimezone, scheduledRange.to, range.from, range.to]);
  return serializeBusinessHealthRead(client.id, async () => {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.health;
    const startedGeneration = generation(client.id);
    const { breakEvenInputs: _, ...read } = await fetchClientBusinessHealth(client, range, now);
    const health = { ...read, computedAt: new Date().toISOString() };
    if (generation(client.id) !== startedGeneration) return health;
    cache.delete(key);
    cache.set(key, { clientId: client.id, health, expiresAt: Date.now() + CACHE_TTL_MS });
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    return health;
  });
}

export async function readBusinessHealthCac(
  client: HealthClient, health: HealthRead & { defaultCac?: CacRead }, paybackDays: number, now = new Date(),
): Promise<CacRead> {
  if (paybackDays === defaultPaybackDays && health.defaultCac !== undefined) return health.defaultCac;
  if (!health.hasShopify || health.marginStatus === 'MIXED_CURRENCY') return null;
  const stores = await businessHealthStores(client.id);
  if (!stores.length) return null;
  const fullOrderHistoryStored = health.marginStatus !== 'UNAVAILABLE' && stores.every(store => hasOrderBackfill(store)
    && (store.shopifyOrderSync!.historyComplete || store.shopifyOrderSync!.readAllOrdersGranted));
  const { reportingTimezone } = client;
  const today = storeDate(now.getTime(), reportingTimezone);
  const range = { from: health.from, to: health.to < today ? health.to : addDays(today, -1) };
  if (!fullOrderHistoryStored) {
    const { orders } = await storedBusinessHealthActivity(stores, [range], { from: today, to: range.to },
      reportingTimezone, { guestsOnly: true });
    return calculateCac({ orders, refunds: [], expenses: [] }, range, {
      fullOrderHistoryStored, oldestShopOrderDay: null, paybackDays, metaSpend: health.cacMetaSpend,
    });
  }

  const cohortStart = addDays(range.to, -paybackDays - 364);
  const from = range.from < cohortStart ? range.from : cohortStart;
  const activityRange = { from, to: range.to };
  const [firstOrders, activity, expenses, settings] = await Promise.all([
    prisma.shopifyOrder.groupBy({
      by: ['integrationId', 'customerId'],
      where: { ...eligibleShopifyOrders(stores), customerId: { not: null } },
      _min: { processedAt: true },
      having: { processedAt: { _min: { gte: new Date(localMidnightInstant(from, reportingTimezone)) } } },
    }),
    storedBusinessHealthActivity(stores, [activityRange], activityRange, reportingTimezone, { ordersFrom: from }),
    businessHealthExpenses(client.id, activityRange),
    prisma.productSetting.findMany({ where: { clientId: client.id } }),
  ]);
  const firstOrderDays = new Map(firstOrders.map(row => [
    customerKey(row.integrationId, row.customerId!), storeDate(row._min.processedAt!.getTime(), reportingTimezone),
  ]));
  const oldestShopOrderDay = stores.reduce<string | null>((oldest, store) => {
    const at = store.shopifyOrderSync?.oldestOrderAt;
    if (!at) return oldest;
    const day = storeDate(at.getTime(), reportingTimezone);
    return oldest === null || day < oldest ? day : oldest;
  }, null);
  return calculateCac({ ...activity, expenses, fallbackCosts: businessHealthFallbackCosts(settings) }, range, {
    fullOrderHistoryStored, oldestShopOrderDay, paybackDays, firstOrderDays,
    currency: health.currency, metaSpend: health.cacMetaSpend,
  });
}
