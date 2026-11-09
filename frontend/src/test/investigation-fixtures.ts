import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewSummary, ThresholdRules } from '@/types';

export const investigationRules: ThresholdRules = { merFloor: 2, cpaCeiling: 35, roasDrop: 20, stockDays: 14 };

export function investigationItem(id: string, overrides: Partial<ClientOverviewSummary> = {}): ClientHealthItem {
  const totals = {
    spend: 1000, revenue: 3000, orders: 50, metaRevenue: 2000, metaConversions: 40,
    impressions: 10000, clicks: 500, sessions: 600, mer: 3, blendedCpa: 20, aov: 60,
    metaRoas: 2, ctr: 5, cpm: 100, conversionRate: 0.08,
  };
  const summary: ClientOverviewSummary = {
    clientId: id, currency: 'USD', mixedCurrency: false, isMock: false,
    hasShopify: true, hasMeta: true, lastDataAt: new Date().toISOString(),
    totals, previousTotals: { ...totals }, ...overrides,
  };
  return { client: { id, name: id, reportingTimezone: 'UTC' }, summary, health: evaluateHealth(summary, investigationRules) };
}
