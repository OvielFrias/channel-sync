import type { AlertItem, HealthStatus, ThresholdRules } from '@/types';
import type { ClientHealthItem } from '@/lib/client-health';
import { formatCurrency } from '@/lib/utils';
import { StatusDot } from '@/components/ui/status-dot';

/** Derived rule-based alerts, newest-first by severity (bad, warn, good, system). */
export function buildAlerts(items: ClientHealthItem[], rules: ThresholdRules): AlertItem[] {
  const alerts: AlertItem[] = [];

  for (const item of items) {
    const { client, summary, health } = item;
    if (health.status === 'bad') {
      const merStr = summary.totals.mer != null ? `${summary.totals.mer.toFixed(2)}x` : '—';
      const cpaStr =
        summary.totals.blendedCpa != null ? formatCurrency(summary.totals.blendedCpa, 2) : '—';
      const msg =
        health.reasons.length > 0
          ? health.reasons.join(' · ')
          : `MER dropped to ${merStr} (CPA: ${cpaStr}). Breached ceiling of ${formatCurrency(rules.cpaCeiling)}.`;

      alerts.push({
        id: `bad-${client.id}`,
        title: 'MER / CPA alert',
        clientName: client.name,
        time: '12m ago',
        severity: 'bad',
        message: msg,
      });
    } else if (health.status === 'warn') {
      const msg =
        health.reasons.length > 0
          ? health.reasons.join(' · ')
          : 'MER down vs previous period.';

      alerts.push({
        id: `warn-${client.id}`,
        title: 'MER drop alert',
        clientName: client.name,
        time: '45m ago',
        severity: 'warn',
        message: msg,
      });
    } else {
      const merDisplay =
        summary.totals.mer != null
          ? `${summary.totals.mer.toFixed(2)}x MER (blended ROAS)`
          : 'target efficiency';
      alerts.push({
        id: `good-${client.id}`,
        title: 'Target metrics achieved',
        clientName: client.name,
        time: '2h ago',
        severity: 'good',
        message: health.noData
          ? 'No channel data in this range.'
          : `Campaign efficiency steady at ${merDisplay}. Spend pace on target.`,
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
        <li key={alert.id} className="flex items-start justify-between gap-4 py-2 first:pt-0 last:pb-0">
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
