// Groups one account's emails by their approved tags and ranks them by a chosen metric.
// Rates are pooled (sum over sum) and use only emails the provider reported recipients for.

export const EMAIL_FORMAT_LABELS: Record<string, string> = { 'plain-text': 'Plain text', designed: 'Designed' };
export const EMAIL_INTENT_LABELS: Record<string, string> = {
  offer: 'Offer', launch: 'Launch', educational: 'Educational', story: 'Story', 'social-proof': 'Social proof',
};

export const INSIGHT_GROUPINGS = ['MONTH', 'TYPE', 'FORMAT', 'INTENT', 'PRODUCT', 'SEGMENT'] as const;
export type InsightMetric = 'REVENUE_PER_RECIPIENT' | 'CONVERSION_RATE' | 'CLICK_RATE' | 'REVENUE';
export type InsightGrouping = typeof INSIGHT_GROUPINGS[number];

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
export interface UntriedCombination { key: string; firstSends: number; secondSends: number }

/** The stored row clientEmailPerformance returns: amounts are decimal text. */
export interface StoredEmailRow {
  sentAt: string | null; format: string | null; intent: string | null; productIds: string[]; audiences: string[];
  revenue: string; orders: string; recipients: string | null; clicks: string | null;
}

const UNTAGGED = 'Untagged';

export function toInsightEmail(row: StoredEmailRow, type: InsightEmail['type'], productTitles: Map<string, string>): InsightEmail {
  return {
    type, sentAt: row.sentAt, format: row.format, intent: row.intent,
    products: row.productIds.map(id => productTitles.get(id) ?? id), segments: row.audiences,
    revenue: Number(row.revenue), orders: Number(row.orders),
    recipients: row.recipients == null ? null : Number(row.recipients),
    clicks: row.clicks == null ? null : Number(row.clicks),
  };
}

const sum = (emails: InsightEmail[], pick: (email: InsightEmail) => number) => emails.reduce((total, email) => total + pick(email), 0);

/** Null when no email in the list has what the metric needs. */
export function metricValue(emails: InsightEmail[], metric: InsightMetric): number | null {
  if (metric === 'REVENUE') return emails.length ? sum(emails, e => e.revenue) : null;
  const counted = emails.filter(e => e.recipients != null && e.recipients > 0 && (metric !== 'CLICK_RATE' || e.clicks != null));
  const recipients = sum(counted, e => e.recipients!);
  if (!recipients) return null;
  if (metric === 'REVENUE_PER_RECIPIENT') return sum(counted, e => e.revenue) / recipients;
  if (metric === 'CONVERSION_RATE') return sum(counted, e => e.orders) / recipients;
  return sum(counted, e => e.clicks!) / recipients;
}

/** The group keys one email falls into. An email with two products counts in both. */
function keysFor(email: InsightEmail, by: InsightGrouping): string[] {
  switch (by) {
    case 'MONTH': return [email.sentAt?.slice(0, 7) ?? 'No send date'];
    case 'TYPE': return [email.type];
    case 'FORMAT': return [email.format ? EMAIL_FORMAT_LABELS[email.format] ?? email.format : UNTAGGED];
    case 'INTENT': return [email.intent ? EMAIL_INTENT_LABELS[email.intent] ?? email.intent : UNTAGGED];
    case 'PRODUCT': return email.products.length ? email.products : [UNTAGGED];
    case 'SEGMENT': return email.segments.length ? email.segments : ['No segment'];
  }
}

function rows(groups: Map<string, InsightEmail[]>, metric: InsightMetric): InsightRow[] {
  return [...groups].map(([key, emails]) => ({ key, sends: emails.length, value: metricValue(emails, metric) }));
}

const byValue = (a: InsightRow, b: InsightRow) => (b.value ?? -Infinity) - (a.value ?? -Infinity);

/** Months run in date order; every other grouping is ranked by the metric, groups without a value last. */
export function groupEmails(emails: InsightEmail[], by: InsightGrouping, metric: InsightMetric): InsightRow[] {
  const groups = new Map<string, InsightEmail[]>();
  for (const email of emails) {
    for (const key of keysFor(email, by)) groups.set(key, [...(groups.get(key) ?? []), email]);
  }
  const result = rows(groups, metric);
  return by === 'MONTH' ? result.sort((a, b) => a.key.localeCompare(b.key)) : result.sort(byValue);
}

const tagged = (emails: InsightEmail[]) => emails.filter(e => e.format && e.intent);
const comboKey = (email: InsightEmail, product: string) =>
  [EMAIL_FORMAT_LABELS[email.format!] ?? email.format, EMAIL_INTENT_LABELS[email.intent!] ?? email.intent, product].join(' · ');

/** Format, intent and product combinations sent at least twice, best first. Only tagged emails count. */
export function winningCombinations(emails: InsightEmail[], metric: InsightMetric, limit = 5): InsightRow[] {
  const groups = new Map<string, InsightEmail[]>();
  for (const email of tagged(emails)) {
    for (const product of email.products.length ? email.products : ['No product']) {
      const key = comboKey(email, product);
      groups.set(key, [...(groups.get(key) ?? []), email]);
    }
  }
  return rows(groups, metric).filter(row => row.sends >= 2 && row.value != null).sort(byValue).slice(0, limit);
}

/**
 * Pairs of strong intents with strong products, and strong formats with strong intents, never sent together.
 * Each side's sample size is how many tagged emails fall in it.
 */
export function untriedCombinations(emails: InsightEmail[], metric: InsightMetric, limit = 5): UntriedCombination[] {
  const done = tagged(emails);
  const top = (by: InsightGrouping) =>
    groupEmails(done, by, metric).filter(row => row.value != null && row.key !== UNTAGGED).slice(0, 3);
  const sentTogether = (a: InsightGrouping, aKey: string, b: InsightGrouping, bKey: string) =>
    done.some(email => keysFor(email, a).includes(aKey) && keysFor(email, b).includes(bKey));
  const ideas: UntriedCombination[] = [];
  for (const [a, b] of [['INTENT', 'PRODUCT'], ['FORMAT', 'INTENT']] as [InsightGrouping, InsightGrouping][]) {
    for (const first of top(a)) {
      for (const second of top(b)) {
        if (!sentTogether(a, first.key, b, second.key)) {
          ideas.push({ key: `${first.key} · ${second.key}`, firstSends: first.sends, secondSends: second.sends });
        }
      }
    }
  }
  return ideas.slice(0, limit);
}

/** Everything the Insights tab and Claude show for one account. */
export function emailInsights(
  account: { campaigns: StoredEmailRow[]; automations: StoredEmailRow[] }, productTitles: Map<string, string>, metric: InsightMetric,
) {
  const emails = [
    ...account.campaigns.map(row => toInsightEmail(row, 'Campaign', productTitles)),
    ...account.automations.map(row => toInsightEmail(row, 'Flow', productTitles)),
  ];
  return {
    metric, emails: emails.length, taggedEmails: tagged(emails).length,
    groups: INSIGHT_GROUPINGS.map(by => ({ by, rows: groupEmails(emails, by, metric) })),
    winningCombinations: winningCombinations(emails, metric),
    untriedCombinations: untriedCombinations(emails, metric),
  };
}
