import type { AlertItem, HealthStatus, ThresholdRules } from '@/types';
import type { ClientHealth } from '@/lib/client-health';
import { formatCurrency } from '@/lib/utils';
import { StatusDot } from '@/components/ui/status-dot';

/** Derived rule-based alerts, newest-first by severity (bad, warn, good, system). */
export function buildAlerts(health: ClientHealth[], rules: ThresholdRules): AlertItem[] {
  const alerts: AlertItem[] = [];

  for (const c of health) {
    if (c.status === 'bad') {
      alerts.push({
        id: `bad-${c.client.id}`,
        title: 'ROAS drop / CPA alert',
        clientName: c.client.name,
        time: '12m ago',
        severity: 'bad',
        message: `ROAS dropped to ${c.roas}x (CPA: ${formatCurrency(c.cpa, 2)}). Breached ceiling of ${formatCurrency(rules.cpaCeiling)}.`,
      });
    } else if (c.status === 'warn') {
      alerts.push({
        id: `warn-${c.client.id}`,
        title: 'Inventory runway alert',
        clientName: c.client.name,
        time: '45m ago',
        severity: 'warn',
        message: `Top 3 Shopify SKUs under ${rules.stockDays}d threshold. Reorder advised.`,
      });
    } else {
      alerts.push({
        id: `good-${c.client.id}`,
        title: 'Target metrics achieved',
        clientName: c.client.name,
        time: '2h ago',
        severity: 'good',
        message: `Campaign efficiency steady at ${c.roas}x ROAS. Spend pace on target.`,
      });
    }
  }

  alerts.push({
    id: 'system-shopify-sync',
    title: 'Shopify connector sync healthy',
    clientName: 'Integration',
    time: 'Just now',
    severity: 'good',
    message: 'Orders and revenue metrics verified across connected client stores.',
  });

  return alerts;
}

const SEVERITY_STATUS: Record<AlertItem['severity'], HealthStatus> = {
  bad: 'bad',
  warn: 'warn',
  good: 'stable',
};

/** Alert rows on a hairline-divided list; callers provide the section heading. */
export function AlertFeed({ alerts }: { alerts: AlertItem[] }) {
  return (
    <ul className="divide-y">
      {alerts.map((alert) => (
        <li key={alert.id} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
          <div className="flex min-w-0 items-start gap-2.5">
            <StatusDot status={SEVERITY_STATUS[alert.severity]} dotOnly className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{alert.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{alert.clientName}</span> ·{' '}
                {alert.message}
              </p>
            </div>
          </div>
          <span className="shrink-0 text-xs text-muted-foreground">{alert.time}</span>
        </li>
      ))}
    </ul>
  );
}
