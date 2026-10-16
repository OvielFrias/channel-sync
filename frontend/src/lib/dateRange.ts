import type { TimeRange } from '../types';

const isoDay = (date: Date) =>
  [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');

/** Closed days for the picker: the last N days ending yesterday, or Jan 1 through yesterday for YTD. */
export function rangeDates(range: TimeRange, now = new Date()): { from: string; to: string } {
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const from = range === 'ytd'
    ? new Date(to.getFullYear(), 0, 1)
    : new Date(to.getFullYear(), to.getMonth(), to.getDate() - (Number(range) - 1));
  return { from: isoDay(from), to: isoDay(to) };
}

/** Money in the series currency; a dash when nothing was reported. */
export function money(value: number | null, currency: string | null, digits = 2): string {
  if (value == null) return '—';
  return currency
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: digits }).format(value)
    : value.toFixed(digits);
}

export const ratioText = (value: number | null) => (value == null ? '—' : `${value.toFixed(2)}x`);
