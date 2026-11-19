import { isAttributed, type MetricBatch, type MetricKey, type MetricObservation } from './metric-import.js';

// Daily Meta account values as decimal text, exactly as the Graph API returns them. Never
// round through Float. The caller supplies the account-day bounds, including DST.
export interface MetaDayValues {
  spend?: string;
  impressions?: string;
  clicks?: string;
  linkClicks?: string;
  reach?: string;
  landingPageViews?: string;
  contentViews?: string;
  addsToCart?: string;
  checkoutsInitiated?: string;
  conversions?: string;
  conversionValue?: string;
}
export interface MetaDailyInput extends MetaDayValues {
  date: string;
  periodStart: string;
  periodEnd: string;
}

// Purchases credited up to 7 days after a click or 1 day after a view (Sept 28 decision).
export const ATTRIBUTION_KEY = 'purchase:7d-click:1d-view:impression-time';

export const META_METRICS = [
  ['ad_spend', 'spend'], ['impressions', 'impressions'], ['clicks', 'clicks'],
  ['link_clicks', 'linkClicks'], ['reach', 'reach'], ['landing_page_views', 'landingPageViews'],
  ['content_views', 'contentViews'], ['adds_to_cart', 'addsToCart'],
  ['checkouts_initiated', 'checkoutsInitiated'], ['conversions', 'conversions'],
  ['conversion_value', 'conversionValue'],
] as const satisfies ReadonlyArray<readonly [MetricKey, keyof MetaDayValues]>;
const MONEY = new Set<MetricKey>(['ad_spend', 'conversion_value']);

/** One day-grain row per reported value. A value Meta did not report is left out, never stored as zero. */
export function metaDailyBatch(
  context: { integrationId: string; sourceAccountId: string; currency: string; attributionKey: string; isMock: boolean },
  days: MetaDailyInput[],
): MetricBatch {
  const observations: MetricObservation[] = days.flatMap(day => META_METRICS
    .filter(([, field]) => day[field] != null && day[field] !== '')
    .map(([metricKey, field]) => ({
      metricKey, value: day[field]!, granularity: 'day' as const, sourceKey: 'day:' + day.date,
      periodStart: day.periodStart, periodEnd: day.periodEnd,
      currency: MONEY.has(metricKey) ? context.currency : '',
      attributionKey: isAttributed(metricKey) ? context.attributionKey : 'none',
    })));
  return { integrationId: context.integrationId, sourceAccountId: context.sourceAccountId,
    platform: 'meta_ads', isMock: context.isMock, observations };
}
