import { prisma } from '../prisma.js';
import { decimalText } from '../shopify-resolvers.js';
import { actualMetaRoas, breakEven, fixedExpenses, stockRunway, type MetaMoney } from './business-health.js';
import { addDays, localMidnightInstant, storeDate } from './shopify-daily.js';
import { fetchStoreInventory } from './shopify-inventory.js';
import { fetchBusinessOrders } from './shopify-business-orders.js';
import { ATTRIBUTION_KEY } from './meta-metric-mapping.js';

type HealthClient = { id: string; reportingTimezone: string };
type Range = { from: string; to: string };

export function closedBusinessHealthRange(client: HealthClient, now: Date, days: number): Range {
  const today = storeDate(now.getTime(), client.reportingTimezone);
  return { from: addDays(today, -days), to: addDays(today, -1) };
}

export async function fetchClientBusinessHealth(client: HealthClient, { from, to }: Range, now = new Date()) {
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
      select: { metricKey: true, valueScaled: true, scale: true, currency: true },
    }),
    prisma.integration.count({ where: { clientId, enabled: true, platform: 'meta_ads' } }),
  ]);
  const hasShopify = stores.length > 0;
  const historyAvailable = stores.every(store => from >= recentHistoryStart
    || store.shopifyCredential?.grantedScopes?.split(',').includes('read_all_orders'));
  const settingsByVariant = new Map(settings.map(setting => [setting.productKey, setting]));
  const meta: MetaMoney[] = metaRows.map(row => {
    const amount = decimalText(row.valueScaled, row.scale);
    return row.metricKey === 'ad_spend' ? { spend: amount, revenue: '0' } : { spend: '0', revenue: amount };
  });
  const metaCurrencies = new Set(metaRows.map(row => row.currency).filter(Boolean));
  const currencies = new Set<string>(defaults?.currency ? [defaults.currency.toUpperCase()] : []);

  const stockRunwayRows = [];
  const orders = [];
  let inventoryAvailable = hasShopify;
  let runwayAvailable = hasShopify;
  let ordersAvailable = hasShopify;
  for (const store of stores) {
    const completed = await Promise.allSettled([
      fetchStoreInventory(store.id, true),
      fetchBusinessOrders(
        store.id,
        localMidnightInstant(historyAvailable && from < velocityStart ? from : velocityStart, reportingTimezone),
        localMidnightInstant(today, reportingTimezone),
      ),
    ]);
    const [inventory, sales] = completed;
    for (const source of completed) {
      if (source.status === 'rejected') {
        console.error(`Business health read failed for integration ${store.id}:`,
          source.reason instanceof Error ? source.reason.message : source.reason);
      }
    }
    if (inventory.status === 'rejected') inventoryAvailable = false;
    if (sales.status === 'rejected') ordersAvailable = false;
    if (inventory.status === 'rejected' || sales.status === 'rejected') runwayAvailable = false;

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
  const margin = marginStatus === 'READY' ? breakEven(orders, expenses, compatibleMeta ? meta : []) : null;
  return {
    clientId, from, to, currency, hasShopify, hasMeta: metaAccounts > 0, inventoryAvailable, runwayAvailable,
    marginStatus,
    stockRunway: inventoryAvailable ? stockRunwayRows.sort((a, b) => Number(b.belowLeadTime) - Number(a.belowLeadTime)
      || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity)
      || a.productTitle.localeCompare(b.productTitle) || a.variantTitle.localeCompare(b.variantTitle)) : [],
    breakEvenRoas: margin?.breakEvenRoas ?? null,
    actualMetaRoas: metaCurrencies.size <= 1 ? actualMetaRoas(meta).ratio : null,
    metaCurrencyMismatch: !compatibleMeta,
    notReachable: margin?.notReachable ?? false,
    costCoverage: margin?.costCoverage ?? null,
    isEstimate: margin?.isEstimate ?? false,
    belowBreakEven: margin?.belowBreakEven ?? false,
    fixedExpenses: currencies.size <= 1 ? fixedExpenses(expenses, from, to) : null,
  };
}
