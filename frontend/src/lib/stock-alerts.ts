import type { AlertItem, Notification, NotificationSeverity } from '@/types';

// Persisted low-stock alerts are opened by the backend check (never by the browser), so the
// dashboard only presents them. Inventory itself is read live and is never stored.

/** The metricType every stock alert is persisted with. */
export const STOCK_ALERT_METRIC_TYPE = 'inventory';

/** A persisted notification is a stock alert when the backend stamped it as one. */
export function isStockAlert(notification: Pick<Notification, 'metricType'>): boolean {
  return notification.metricType === STOCK_ALERT_METRIC_TYPE;
}

/** How a persisted severity shows in the alert feed. */
export function alertSeverity(severity: NotificationSeverity): AlertItem['severity'] {
  return severity === 'CRITICAL' ? 'bad' : 'warn';
}

/** Open stock alerts grouped by client, keeping the order the query returned. */
export function stockAlertsByClient(alerts: Notification[] | undefined): Map<string, Notification[]> {
  const grouped = new Map<string, Notification[]>();
  for (const alert of alerts ?? []) {
    if (alert.resolvedAt != null || !isStockAlert(alert)) continue;
    const list = grouped.get(alert.clientId);
    if (list) list.push(alert);
    else grouped.set(alert.clientId, [alert]);
  }
  return grouped;
}

/** The one-line stock warning on a dashboard card, or null when nothing is low. */
export function stockWarning(alerts: Notification[] | undefined): string | null {
  const open = (alerts ?? []).filter((alert) => alert.resolvedAt == null && isStockAlert(alert));
  if (open.length === 0) return null;
  if (open.length === 1) return open[0]!.title;
  return `${open.length} products below their stock thresholds`;
}

/**
 * Open stock alerts as feed items, so the bell and the Alerts page render them next to the rule
 * breaches instead of keeping a second parallel concept.
 */
export function stockAlertItems(alerts: Notification[] | undefined): AlertItem[] {  return (alerts ?? [])
    .filter((alert) => alert.resolvedAt == null && isStockAlert(alert))
    .map((alert) => ({
      // The persisted id is the identity: one alert per crossing, never a fresh id per render.
      id: `stock:${alert.id}`,
      clientId: alert.clientId,
      clientName: alert.clientName,
      title: alert.title,
      message: alert.message,
      severity: alertSeverity(alert.severity),
      lastDataAt: alert.sourceAt,
    }));
}

const SEVERITY_ORDER: Record<AlertItem['severity'], number> = { bad: 0, warn: 1 };

/**
 * Merges rule breaches with persisted stock alerts, bad before warn and client name within a
 * severity, so the ordering is identical everywhere an alert list is shown.
 */
export function mergeAlerts(ruleAlerts: AlertItem[], stockAlerts: Notification[] | undefined): AlertItem[] {
  return [...ruleAlerts, ...stockAlertItems(stockAlerts)].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.clientName.localeCompare(b.clientName),
  );
}

/** A stored key is a Shopify id; an empty key is the client-wide default every variant falls back to. */
export function stockKeyLabel(productKey: string): string {
  if (productKey === '') return 'All products (default)';
  return productKey.replace(/^gid:\/\/shopify\//, '').replace('/', ' ');
}

/** Why a typed threshold is not usable, or null when it is. */
export function thresholdProblem(value: string): string | null {
  // Plain decimal digits only: Number() would also accept "1e6" and "0x10", which is not a number
  // of units anyone types into this field, and the stored value has to match what was typed.
  if (!/^\d+$/.test(value.trim())) return 'Use a whole number of units from 0 to 1,000,000.';
  const units = Number(value);
  if (!Number.isInteger(units) || units < 0 || units > 1_000_000) {
    return 'Use a whole number of units from 0 to 1,000,000.';
  }
  return null;
}

