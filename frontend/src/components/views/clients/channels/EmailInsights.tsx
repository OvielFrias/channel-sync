import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENT_EMAIL_INSIGHTS } from '@/lib/graphql';
import type { EmailInsightGrouping, EmailInsightMetric, EmailInsights as Insights } from '@/types';
import { BarList } from '@/components/ui/bar-list';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { formatMoney } from './channel-utils';
import { StatusNote } from './shared';
import { shortDate } from './email-table';

const METRICS: Record<EmailInsightMetric, string> = {
  REVENUE_PER_RECIPIENT: 'Revenue per recipient', CONVERSION_RATE: 'Conversion rate', CLICK_RATE: 'Click rate', REVENUE: 'Revenue',
};
const GROUPS: Record<EmailInsightGrouping, string> = {
  MONTH: 'Month sent', TYPE: 'Campaign or flow', FORMAT: 'Format', INTENT: 'Intent', PRODUCT: 'Product', SEGMENT: 'Segment',
};

/** One account's emails grouped by approved tags, plus the best and untried combinations, as the server computes them. */
export function EmailInsights({ clientId, integrationId, currency }: { clientId: string; integrationId: string; currency: string }) {
  const [metric, setMetric] = useState<EmailInsightMetric>('REVENUE_PER_RECIPIENT');
  const [by, setBy] = useState<EmailInsightGrouping>('INTENT');
  const { data, previousData, error } = useQuery<{ clientEmailInsights: Insights[] }>(
    GET_CLIENT_EMAIL_INSIGHTS, { variables: { clientId, metric } },
  );
  const insights = (data ?? previousData)?.clientEmailInsights.find((account) => account.integrationId === integrationId);
  const show = (value: number | null) => value == null ? '—'
    : metric === 'REVENUE' || metric === 'REVENUE_PER_RECIPIENT' ? formatMoney(String(value), currency) : `${(value * 100).toFixed(2)}%`;
  const sends = (n: number) => `${n} email${n === 1 ? '' : 's'}`;

  const groups = insights?.groups.find((group) => group.by === by)?.rows ?? [];
  const winners = insights?.winningCombinations ?? [];
  const ideas = insights?.untriedCombinations ?? [];
  // The insights always cover the synced window, whatever range the page shows.
  const covers = insights ? `Covers the synced window, ${shortDate(insights.from)} – ${shortDate(insights.to)}. ` : '';
  return (
    <Section title="Insights"
      description={`${covers}Uses approved tags only. Rates count emails the provider reported recipients for; click counts include machine clicks.`}>
      <div className="mb-4 grid max-w-md grid-cols-2 gap-2">
        <Select className="min-w-0" aria-label="Metric" value={metric} onChange={(e) => setMetric(e.target.value as EmailInsightMetric)}>
          {Object.entries(METRICS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Select className="min-w-0" aria-label="Group by" value={by} onChange={(e) => setBy(e.target.value as EmailInsightGrouping)}>
          {Object.entries(GROUPS).map(([value, label]) => <option key={value} value={value}>By {label.toLowerCase()}</option>)}
        </Select>
      </div>
      {error ? <StatusNote tone="error">Could not load insights: {error.message}</StatusNote>
        : !insights ? <Skeleton className="h-24 w-full" /> : null}
      <BarList items={groups.map((row) => ({
        key: row.key, label: row.key, value: row.value ?? 0, display: show(row.value), hint: sends(row.sends),
      }))} />
      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-medium">Winning combinations</h3>
          {winners.length === 0 ? (
            <p className="text-xs text-muted-foreground">Tag format, intent and products on more emails. A combination needs two sends to show.</p>
          ) : (
            <BarList items={winners.map((row) => ({
              key: row.key, label: row.key, value: row.value ?? 0, display: show(row.value), hint: sends(row.sends),
            }))} />
          )}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Worth trying</h3>
          {ideas.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nothing yet. Ideas pair the strongest intents, products and formats that have not been sent together.</p>
          ) : (
            <ul className="space-y-1 text-sm">{ideas.map((idea) => <li key={idea.key}>{idea.key}</li>)}</ul>
          )}
        </div>
      </div>
    </Section>
  );
}
