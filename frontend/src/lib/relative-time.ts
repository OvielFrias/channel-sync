/** Hours after which a client's latest data counts as stale (the sync runs daily, so allow a missed run). */
export const STALE_AFTER_HOURS = 48;

function parseTime(dateStr: string): number {
  // Bare dates (YYYY-MM-DD) are UTC calendar days.
  return new Date(dateStr.length === 10 ? `${dateStr}T00:00:00Z` : dateStr).getTime();
}

/** "just now", "5m ago", "3h ago", "2d ago"; null when there is no usable timestamp. */
export function formatAgo(dateStr: string | null | undefined, now = Date.now()): string | null {
  if (!dateStr) return null;
  const time = parseTime(dateStr);
  if (Number.isNaN(time)) return null;
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** True when the timestamp is older than `STALE_AFTER_HOURS`; false when it is missing or unparseable. */
export function isStale(dateStr: string | null | undefined, now = Date.now()): boolean {
  if (!dateStr) return false;
  const time = parseTime(dateStr);
  if (Number.isNaN(time)) return false;
  return now - time > STALE_AFTER_HOURS * 3_600_000;
}
