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

/** A client-page range: one of the presets, or a custom from/to (preset null). Dates are inclusive YYYY-MM-DD. */
export interface DateRangeValue {
  from: string;
  to: string;
  preset: DateRangePreset | null;
}

/** The longest range the backend accepts. */
export const MAX_RANGE_DAYS = 366;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `day` is a real calendar day written YYYY-MM-DD, without relying on a thrown RangeError. */
export function isCalendarDay(day: string | null | undefined): day is string {
  if (!day || !DAY.test(day)) return false;
  const ms = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

function dayDate(iso: string) {
  return new Date(`${iso}T12:00:00Z`);
}

export function addDays(iso: string, days: number): string {
  const date = dayDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Number of days from `from` to `to`, counting both ends. */
export function rangeLength(from: string, to: string): number {
  return Math.round((dayDate(to).getTime() - dayDate(from).getTime()) / 86_400_000) + 1;
}

/**
 * The backend also reads the day before `from` and the day after `to`, and date arithmetic leaves
 * the four-digit year range there, so those days are the real limits of a range.
 */
const FIRST_RANGE_DAY = '0001-01-02';
const LAST_RANGE_DAY = '9999-12-30';

/** A custom range from the URL, or null when it is missing, malformed, reversed or longer than the backend allows. */
export function parseCustomRange(from: string | null, to: string | null): { from: string; to: string } | null {
  if (!isCalendarDay(from) || !isCalendarDay(to)) return null;
  if (from < FIRST_RANGE_DAY || to > LAST_RANGE_DAY || from > to || rangeLength(from, to) > MAX_RANGE_DAYS) return null;
  return { from, to };
}

const DAY_LABEL = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const DAY_LABEL_NO_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "Last 30 days" for a preset, otherwise "Oct 1 – Oct 31, 2026" (or one day). */
export function formatRangeLabel({ from, to, preset }: DateRangeValue): string {
  if (preset) return `Last ${preset.slice(0, -1)} days`;
  if (from === to) return DAY_LABEL.format(dayDate(from));
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${(sameYear ? DAY_LABEL_NO_YEAR : DAY_LABEL).format(dayDate(from))} – ${DAY_LABEL.format(dayDate(to))}`;
}
