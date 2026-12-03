import type {
  Client,
  ClientOverviewSummary,
  ClientOverviewTotals,
  HealthStatus,
  ThresholdRules,
} from '@/types';
import { formatCurrency } from '@/lib/utils';

export interface HealthBreaches {
  mer: boolean;
  cpa: boolean;
  merDrop: boolean;
}

export interface ClientHealthEvaluation {
  status: HealthStatus;
  reasons: string[];
  breaches: HealthBreaches;
  merChangePct: number | null;
  noData: boolean;
}

/** Backward compatibility alias for the health evaluation result */
export type ClientHealth = ClientHealthEvaluation;

export interface HealthSummaryInput {
  totals: ClientOverviewTotals;
  previousTotals?: ClientOverviewTotals | null;
}

export interface ClientHealthItem {
  client: Client;
  summary: ClientOverviewSummary;
  health: ClientHealthEvaluation;
}

export function evaluateHealth(
  summary: HealthSummaryInput,
  rules: ThresholdRules,
): ClientHealthEvaluation {
  const totals = summary.totals;
  const previousTotals = summary.previousTotals;

  // A missing or non-numeric ratio (a report built from a NaN total, say) is no evidence of a
  // breach: comparisons against NaN are always false, so such a value would silently pass anyway.
  const ratio = (value: number | null | undefined): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const mer = ratio(totals.mer);
  const blendedCpa = ratio(totals.blendedCpa);
  const previousMer = ratio(previousTotals?.mer);

  const isNoData = (totals.spend ?? 0) === 0 && (totals.revenue ?? 0) === 0;
  if (isNoData) {
    return {
      status: 'stable',
      reasons: ['No channel data in this range'],
      breaches: { mer: false, cpa: false, merDrop: false },
      merChangePct: null,
      noData: true,
    };
  }

  const reasons: string[] = [];
  const badMer = totals.spend > 0 && mer != null && mer < rules.merFloor;
  const badCpa = blendedCpa != null && blendedCpa > rules.cpaCeiling;

  if (badMer && mer != null) {
    reasons.push(`MER ${mer.toFixed(1)}x is below the ${rules.merFloor.toFixed(1)}x floor`);
  }
  if (badCpa && blendedCpa != null) {
    reasons.push(
      `Blended CPA ${formatCurrency(blendedCpa, 2)} is above your ${formatCurrency(rules.cpaCeiling)} ceiling`,
    );
  }

  let merChangePct: number | null = null;
  let merDropBreach = false;

  if (mer != null && previousMer != null && previousMer > 0) {
    merChangePct = ((mer - previousMer) / previousMer) * 100;
    const dropPct = ((previousMer - mer) / previousMer) * 100;
    if (dropPct >= rules.roasDrop) {
      merDropBreach = true;
      reasons.push(`MER down ${Math.round(dropPct)}% vs previous period`);
    }
  }

  const breaches: HealthBreaches = {
    mer: badMer,
    cpa: badCpa,
    merDrop: merDropBreach,
  };

  const status: HealthStatus = badMer || badCpa ? 'bad' : merDropBreach ? 'warn' : 'stable';

  return {
    status,
    reasons,
    breaches,
    merChangePct,
    noData: false,
  };
}

/** User-facing status name; "No data" wins over the underlying status. */
export function healthLabel(health: Pick<ClientHealthEvaluation, 'status' | 'noData'>): string {
  if (health.noData) return 'No data';
  return health.status === 'bad' ? 'Needs attention' : health.status === 'warn' ? 'Warning' : 'On track';
}
