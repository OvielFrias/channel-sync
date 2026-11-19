import { Prisma } from '../../generated/client.js';
import { prisma } from '../prisma.js';
import { decimalText } from '../shopify-resolvers.js';
import { actualMetaRoas, breakEven, fixedExpenses, stockRunway, type MetaMoney } from './business-health.js';
import { addDays, localMidnightInstant, storeDate } from './shopify-daily.js';
import { fetchStoreInventory, type ShopifyInventoryItem, type StoreInventoryReads } from './shopify-inventory.js';
import { fetchBusinessOrders } from './shopify-business-orders.js';
import { ATTRIBUTION_KEY } from './meta-metric-mapping.js';

type HealthClient = { id: string; reportingTimezone: string };
type Range = { from: string; to: string };
type ReadOptions = { inventoryReads?: StoreInventoryReads; syncedMeta?: ReadonlySet<string>; skipShopify?: boolean };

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
    prisma.integration.findMany({
      where: { clientId, enabled: true, platform: 'shopify', shopifyCredential: { is: { encryptedAccessToken: { not: null } } } },
      select: { id: true, shopifyCredential: { select: { grantedScopes: true } } },
      orderBy: { id: 'asc' },
    }),
    prisma.productSetting.findMany({ where: { clientId } }),
    prisma.clientBusinessDefault.findUnique({ where: { clientId } }),
    prisma.clientExpense.findMany({
      where: { clientId, startDate: { lte: to }, OR: [{ endDate: null }, { endDate: { gte: from } }] },
    }),
    options.syncedMeta ? [] : prisma.metric.findMany({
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
  const historyAvailable = stores.every(store => from >= recentHistoryStart
    || store.shopifyCredential?.grantedScopes?.split(',').includes('read_all_orders'));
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
  let metaCovered = metaAccounts.length > 0 && from <= salesThrough;
  const metaCurrencies = new Set(metaAccounts.flatMap(account => account.currency ? [account.currency] : []));
  for (const account of metaAccounts) {
    const sync = account.businessHealthMetaSync;
    const freshDays = sync?.days as Record<string, MetaMoney> | undefined;
    if (!account.currency || salesThrough >= storeDate(now.getTime(), account.sourceTimezone)
      || (options.syncedMeta && (!options.syncedMeta.has(account.id) || !sync?.succeeded))) {
      metaCovered = false;
      continue;
    }
    for (let day = from; day <= salesThrough; day = addDays(day, 1)) {
      const values = options.syncedMeta || (sync && day >= sync.from && day <= sync.to)
        ? freshDays?.[day] : storedMeta.get(account.id + ':' + day);
      if (values?.spend == null || values.revenue == null) metaCovered = false;
      else meta.push({ spend: values.spend, revenue: values.revenue });
    }
  }
  const currencies = new Set<string>(defaults?.currency ? [defaults.currency.toUpperCase()] : []);

  const stockRunwayRows = [];
  const orders = [];
  let inventoryAvailable = hasShopify && !options.skipShopify;
  let ordersAvailable = inventoryAvailable;
  const read = async <T>(storeId: string, fetch: () => Promise<T>): Promise<PromiseSettledResult<T>> => {
    try {
      return { status: 'fulfilled', value: await fetch() };
    } catch (error) {
      console.error(`Business health read failed for integration ${storeId}:`, error instanceof Error ? error.message : error);
      return { status: 'rejected', reason: error };
    }
  };
  for (const store of options.skipShopify ? [] : stores) {
    const inventory: PromiseSettledResult<ShopifyInventoryItem[]> = options.inventoryReads
      ? options.inventoryReads.get(store.id) ?? { status: 'rejected', reason: 'No inventory from this stock check' }
      : await read(store.id, () => fetchStoreInventory(store.id, true));
    const sales = inventory.status === 'fulfilled'
      ? await read(store.id, () => fetchBusinessOrders(
        store.id,
        localMidnightInstant(historyAvailable && from < velocityStart ? from : velocityStart, reportingTimezone),
        localMidnightInstant(today, reportingTimezone),
      ))
      : { status: 'rejected' as const };
    if (inventory.status === 'rejected') inventoryAvailable = false;
    if (sales.status === 'rejected') ordersAvailable = false;

    const items = inventory.status === 'fulfilled' ? inventory.value : [];
    const itemByVariant = new Map(items.map(item => [item.variantId, item]));
    const sold = new Map<string, { units30: number; units7: number }>();
    if (sales.status === 'fulfilled') {
      for (const currency of sales.value.currencies) currencies.add(currency);
      for (const order of sales.value.orders) {
        const day = storeDate(Date.parse(order.createdAt), reportingTimezone);
        if (day >= velocityStart && day < today) {
          for (const line of order.lines) {
            if (!line.variant) continue;
            const units = sold.get(line.variant.id) ?? { units30: 0, units7: 0 };
            units.units30 += line.currentQuantity;
            if (day >= weekStart) units.units7 += line.currentQuantity;
            sold.set(line.variant.id, units);
          }
        }
        if (historyAvailable && day >= from && day <= salesThrough) {
          orders.push({ day, lines: order.lines.map(line => {
            const variantId = line.variant?.id ?? '';
            return {
              netSales: line.priceAfterAllDiscountsBeforeTaxesSet.shopMoney.amount,
              units: line.currentQuantity,
              unitCost: itemByVariant.get(variantId)?.unitCost ?? settingsByVariant.get(variantId)?.fallbackUnitCost ?? null,
            };
          }) });
        }
      }
    }
    for (const item of items) {
      const setting = settingsByVariant.get(item.variantId);
      const units = sold.get(item.variantId);
      const runway = stockRunway(today, item.quantity, units?.units30 ?? 0, units?.units7 ?? 0,
        setting?.leadTimeDays ?? null, defaults?.defaultLeadTimeDays ?? null);
      stockRunwayRows.push({
        ...item,
        units30: sales.status === 'fulfilled' ? units?.units30 ?? 0 : null,
        units7: sales.status === 'fulfilled' ? units?.units7 ?? 0 : null,
        velocity30: sales.status === 'fulfilled' ? runway.velocity30 : null,
        velocity7: sales.status === 'fulfilled' ? runway.velocity7 : null,
        daysLeft: runway.daysLeft,
        stockOutDate: runway.stockOutDate,
        belowLeadTime: runway.belowLeadTime,
        leadTimeDays: runway.leadTimeDays,
        fallbackUnitCost: setting?.fallbackUnitCost ?? null,
        variantLeadTimeDays: setting?.leadTimeDays ?? null,
      });
    }
  }

  const currency = currencies.size === 1 ? [...currencies][0] : null;
  const runwayAvailable = inventoryAvailable && ordersAvailable;
  const compatibleMeta = metaCurrencies.size <= 1 && (!currency || !metaCurrencies.size || metaCurrencies.has(currency));
  const marginStatus = !hasShopify ? 'NO_SHOPIFY'
    : !historyAvailable ? 'HISTORY_UNAVAILABLE'
    : !inventoryAvailable || !ordersAvailable ? 'UNAVAILABLE'
    : currencies.size > 1 ? 'MIXED_CURRENCY' : 'READY';
  if (!runwayAvailable) {
    for (const row of stockRunwayRows) {
      row.velocity30 = null;
      row.velocity7 = null;
      row.daysLeft = null;
      row.stockOutDate = null;
      row.belowLeadTime = false;
    }
  }
  const metaRoasAvailable = metaCovered && metaCurrencies.size === 1;
  const comparisonAvailable = marginStatus === 'READY' && metaRoasAvailable && compatibleMeta;
  const comparisonMeta = comparisonAvailable ? meta : [];
  const actual = actualMetaRoas(metaRoasAvailable ? meta : []);
  const margin = marginStatus === 'READY' ? breakEven(orders, expenses, comparisonMeta) : null;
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
    costCoverage: margin?.costCoverage ?? null,
    isEstimate: margin?.isEstimate ?? false,
    belowBreakEven: margin?.belowBreakEven ?? false,
    fixedExpenses: currencies.size <= 1 ? fixedExpenses(expenses, from, to) : null,
    breakEvenInputs: margin && {
      netSales: margin.netSales, contribution: margin.contribution,
      metaSpend: comparisonAvailable ? actual.spend.toFixed() : null,
      metaRevenue: comparisonAvailable ? actual.revenue.toFixed() : null,
    },
  };
}

type HealthRead = Omit<Awaited<ReturnType<typeof fetchClientBusinessHealth>>, 'breakEvenInputs'>;
type TabRead = HealthRead & { computedAt: string | null };
const cache = new Map<string, { clientId: string; expiresAt: number; health: TabRead }>();

export function invalidateBusinessHealthReads(clientId: string) {
  for (const [key, entry] of cache) {
    if (entry.clientId === clientId) cache.delete(key);
  }
}

export async function refreshBusinessHealthSnapshot(
  client: HealthClient, now: Date, options: ReadOptions, range = closedBusinessHealthRange(client, now, 30),
) {
  return serializeBusinessHealthRead(client.id, async () => {
    const { breakEvenInputs, ...health } = await fetchClientBusinessHealth(client, range, now, options);
    const data = {
      reportingTimezone: client.reportingTimezone, computedAt: new Date(), read: health,
      runwayAvailable: health.runwayAvailable, comparisonAvailable: health.comparisonAvailable,
      lowRunwayCount: health.stockRunway.filter(row => row.belowLeadTime).length,
      belowBreakEven: health.belowBreakEven, isEstimate: health.isEstimate,
      breakEvenInputs: breakEvenInputs ?? Prisma.DbNull,
    };
    await prisma.businessHealthSnapshot.upsert({
      where: { clientId: client.id },
      create: { clientId: client.id, ...data },
      update: data,
    });
    invalidateBusinessHealthReads(client.id);
    return health;
  });
}

export async function readClientBusinessHealth(client: HealthClient, range: Range, now = new Date()): Promise<TabRead> {
  const scheduledRange = closedBusinessHealthRange(client, now, 30);
  if (range.from === scheduledRange.from && range.to === scheduledRange.to) {
    const snapshot = await prisma.businessHealthSnapshot.findUnique({ where: { clientId: client.id } });
    if (snapshot && snapshot.reportingTimezone === client.reportingTimezone && !isBusinessHealthSnapshotStale(snapshot.computedAt, now)) {
      // The client's reporting day can roll over between scheduled runs. Keep the
      // actual snapshot range so the tab shows the same 30 days as the alerts.
      const health = snapshot.read as HealthRead;
      // Snapshots from before standalone Meta ROAS used comparison availability for both metrics.
      const metaRoasAvailable = health.metaRoasAvailable ?? health.comparisonAvailable;
      const metaFailed = metaRoasAvailable && await prisma.businessHealthMetaSync.count({
        where: { succeeded: false, integration: { clientId: client.id, enabled: true } },
      }) > 0;
      return {
        ...health, metaRoasAvailable, computedAt: snapshot.computedAt.toISOString(),
        ...(metaFailed ? { metaRoasAvailable: false, comparisonAvailable: false, actualMetaRoas: null, belowBreakEven: false } : {}),
      };
    }
    const { breakEvenInputs: _, ...health } = await fetchClientBusinessHealth(client, range, now, { skipShopify: true });
    return { ...health, computedAt: null };
  }

  const key = JSON.stringify([client.id, client.reportingTimezone, scheduledRange.to, range.from, range.to]);
  return serializeBusinessHealthRead(client.id, async () => {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.health;
    const { breakEvenInputs: _, ...read } = await fetchClientBusinessHealth(client, range, now);
    const health = { ...read, computedAt: new Date().toISOString() };
    cache.delete(key);
    cache.set(key, { clientId: client.id, health, expiresAt: Date.now() + CACHE_TTL_MS });
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    return health;
  });
}
