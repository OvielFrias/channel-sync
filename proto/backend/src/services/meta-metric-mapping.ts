import type { MetricBatch, MetricObservation } from './metric-import.js';

// Example mapping contract for the Meta stub, without importing an unmerged PR.
// Real connectors must retain decimal text from the provider instead of rounding
// through Float. The caller supplies the source-day bounds, including DST.
export interface MetaDailyInput {
  date: string;
  periodStart: string;
  periodEnd: string;
  spend: string;
  impressions: string;
  clicks: string;
  conversions: string;
  conversionValue: string;
}

export function metaDailyBatch(
  context: { integrationId: string; sourceAccountId: string; currency: string; attributionKey: string; isMock: boolean },
  days: MetaDailyInput[],
): MetricBatch {
  const observations: MetricObservation[] = days.flatMap(day => {
    const values = [
      ['ad_spend', day.spend, true, false],
      ['impressions', day.impressions, false, false],
      ['clicks', day.clicks, false, false],
      ['conversions', day.conversions, false, true],
      ['conversion_value', day.conversionValue, true, true],
    ] as const;
    return values.map(([metricKey, value, money, attributed]) => ({
      metricKey, value, granularity: 'day' as const, sourceKey: 'day:' + day.date,
      periodStart: day.periodStart, periodEnd: day.periodEnd,
      currency: money ? context.currency : '',
      attributionKey: attributed ? context.attributionKey : 'none',
    }));
  });
  return { integrationId: context.integrationId, sourceAccountId: context.sourceAccountId,
    platform: 'meta_ads', isMock: context.isMock, observations };
}
