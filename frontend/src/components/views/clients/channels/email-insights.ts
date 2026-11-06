import type { EmailActivityStats } from '@/types';

// Groups one account's emails by their approved tags and ranks them by a chosen metric.
// Rates are pooled (sum over sum) and use only emails the provider reported recipients for.

export const EMAIL_FORMATS: Record<string, string> = { 'plain-text': 'Plain text', designed: 'Designed' };
export const EMAIL_INTENTS: Record<string, string> = {
  offer: 'Offer', launch: 'Launch', educational: 'Educational', story: 'Story', 'social-proof': 'Social proof',
};

export type InsightMetric = 'revenuePerRecipient' | 'conversionRate' | 'clickRate' | 'revenue';
export type InsightGroup = 'month' | 'type' | 'format' | 'intent' | 'product' | 'segment';

export interface InsightEmail {
  type: 'Campaign' | 'Flow';
  sentAt: string | null;
  format: string | null;
  intent: string | null;
  products: string[];
  segments: string[];
  revenue: number;
  orders: number;
  recipients: number | null;
  clicks: number | null;
}

export interface InsightRow { key: string; sends: number; value: number | null }

const UNTAGGED = 'Untagged';

export function toInsightEmail(row: EmailActivityStats, type: InsightEmail['type'], productTitles: Map<string, string>): InsightEmail {
  return {
    type, sentAt: row.sentAt, format: row.format, intent: row.intent,
    products: row.productIds.map((id) => productTitles.get(id) ?? id), segments: row.audiences,
    revenue: Number(row.revenue), orders: Number(row.orders),
    recipients: row.recipients == null ? null : Number(row.recipients),
    clicks: row.clicks == null ? null : Number(row.clicks),
  };
}

const sum = (emails: InsightEmail[], pick: (email: InsightEmail) => number) => emails.reduce((total, email) => total + pick(email), 0);

/** Null when no email in the list has what the metric needs. */
export function metricValue(emails: InsightEmail[], metric: InsightMetric): number | null {
  if (metric === 'revenue') return emails.length ? sum(emails, (e) => e.revenue) : null;
  const counted = emails.filter((e) => e.recipients != null && e.recipients > 0 && (metric !== 'clickRate' || e.clicks != null));
  const recipients = sum(counted, (e) => e.recipients!);
  if (!recipients) return null;
  if (metric === 'revenuePerRecipient') return sum(counted, (e) => e.revenue) / recipients;
  if (metric === 'conversionRate') return sum(counted, (e) => e.orders) / recipients;
  return sum(counted, (e) => e.clicks!) / recipients;
}

/** The group keys one email falls into. An email with two products counts in both. */
function keysFor(email: InsightEmail, by: InsightGroup): string[] {
  switch (by) {
    case 'month': return [email.sentAt?.slice(0, 7) ?? 'No send date'];
    case 'type': return [email.type];
    case 'format': return [email.format ? EMAIL_FORMATS[email.format] ?? email.format : UNTAGGED];
    case 'intent': return [email.intent ? EMAIL_INTENTS[email.intent] ?? email.intent : UNTAGGED];
    case 'product': return email.products.length ? email.products : [UNTAGGED];
    case 'segment': return email.segments.length ? email.segments : ['No segment'];
  }
}

function rows(groups: Map<string, InsightEmail[]>, metric: InsightMetric): InsightRow[] {
  return [...groups].map(([key, emails]) => ({ key, sends: emails.length, value: metricValue(emails, metric) }));
}

const byValue = (a: InsightRow, b: InsightRow) => (b.value ?? -Infinity) - (a.value ?? -Infinity);

/** Months run in date order; every other grouping is ranked by the metric, groups without a value last. */
export function groupEmails(emails: InsightEmail[], by: InsightGroup, metric: InsightMetric): InsightRow[] {
  const groups = new Map<string, InsightEmail[]>();
  for (const email of emails) {
    for (const key of keysFor(email, by)) groups.set(key, [...(groups.get(key) ?? []), email]);
  }
  const result = rows(groups, metric);
  return by === 'month' ? result.sort((a, b) => a.key.localeCompare(b.key)) : result.sort(byValue);
}

const tagged = (emails: InsightEmail[]) => emails.filter((e) => e.format && e.intent);
const comboKey = (email: InsightEmail, product: string) =>
  [EMAIL_FORMATS[email.format!] ?? email.format, EMAIL_INTENTS[email.intent!] ?? email.intent, product].join(' · ');

/** Format, intent and product combinations sent at least twice, best first. Only tagged emails count. */
export function winningCombinations(emails: InsightEmail[], metric: InsightMetric, limit = 5): InsightRow[] {
  const groups = new Map<string, InsightEmail[]>();
  for (const email of tagged(emails)) {
    for (const product of email.products.length ? email.products : ['No product']) {
      const key = comboKey(email, product);
      groups.set(key, [...(groups.get(key) ?? []), email]);
    }
  }
  return rows(groups, metric).filter((row) => row.sends >= 2 && row.value != null).sort(byValue).slice(0, limit);
}

/** Pairs of strong intents with strong products, and strong formats with strong intents, never sent together. */
export function untriedCombinations(emails: InsightEmail[], metric: InsightMetric, limit = 5): string[] {
  const done = tagged(emails);
  const top = (by: InsightGroup) =>
    groupEmails(done, by, metric).filter((row) => row.value != null && row.key !== UNTAGGED).slice(0, 3).map((row) => row.key);
  const sentTogether = (a: InsightGroup, aKey: string, b: InsightGroup, bKey: string) =>
    done.some((email) => keysFor(email, a).includes(aKey) && keysFor(email, b).includes(bKey));
  const ideas: string[] = [];
  for (const [a, b] of [['intent', 'product'], ['format', 'intent']] as [InsightGroup, InsightGroup][]) {
    for (const aKey of top(a)) {
      for (const bKey of top(b)) {
        if (!sentTogether(a, aKey, b, bKey)) ideas.push(`${aKey} · ${bKey}`);
      }
    }
  }
  return ideas.slice(0, limit);
}
