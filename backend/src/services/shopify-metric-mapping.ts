import type { MetricBatch, MetricObservation } from './metric-import.js';
import type { ShopifyOrder } from './shopify-orders.js';

// One event-grain row per order and metric, keyed by the numeric order ID so a
// re-sync updates the same rows. Revenue is Shopify's order total (including
// tax and shipping); refunds are separate `refund:<id>` events, not imported yet.
export function shopifyOrderBatch(
  context: { integrationId: string; sourceAccountId: string; isMock: boolean },
  orders: ShopifyOrder[],
): MetricBatch {
  const observations: MetricObservation[] = orders.flatMap(order => {
    const sourceKey = 'order:' + order.id.split('/').pop(); // gid://shopify/Order/123 -> order:123
    const values = [
      ['order_revenue', order.totalPrice, order.currency],
      ['order_count', '1', ''],
      ['discount_amount', order.totalDiscounts, order.currency],
    ] as const;
    return values.map(([metricKey, value, currency]) => ({
      metricKey, value, currency, sourceKey,
      granularity: 'event' as const, periodStart: order.createdAt, attributionKey: 'none',
    }));
  });
  return { integrationId: context.integrationId, sourceAccountId: context.sourceAccountId,
    platform: 'shopify', isMock: context.isMock, observations };
}
