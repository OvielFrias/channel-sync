import { describe, expect, it } from 'vitest';
import type { EmailActivityStats } from '@/types';
import { clickRate, conversionRate, openRate, paginate } from './email-table';

describe('paginate', () => {
  const rows = Array.from({ length: 57 }, (_, i) => i + 1);

  it('returns one page with its 1-based range', () => {
    expect(paginate(rows, 1, 10)).toMatchObject({ page: 1, pages: 6, first: 1, last: 10, total: 57 });
    expect(paginate(rows, 6, 10)).toMatchObject({ items: [51, 52, 53, 54, 55, 56, 57], first: 51, last: 57 });
  });

  it('keeps the page inside the pages there are', () => {
    expect(paginate(rows, 9, 25)).toMatchObject({ page: 3, first: 51, last: 57 });
    expect(paginate(rows, 0, 25)).toMatchObject({ page: 1, first: 1, last: 25 });
    expect(paginate([], 3, 10)).toEqual({ items: [], page: 1, pages: 1, first: 0, last: 0, total: 0 });
  });
});

describe('rates over recipients', () => {
  const row = (extra: Partial<EmailActivityStats>) => ({ revenue: '0', orders: '5', recipients: '200', opens: '50', clicks: '10', ...extra }) as EmailActivityStats;

  it('divides opens, clicks and orders by recipients', () => {
    expect([openRate(row({})), clickRate(row({})), conversionRate(row({}))]).toEqual([0.25, 0.05, 0.025]);
  });

  it('is null, not zero, when a count was not reported or there were no recipients', () => {
    expect(openRate(row({ opens: null }))).toBeNull();
    expect(clickRate(row({ recipients: null }))).toBeNull();
    expect(conversionRate(row({ recipients: '0' }))).toBeNull();
  });
});
