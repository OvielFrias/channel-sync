import { badInput, actor, clientScope, forbidden } from './access.js';
import { decimalText } from './shopify-resolvers.js';
import { prisma } from './prisma.js';

export interface CFOEndpointResult {
  error?: string;
  detail?: string;
  clientId?: string;
  status?: string;
  [key: string]: unknown;
}

type CFOUser = Awaited<ReturnType<typeof actor>>;

function scaledToNumber(scaled: bigint, scale: number): number {
  return Number(decimalText(scaled, scale));
}

function cleanNum(n: number): number {
  return Math.round((n + Number.EPSILON) * 1e6) / 1e6;
}

async function getClient(user: CFOUser, clientId: string) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(user) }, select: { id: true } });
  if (!client) return { error: 'Forbidden', detail: 'Client not found or access denied', clientId, status: 'forbidden' } as const;
  return { client } as const;
}

function parseDateRange(from: string, to: string) {
  const fromDate = new Date(from + 'T00:00:00Z');
  const toDate = new Date(to + 'T00:00:00Z');
  if (!Number.isFinite(fromDate.getTime()) || !Number.isFinite(toDate.getTime()) || fromDate >= toDate) {
    return badInput('from must precede to');
  }
  return { fromDate, toDate };
}

async function getMetaIntegrationIds(clientId: string) {
  const integrations = await prisma.integration.findMany({
    where: { clientId, platform: 'meta_ads', enabled: true },
    select: { id: true },
  });
  return integrations.map(i => i.id);
}

async function getShopifyIntegrationIds(clientId: string) {
  const integrations = await prisma.integration.findMany({
    where: { clientId, platform: 'shopify', enabled: true },
    select: { id: true },
  });
  return integrations.map(i => i.id);
}

async function sumMetricByKey(clientId: string, platform: string, metricKey: string, granularity: string, fromDate: Date, toDate: Date): Promise<{ sum: number; count: number }> {
  const integrationIds = platform === 'meta_ads' ? await getMetaIntegrationIds(clientId) : await getShopifyIntegrationIds(clientId);
  if (integrationIds.length === 0) return { sum: 0, count: 0 };
  const rows = await prisma.metric.findMany({
    where: {
      integrationId: { in: integrationIds },
      metricKey,
      granularity,
      periodStart: { gte: fromDate, lt: toDate },
    },
    select: { valueScaled: true, scale: true },
  });
  let sum = 0;
  for (const row of rows) sum += scaledToNumber(row.valueScaled, row.scale);
  return { sum, count: rows.length };
}

export async function computeStockRunway(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const { sum: unitsSold, count: orderDays } = await sumMetricByKey(clientId, 'shopify', 'orders', 'day', fromDate, toDate);
  const { sum: inventoryOnHand } = await sumMetricByKey(clientId, 'shopify', 'quantity', 'event', fromDate, toDate);

  const days = Math.max(1, Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000));
  const dailyVelocity = orderDays > 0 ? unitsSold / orderDays : 0;
  const daysOfStock = dailyVelocity > 0 ? inventoryOnHand / dailyVelocity : null;
  const reorderLeadDays = 14;
  const reorderDate = daysOfStock != null && daysOfStock <= reorderLeadDays
    ? new Date(Date.now() + reorderLeadDays * 86_400_000).toISOString().slice(0, 10)
    : null;

  return {
    clientId,
    daysOfStock: daysOfStock != null ? cleanNum(daysOfStock) : null,
    dailyVelocity: cleanNum(dailyVelocity),
    reorderLeadDays,
    reorderDate,
    status: daysOfStock != null && daysOfStock <= reorderLeadDays ? 'at-risk' : 'ok',
    detail: `Trailing ${days}-day velocity: ${cleanNum(dailyVelocity)} units/day; ${inventoryOnHand} units on hand; ${daysOfStock != null ? cleanNum(daysOfStock) + ' days of stock' : 'no stock data'}`,
  };
}

export async function computeProfitPerOrder(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const { sum: grossRevenue, count: orderCount } = await sumMetricByKey(clientId, 'shopify', 'net_sales', 'day', fromDate, toDate);
  const { sum: refunds } = await sumMetricByKey(clientId, 'shopify', 'refund_amount', 'day', fromDate, toDate);
  const { sum: cogs } = await sumMetricByKey(clientId, 'shopify', 'cogs', 'day', fromDate, toDate);

  const netRevenue = grossRevenue - refunds;
  const profit = netRevenue - cogs;
  const profitPerOrder = orderCount > 0 ? profit / orderCount : 0;
  const margin = netRevenue > 0 ? profit / netRevenue : 0;

  return {
    clientId,
    grossRevenue: cleanNum(grossRevenue),
    refunds: cleanNum(refunds),
    netRevenue: cleanNum(netRevenue),
    cogs: cleanNum(cogs),
    profit: cleanNum(profit),
    orderCount,
    profitPerOrder: cleanNum(profitPerOrder),
    contributionMargin: cleanNum(margin),
    status: 'ok',
    detail: `Net revenue $${cleanNum(netRevenue)} minus COGS $${cleanNum(cogs)} = $${cleanNum(profit)} profit across ${orderCount} orders`,
  };
}

export async function computeFixedCosts(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const { sum: fixedCosts } = await sumMetricByKey(clientId, 'shopify', 'fixed_costs', 'day', fromDate, toDate);

  const days = Math.max(1, Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000));
  const monthlyFixed = fixedCosts * (30 / days);

  return {
    clientId,
    fixedCosts: cleanNum(fixedCosts),
    days,
    monthlyFixedCosts: cleanNum(monthlyFixed),
    prorated: cleanNum(fixedCosts),
    status: 'ok',
    detail: `Fixed costs for ${days} day(s): $${cleanNum(fixedCosts)} (prorated monthly: $${cleanNum(monthlyFixed)})`,
  };
}

export async function computeAdSpend(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const integrationIds = await getMetaIntegrationIds(clientId);
  if (integrationIds.length === 0) {
    return { clientId, totalAdSpend: 0, status: 'ok', detail: 'No Meta Ads integrations enabled for this client' };
  }

  const rows = await prisma.metric.findMany({
    where: {
      integrationId: { in: integrationIds },
      metricKey: 'ad_spend',
      granularity: 'day',
      periodStart: { gte: fromDate, lt: toDate },
    },
    select: { valueScaled: true, scale: true },
  });

  let totalAdSpend = 0;
  for (const row of rows) totalAdSpend += scaledToNumber(row.valueScaled, row.scale);

  return {
    clientId,
    totalAdSpend: cleanNum(totalAdSpend),
    status: 'ok',
    detail: `Summed ${rows.length} ad_spend rows across ${integrationIds.length} Meta integration(s)`,
  };
}

export async function computeBreakEvenRoAS(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const { sum: grossRevenue, count: orderCount } = await sumMetricByKey(clientId, 'shopify', 'net_sales', 'day', fromDate, toDate);
  const { sum: cogs } = await sumMetricByKey(clientId, 'shopify', 'cogs', 'day', fromDate, toDate);
  const { sum: adSpend } = await sumMetricByKey(clientId, 'meta_ads', 'ad_spend', 'day', fromDate, toDate);

  const netRevenue = grossRevenue;
  const totalCosts = cogs + adSpend;
  const contributionMargin = netRevenue > 0 ? (netRevenue - totalCosts) / netRevenue : 0;
  const breakEvenRoAS = contributionMargin > 0 ? 1 / contributionMargin : null;

  return {
    clientId,
    grossRevenue: cleanNum(grossRevenue),
    cogs: cleanNum(cogs),
    adSpend: cleanNum(adSpend),
    contributionMargin: cleanNum(contributionMargin),
    breakEvenRoAS: breakEvenRoAS != null ? cleanNum(breakEvenRoAS) : null,
    orderCount,
    status: contributionMargin > 0 ? 'ok' : 'at-risk',
    detail: contributionMargin > 0
      ? `Break-even ROAS: ${cleanNum(breakEvenRoAS!)} (contribution margin ${cleanNum(contributionMargin * 100)}%)`
      : 'Contribution margin is zero or negative — break-even ROAS undefined',
  };
}

export async function computeMaxAffordableCAC(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const { sum: grossRevenue, count: orderCount } = await sumMetricByKey(clientId, 'shopify', 'net_sales', 'day', fromDate, toDate);
  const { sum: cogs } = await sumMetricByKey(clientId, 'shopify', 'cogs', 'day', fromDate, toDate);
  const { sum: adSpend } = await sumMetricByKey(clientId, 'meta_ads', 'ad_spend', 'day', fromDate, toDate);
  const { count: newCustomerCount } = await sumMetricByKey(clientId, 'shopify', 'order_count', 'day', fromDate, toDate);

  const netRevenue = grossRevenue;
  const grossProfit = netRevenue - cogs - adSpend;
  const contributionMargin = netRevenue > 0 ? grossProfit / netRevenue : 0;
  const paybackDays = 90;
  const minCohortSize = 20;

  const maxCAC = contributionMargin > 0 && orderCount >= minCohortSize
    ? (grossProfit / orderCount) * (paybackDays / Math.max(1, Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000)))
    : 0;

  return {
    clientId,
    grossProfit: cleanNum(grossProfit),
    contributionMargin: cleanNum(contributionMargin),
    orderCount,
    newCustomerCount: cleanNum(newCustomerCount),
    paybackDays,
    minCohortSize,
    maxAffordableCAC: cleanNum(maxCAC),
    status: orderCount >= minCohortSize ? 'ok' : 'at-risk',
    detail: orderCount >= minCohortSize
      ? `Max affordable CAC: $${cleanNum(maxCAC)} (${orderCount} orders, ${paybackDays}-day payback)`
      : `Insufficient cohort size: ${orderCount} orders (minimum ${minCohortSize})`,
  };
}

export async function computeCostCoverage(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const { sum: netSales, count: salesDays } = await sumMetricByKey(clientId, 'shopify', 'net_sales', 'day', fromDate, toDate);
  const { sum: cogsWithCost } = await sumMetricByKey(clientId, 'shopify', 'cogs', 'day', fromDate, toDate);

  const coverage = netSales > 0 ? cogsWithCost / netSales : 0;
  const isEstimate = coverage < 0.60;

  return {
    clientId,
    netSales: cleanNum(netSales),
    cogsWithKnownCost: cleanNum(cogsWithCost),
    coveragePercentage: cleanNum(coverage * 100),
    isEstimate,
    salesDays,
    status: isEstimate ? 'at-risk' : 'ok',
    detail: `Cost coverage: ${cleanNum(coverage * 100)}% of net sales have known unit cost${isEstimate ? ' — estimate (below 60% threshold)' : ''}`,
  };
}

export async function computePaymentFees(user: CFOUser, clientId: string, from: string, to: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;
  const { fromDate, toDate } = parseDateRange(from, to);

  const { sum: grossRevenue, count: orderCount } = await sumMetricByKey(clientId, 'shopify', 'net_sales', 'day', fromDate, toDate);

  const rate = 0.029;
  const perOrder = 0.30;
  const totalFees = grossRevenue * rate + orderCount * perOrder;

  return {
    clientId,
    grossRevenue: cleanNum(grossRevenue),
    orderCount,
    feeRate: rate,
    perOrderFee: perOrder,
    totalFees: cleanNum(totalFees),
    status: 'ok',
    detail: `Payment fees: 2.9% + $0.30/order on $${cleanNum(grossRevenue)} across ${orderCount} orders = $${cleanNum(totalFees)}`,
  };
}

export async function getClientCurrency(user: CFOUser, clientId: string): Promise<CFOEndpointResult> {
  const check = await getClient(user, clientId);
  if ('error' in check) return check;

  const integrations = await prisma.integration.findMany({
    where: { clientId, enabled: true },
    select: { currency: true, platform: true },
  });

  const currencies = [...new Set(integrations.map(i => i.currency).filter(Boolean))];
  const currency = currencies.length > 0 ? currencies[0]! : null;

  return {
    clientId,
    currency,
    status: currency ? 'ok' : 'no_data',
    detail: currency
      ? `Client currency: ${currency} (${integrations.length} integration(s))`
      : 'No currency found for this client',
  };
}
