export type DateRangePreset = '7d' | '30d' | '90d';

export function formatDateIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseRangePreset(raw: string | null | undefined): DateRangePreset {
  const norm = (raw ?? '').toLowerCase();
  if (norm === '7d') return '7d';
  if (norm === '90d') return '90d';
  return '30d';
}

export function computeDateRange(preset: DateRangePreset, now = new Date()): { from: string; to: string } {
  const days = preset === '7d' ? 7 : preset === '90d' ? 90 : 30;
  const toDate = new Date(now);
  const fromDate = new Date(now);
  fromDate.setDate(fromDate.getDate() - (days - 1));
  return {
    from: formatDateIso(fromDate),
    to: formatDateIso(toDate),
  };
}

export function reportingToday(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
}

export function closedDateRange(preset: DateRangePreset, today: string): { from: string; to: string } {
  const latestClosedDay = new Date(today + 'T12:00:00');
  latestClosedDay.setDate(latestClosedDay.getDate() - 1);
  return computeDateRange(preset, latestClosedDay);
}
