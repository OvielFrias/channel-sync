import { describe, expect, it } from 'vitest';
import { groupEmails, metricValue, untriedCombinations, winningCombinations, type InsightEmail } from './email-insights';

function email(extra: Partial<InsightEmail>): InsightEmail {
  return { type: 'Campaign', sentAt: null, format: null, intent: null, products: [], segments: [], revenue: 0, orders: 0,
    recipients: null, clicks: null, ...extra };
}

const emails = [
  email({ format: 'designed', intent: 'offer', products: ['Mug'], revenue: 300, orders: 3, recipients: 1000, clicks: 40, sentAt: '2026-10-02T00:00:00Z' }),
  email({ format: 'designed', intent: 'offer', products: ['Mug'], revenue: 100, orders: 1, recipients: 1000, clicks: 20, sentAt: '2026-09-02T00:00:00Z' }),
  email({ format: 'plain-text', intent: 'story', products: ['Tea'], revenue: 150, orders: 2, recipients: 500, clicks: null }),
  // Untagged, and the provider gave no recipients: counted in revenue, never in a rate.
  email({ type: 'Flow', revenue: 999, orders: 9 }),
];

describe('email insights', () => {
  it('pools rates over emails with recipients and leaves a metric empty when nothing reports it', () => {
    expect(metricValue(emails, 'revenue')).toBe(1549);
    expect(metricValue(emails, 'revenuePerRecipient')).toBeCloseTo(550 / 2500);
    expect(metricValue(emails, 'conversionRate')).toBeCloseTo(6 / 2500);
    expect(metricValue(emails, 'clickRate')).toBeCloseTo(60 / 2000);
    expect(metricValue([emails[3]], 'clickRate')).toBeNull();
  });

  it('ranks groups by the metric, keeps months in date order, and counts untagged emails apart', () => {
    expect(groupEmails(emails, 'intent', 'revenuePerRecipient').map((row) => [row.key, row.sends])).toEqual([
      ['Story', 1], ['Offer', 2], ['Untagged', 1],
    ]);
    expect(groupEmails(emails, 'month', 'revenue').map((row) => row.key)).toEqual(['2026-09', '2026-10', 'No send date']);
  });

  it('shows combinations sent at least twice, and suggests strong pieces not yet sent together', () => {
    expect(winningCombinations(emails, 'revenuePerRecipient')).toEqual([{ key: 'Designed · Offer · Mug', sends: 2, value: 0.2 }]);
    expect(untriedCombinations(emails, 'revenuePerRecipient')).toEqual([
      'Story · Mug', 'Offer · Tea', 'Plain text · Offer', 'Designed · Story',
    ]);
  });
});
