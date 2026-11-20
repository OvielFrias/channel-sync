// The metric keys the Metrics explorer offers, with the granularity, currency and attribution each is stored under.

export interface MetricOption {
  key: string;
  platform: 'shopify' | 'meta_ads';
  label: string;
  granularity: string;
  currency: string;
  attributionKey: string;
}

/** Every metric key the pipeline writes, grouped by the platform that produces it. */
export const METRIC_OPTIONS: MetricOption[] = [
  { key: 'ad_spend', platform: 'meta_ads', label: 'ad_spend (Meta - Money)', granularity: 'day', currency: 'USD', attributionKey: 'none' },
  { key: 'conversion_value', platform: 'meta_ads', label: 'conversion_value (Meta - Money)', granularity: 'day', currency: 'USD', attributionKey: 'purchase:7d-click:1d-view:impression-time' },
  { key: 'conversions', platform: 'meta_ads', label: 'conversions (Meta - Decimal count)', granularity: 'day', currency: 'USD', attributionKey: 'purchase:7d-click:1d-view:impression-time' },
  { key: 'impressions', platform: 'meta_ads', label: 'impressions (Meta - Integer count)', granularity: 'day', currency: '', attributionKey: 'none' },
  { key: 'clicks', platform: 'meta_ads', label: 'clicks (Meta - Integer count)', granularity: 'day', currency: '', attributionKey: 'none' },
  { key: 'order_revenue', platform: 'shopify', label: 'order_revenue (Shopify - Money)', granularity: 'event', currency: 'USD', attributionKey: 'none' },
  { key: 'order_count', platform: 'shopify', label: 'order_count (Shopify - Integer count)', granularity: 'event', currency: '', attributionKey: 'none' },
  { key: 'discount_amount', platform: 'shopify', label: 'discount_amount (Shopify - Money)', granularity: 'event', currency: 'USD', attributionKey: 'none' },
  { key: 'refund_amount', platform: 'shopify', label: 'refund_amount (Shopify - Money)', granularity: 'event', currency: 'USD', attributionKey: 'none' },
];
