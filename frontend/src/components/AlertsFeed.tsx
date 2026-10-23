import type { AlertItem, ThresholdRules } from '@/types';
import type { ClientHealthItem } from '@/lib/client-health';
import { formatCurrency } from '@/lib/utils';

const SEVERITY_ORDER: Record<AlertItem['severity'], number> = { bad: 0, warn: 1 };

/** One alert per breached rule per client, bad first, then warn; ties keep client-name order. */
export function buildAlerts(items: ClientHealthItem[], rules: ThresholdRules): AlertItem[] {
  const alerts: AlertItem[] = [];

  for (const { client, summary, health } of items) {
    // Clients without spend or revenue cannot breach a performance rule.
    if (health.noData) continue;

    const { mer, blendedCpa } = summary.totals;
    const lastDataAt = summary.lastDataAt;

    if (health.breaches.mer && mer != null) {
      alerts.push({
        id: `mer:${client.id}:${mer.toFixed(2)}:${rules.merFloor.toFixed(1)}`,
        clientId: client.id,
        clientName: client.name,
        title: 'MER below floor',
        message: `${mer.toFixed(2)}x vs ${rules.merFloor.toFixed(1)}x floor`,
        severity: 'bad',
        lastDataAt,
      });
    }

    if (health.breaches.cpa && blendedCpa != null) {
      alerts.push({
        id: `cpa:${client.id}:${blendedCpa.toFixed(2)}:${rules.cpaCeiling}`,
        clientId: client.id,
        clientName: client.name,
        title: 'CPA above ceiling',
        message: `${formatCurrency(blendedCpa, 2)} vs ${formatCurrency(rules.cpaCeiling)} ceiling`,
        severity: 'bad',
        lastDataAt,
      });
    }

    if (health.breaches.merDrop && health.merChangePct != null) {
      const dropPct = Math.round(Math.abs(health.merChangePct));
      alerts.push({
        id: `mer-drop:${client.id}:${dropPct}:${rules.roasDrop}`,
        clientId: client.id,
        clientName: client.name,
        title: 'MER dropped',
        message: `Down ${dropPct}% vs previous period`,
        severity: 'warn',
        lastDataAt,
      });
    }
  }

  return alerts.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.clientName.localeCompare(b.clientName),
  );
}
