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
  const badMer = totals.spend > 0 && totals.mer != null && totals.mer < rules.merFloor;
  const badCpa = totals.blendedCpa != null && totals.blendedCpa > rules.cpaCeiling;

  if (badMer && totals.mer != null) {
    reasons.push(`MER ${totals.mer.toFixed(1)}x is below the ${rules.merFloor.toFixed(1)}x floor`);
  }
  if (badCpa && totals.blendedCpa != null) {
    reasons.push(
      `Blended CPA ${formatCurrency(totals.blendedCpa, 2)} is above your ${formatCurrency(rules.cpaCeiling)} ceiling`,
    );
  }

  let merChangePct: number | null = null;
  let merDropBreach = false;

  if (
    totals.mer != null &&
    previousTotals?.mer != null &&
    previousTotals.mer > 0
  ) {
    const prevMer = previousTotals.mer;
    const currMer = totals.mer;
    merChangePct = ((currMer - prevMer) / prevMer) * 100;
    const dropPct = ((prevMer - currMer) / prevMer) * 100;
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
