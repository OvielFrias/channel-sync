import { ChevronRight } from 'lucide-react';
import type { ClientHealthItem } from '@/lib/client-health';
import type { BusinessHealthSignal } from '@/lib/business-health';
import type { DateRangePreset } from '@/lib/date-range';
import { buildInvestigationQueue, investigationHref, investigationMoney } from '@/lib/investigations';
import { formatAgo } from '@/lib/relative-time';
import { ROUTES } from '@/lib/routes';
import type { Notification, ThresholdRules } from '@/types';
import { StockWarningLine } from '@/components/StockAlertBadge';
import { Link } from '@/components/ui/link';
import { Section } from '@/components/ui/section';

export function InvestigationQueue({ items, rules, range, stockByClient, businessHealthByClient, businessHealthLoading, businessHealthError }: {
  items: ClientHealthItem[];
  rules: ThresholdRules;
  range: DateRangePreset;
  stockByClient?: ReadonlyMap<string, Notification[]>;
  businessHealthByClient?: ReadonlyMap<string, BusinessHealthSignal>;
  businessHealthLoading?: boolean;
  businessHealthError?: boolean;
}) {
  const entries = buildInvestigationQueue(items, rules, stockByClient, businessHealthByClient);
  const days = range.slice(0, -1);
  return (
    <Section
      title={`Investigate next${entries.length ? ` · ${entries.length}` : ''}`}
      description="Business Health uses the latest scheduled 30-day check."
      action={<Link href={`${ROUTES.alerts}?range=${range}`} className="text-sm font-medium text-accent-blue hover:underline">View alerts</Link>}
    >
      {businessHealthLoading && <p role="status" className="pb-2 text-xs text-muted-foreground">Checking Business Health…</p>}
      {businessHealthError && <p role="status" className="pb-2 text-xs text-warning">Business Health checks could not be loaded.</p>}
      {entries.length === 0 ? (
        !businessHealthLoading && !businessHealthError && <p className="py-2 text-sm">All clients are on track with no detected data issues.</p>
      ) : (
        <ol className="divide-y" aria-label="Investigation priority">
          {entries.map((entry, index) => {
            const { client, summary, health } = entry.item;
            return (
              <li key={client.id} className="py-3.5 first:pt-0 last:pb-0">
                <div className="flex items-start gap-3">
                  <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium tabular-nums" aria-label={`Priority ${index + 1}`}>{index + 1}</span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-1">
                      <Link href={investigationHref(entry, range)} className="min-w-0 break-words font-medium hover:underline">{client.name}</Link>
                      <span className={entry.evidence.length && health.status === 'bad' ? 'text-xs text-destructive' : 'text-xs text-warning'}>
                        {entry.evidence.length ? health.status === 'bad' ? 'Needs attention' : 'Warning' : entry.stockOnly ? 'Low stock' : 'Check data'}
                      </span>
                    </div>
                    <ul className="space-y-1 text-sm">
                      {entry.evidence.map((e) => <li key={e.focus}>
                        {entry.focus !== 'business-health' && (e.focus === 'break-even' || e.focus === 'runway')
                          ? <Link href={`${ROUTES.clientDetail(client.id)}?range=30d&tab=business-health`} className="hover:underline">{e.text}</Link>
                          : e.text}
                      </li>)}
                    </ul>
                    <StockWarningLine alerts={entry.stock} />
                    <p className="text-xs text-muted-foreground">
                      Last {days} days · Spend {summary.mixedCurrency ? 'not comparable (mixed currencies)' : investigationMoney(summary.totals.spend, summary.currency)}
                      {' · '}Latest data {formatAgo(summary.lastDataAt) ?? 'unavailable'}
                    </p>
                    {entry.cautions.length > 0 && <p className="text-xs text-warning">{entry.cautions.join(' ')}</p>}
                    <p className="text-sm"><span className="font-medium">Next check: </span>{entry.nextStep}</p>
                    <Link href={investigationHref(entry, range)} className="inline-flex items-center gap-1 text-sm font-medium text-accent-blue hover:underline" aria-label={`Investigate ${client.name}`}>
                      Investigate
                      <ChevronRight aria-hidden className="size-3.5" />
                    </Link>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}
