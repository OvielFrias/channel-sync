import { useState } from 'react';
import type { EmailPerformance, ShopifyProduct } from '@/types';
import { BarList } from '@/components/ui/bar-list';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { formatMoney } from './channel-utils';
import {
  groupEmails, toInsightEmail, untriedCombinations, winningCombinations, type InsightGroup, type InsightMetric,
} from './email-insights';

const METRICS: Record<InsightMetric, string> = {
  revenuePerRecipient: 'Revenue per recipient', conversionRate: 'Conversion rate', clickRate: 'Click rate', revenue: 'Revenue',
};
const GROUPS: Record<InsightGroup, string> = {
  month: 'Month sent', type: 'Campaign or flow', format: 'Format', intent: 'Intent', product: 'Product', segment: 'Segment',
};

/** One account's emails grouped by approved tags, plus the best and untried combinations. */
export function EmailInsights({ performance, products }: { performance: EmailPerformance; products: ShopifyProduct[] }) {
  const [metric, setMetric] = useState<InsightMetric>('revenuePerRecipient');
  const [by, setBy] = useState<InsightGroup>('intent');
  const currency = performance.currency ?? 'USD';
  const titles = new Map(products.map((product) => [product.id, product.title]));
  const emails = [
    ...performance.campaigns.map((row) => toInsightEmail(row, 'Campaign', titles)),
    ...performance.automations.map((row) => toInsightEmail(row, 'Flow', titles)),
  ];
  const show = (value: number | null) => value == null ? '—'
    : metric === 'revenue' || metric === 'revenuePerRecipient' ? formatMoney(String(value), currency) : `${(value * 100).toFixed(2)}%`;
  const sends = (n: number) => `${n} email${n === 1 ? '' : 's'}`;

  const groups = groupEmails(emails, by, metric);
  const winners = winningCombinations(emails, metric);
  const ideas = untriedCombinations(emails, metric);
  return (
    <Section title="Insights"
      description="Uses approved tags only. Rates count emails the provider reported recipients for; click counts include machine clicks.">
      <div className="mb-4 grid max-w-md grid-cols-2 gap-2">
        <Select aria-label="Metric" value={metric} onChange={(e) => setMetric(e.target.value as InsightMetric)}>
          {Object.entries(METRICS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Select aria-label="Group by" value={by} onChange={(e) => setBy(e.target.value as InsightGroup)}>
          {Object.entries(GROUPS).map(([value, label]) => <option key={value} value={value}>By {label.toLowerCase()}</option>)}
        </Select>
      </div>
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
            <ul className="space-y-1 text-sm">{ideas.map((idea) => <li key={idea}>{idea}</li>)}</ul>
          )}
        </div>
      </div>
    </Section>
  );
}
