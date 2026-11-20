import { evaluateHealth } from '@/lib/client-health';
import { buildInvestigation, INVESTIGATION_STEPS, type InvestigationFocus } from '@/lib/investigations';
import type { DateRangePreset } from '@/lib/date-range';
import type { Client, ClientOverview, ThresholdRules } from '@/types';
import { Link } from '@/components/ui/link';

export function InvestigationContext({ client, overview, rules, focus, range, rangeLabel, onClose }: {
  client: Client;
  overview: ClientOverview;
  rules: ThresholdRules;
  focus: InvestigationFocus;
  /** The preset the investigation queue was on, for the link back to it. */
  range: DateRangePreset;
  rangeLabel: string;
  onClose: () => void;
}) {
  // The detail endpoint has channel timestamps, whereas the portfolio has one latest timestamp.
  const lastDataAt = overview.channels.map((channel) => channel.lastDataAt)
    .filter((value): value is string => value != null && Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const entry = buildInvestigation({ client, summary: { ...overview, lastDataAt }, health: evaluateHealth(overview, rules) }, rules);
  const activeBreach = entry?.evidence.some((e) => e.focus === focus);
  return (
    <section aria-label="Investigation context" className="shrink-0 space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Investigating · {rangeLabel}</h2>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:underline">Close investigation</button>
      </div>
      <p className="text-xs text-muted-foreground">{overview.from} – {overview.to} · compared with the same number of days before it</p>
      {focus !== 'data' && !activeBreach && <p>The selected rule is no longer breached with the current data and thresholds.</p>}
      <ul className="space-y-1">
        {entry?.evidence.map((e) => <li key={e.focus} className={e.focus === focus ? 'font-semibold text-warning' : ''}>{e.text}{e.focus === focus && <span className="ml-1 text-xs">· Investigation focus</span>}</li>)}
      </ul>
      {entry && entry.cautions.length > 0 && <p className="text-xs text-warning">{entry.cautions.join(' ')}</p>}
      {focus === 'data' && !entry?.cautions.length && <p>No data issues detected in the current summary.</p>}
      <p><span className="font-medium">Next check: </span>{INVESTIGATION_STEPS[focus]}</p>
      <Link href={`/?range=${range}`} className="inline-block text-xs text-accent-blue hover:underline">← Back to investigation queue</Link>
    </section>
  );
}
