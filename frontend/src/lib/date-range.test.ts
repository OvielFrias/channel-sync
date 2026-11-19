import { describe, expect, it } from 'vitest';
import { addDays, formatRangeLabel, parseCustomRange, rangeLength } from './date-range';

describe('custom date ranges', () => {
  it('accepts real, ordered ranges up to 366 days', () => {
    expect(parseCustomRange('2026-01-01', '2026-01-31')).toEqual({ from: '2026-01-01', to: '2026-01-31' });
    expect(parseCustomRange('2025-11-19', '2026-11-19')).toEqual({ from: '2025-11-19', to: '2026-11-19' });
    expect(parseCustomRange('2025-11-18', '2026-11-19')).toBeNull();
    expect(parseCustomRange('2026-02-01', '2026-01-01')).toBeNull();
    expect(parseCustomRange('2026-02-30', '2026-03-01')).toBeNull();
    expect(parseCustomRange('2026-1-1', '2026-01-02')).toBeNull();
    expect(parseCustomRange(null, '2026-01-02')).toBeNull();
  });

  it('counts days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(rangeLength('2026-11-19', '2026-11-19')).toBe(1);
    expect(rangeLength('2026-03-01', '2026-03-31')).toBe(31);
  });

  it('labels presets, single days and spans', () => {
    expect(formatRangeLabel({ from: '2026-10-21', to: '2026-11-19', preset: '30d' })).toBe('Last 30 days');
    expect(formatRangeLabel({ from: '2026-11-19', to: '2026-11-19', preset: null })).toBe('Nov 19, 2026');
    expect(formatRangeLabel({ from: '2026-10-01', to: '2026-10-31', preset: null })).toBe('Oct 1 – Oct 31, 2026');
    expect(formatRangeLabel({ from: '2025-12-15', to: '2026-01-14', preset: null })).toBe('Dec 15, 2025 – Jan 14, 2026');
  });
});
