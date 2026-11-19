import type { ClientHealthItem, HealthBreaches } from '@/lib/client-health';
import type { BusinessHealthSignal } from '@/lib/business-health';
import type { DateRangePreset } from '@/lib/date-range';
import { formatAgo, isStale } from '@/lib/relative-time';
import { ROUTES } from '@/lib/routes';
import type { Notification, ThresholdRules } from '@/types';

export type InvestigationFocus = keyof HealthBreaches | 'data';
type PerformanceEvidence = { focus: InvestigationFocus; text: string };

export function parseInvestigationFocus(value: string | null): InvestigationFocus | null {
  return value === 'mer' || value === 'cpa' || value === 'merDrop' || value === 'data' ? value : null;
}

export interface Investigation {
  item: ClientHealthItem;
  focus: InvestigationFocus | 'business-health';
  evidence: (PerformanceEvidence | { focus: 'break-even' | 'runway'; text: string })[];
  cautions: string[];
  nextStep: string;
  /** Open low-stock alerts for the client; these come from the backend, not from the rules. */
  stock: Notification[];
  /** Only low stock put the client in the queue; there is no rule breach or data issue to investigate. */
  stockOnly: boolean;
}

export const INVESTIGATION_STEPS: Record<InvestigationFocus, string> = {
  mer: 'Compare spend and store revenue over the same days; check recent client notes for context.',
  cpa: 'Compare spend and orders over the same days; check whether spend rose or order volume fell.',
  merDrop: 'Compare spend and revenue with the previous period; check the daily trend and recent client notes.',
  data: 'Check channel connections and their latest data before interpreting performance.',
};

export const STOCK_STEP = 'Review the low-stock alerts and confirm inventory before spending more on the affected products.';

export function investigationMoney(value: number, currency: string | null): string {
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} (currency unknown)`;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code', maximumFractionDigits: 2 }).format(value);
}

export function buildInvestigation(item: ClientHealthItem, rules: ThresholdRules): Investigation | null {
  const { summary, health } = item;
  const { totals, previousTotals } = summary;
  const cautions: string[] = [];
  if (health.noData) cautions.push('No spend or revenue in this period.');
  if (!summary.hasShopify) cautions.push('Shopify data missing; revenue and order-based metrics may be incomplete.');
  if (!summary.hasMeta) cautions.push('Meta data missing; spend-based metrics may be incomplete.');
  if (!formatAgo(summary.lastDataAt)) cautions.push('Latest data time unavailable.');
  else if (isStale(summary.lastDataAt)) cautions.push('Latest data is over 48 hours old; verify channel updates.');
  if (summary.mixedCurrency) cautions.push('Mixed currencies without conversion; monetary totals and ratios need review.');
  else if (!summary.currency) cautions.push('Currency unavailable; spend cannot be compared reliably.');

  const evidence: PerformanceEvidence[] = [];
  if (health.breaches.mer && totals.mer != null) {
    evidence.push({ focus: 'mer', text: `MER ${totals.mer.toFixed(2)}x vs ${rules.merFloor.toFixed(2)}x floor` });
  }
  if (health.breaches.cpa && totals.blendedCpa != null) {
    evidence.push({ focus: 'cpa', text: `Blended CPA ${investigationMoney(totals.blendedCpa, summary.currency)} vs ${rules.cpaCeiling.toFixed(2)} ceiling (your rule)` });
  }
  if (health.breaches.merDrop && health.merChangePct != null && totals.mer != null && previousTotals.mer != null) {
    evidence.push({ focus: 'merDrop', text: `MER down ${Math.abs(health.merChangePct).toFixed(1)}% vs ${rules.roasDrop}% drop threshold: ${previousTotals.mer.toFixed(2)}x → ${totals.mer.toFixed(2)}x vs previous period` });
  }
  if (!evidence.length && !cautions.length) return null;
  if (summary.isMock) cautions.push('Sample data; verify with live data before acting.');
  // One entry per client. Prefer the CPA investigation when both absolute rules breach.
  const focus = health.breaches.cpa ? 'cpa' : evidence[0]?.focus ?? 'data';
  return { item, focus, evidence, cautions, nextStep: INVESTIGATION_STEPS[focus], stock: [], stockOnly: false };
}

/** A client with an open stock alert needs attention even when its MER, CPA and data are fine. */
function buildQueueEntry(
  item: ClientHealthItem, rules: ThresholdRules, stock: Notification[], business?: BusinessHealthSignal,
): Investigation | null {
  const entry = buildInvestigation(item, rules);
  const signals: Investigation['evidence'] = [];
  const checks = [
    { name: 'Stock runway', status: business?.runwayStatus },
    { name: 'Break-even ROAS comparison', status: business?.breakEvenStatus },
  ];
  const availability = checks.flatMap(({ name, status }) => {
    if (status === 'UNAVAILABLE') return [`${name} unavailable.`];
    if (status === 'STALE' && business?.computedAt) {
      return [`${name} is stale. Last checked ${new Date(business.computedAt).toLocaleString()}.`];
    }
    return [];
  });
  if (business?.breakEvenStatus === 'OK' && business.belowBreakEven) {
    signals.push({ focus: 'break-even', text: `Meta ROAS is below break-even ROAS${business.isEstimate ? ' (estimate)' : ''}.` });
  }
  if (business?.runwayStatus === 'OK' && business.lowRunwayCount) {
    signals.push({ focus: 'runway', text: `Stock runs out before reorder for ${business.lowRunwayCount} ${business.lowRunwayCount === 1 ? 'variant' : 'variants'}.` });
  }
  if (signals.length || availability.length) {
    const hasPerformanceBreach = !!entry?.evidence.length;
    return {
      item, stock, stockOnly: false,
      focus: hasPerformanceBreach ? entry.focus : 'business-health',
      evidence: [...(entry?.evidence ?? []), ...signals],
      cautions: [...(entry?.cautions ?? []), ...availability],
      nextStep: hasPerformanceBreach ? entry.nextStep : 'Review break-even ROAS and reorder timing in Business Health.',
    };
  }
  if (entry) return { ...entry, stock };
  if (!stock.length) return null;
  return {
    item,
    focus: 'data',
    evidence: [],
    cautions: item.summary.isMock ? ['Sample data; verify with live data before acting.'] : [],
    nextStep: STOCK_STEP,
    stock,
    stockOnly: true,
  };
}

/** Compare spend only within one known currency; unknown/mixed totals sort last. */
export function buildInvestigationQueue(
  items: ClientHealthItem[],
  rules: ThresholdRules,
  stockByClient: ReadonlyMap<string, Notification[]> = new Map(),
  businessHealthByClient?: ReadonlyMap<string, BusinessHealthSignal>,
): Investigation[] {
  const severity = (entry: Investigation) => entry.evidence.length ? (entry.item.health.status === 'bad' ? 0 : 1) : 2;
  const currency = (entry: Investigation) => entry.item.summary.mixedCurrency ? null : entry.item.summary.currency;
  return items.flatMap((item) => {
    const entry = buildQueueEntry(item, rules, stockByClient.get(item.client.id) ?? [], businessHealthByClient?.get(item.client.id));
    return entry ? [entry] : [];
  }).sort((a, b) => {
    const tier = severity(a) - severity(b);
    if (tier) return tier;
    const ac = currency(a);
    const bc = currency(b);
    if (ac !== bc) return ac == null ? 1 : bc == null ? -1 : ac.localeCompare(bc);
    return (ac ? b.item.summary.totals.spend - a.item.summary.totals.spend : 0)
      || a.item.client.name.localeCompare(b.item.client.name)
      || a.item.client.id.localeCompare(b.item.client.id);
  });
}

export function investigationHref(entry: Investigation, range: DateRangePreset): string {
  // Stock alerts are opened and resolved on the Alerts page; the client page has no stock context.
  if (entry.stockOnly) return `${ROUTES.alerts}?range=${range}`;
  if (entry.focus === 'business-health') return `${ROUTES.clientDetail(entry.item.client.id)}?range=30d&tab=business-health`;
  return `${ROUTES.clientDetail(entry.item.client.id)}?${new URLSearchParams({ range, tab: 'overview', investigate: entry.focus })}`;
}
