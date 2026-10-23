import type { ClientHealthItem } from '@/lib/client-health';
import type { HealthStatus, Integration } from '@/types';

/** `?status=` values. `attention` means the health status is `bad`. */
export type StatusFilter = 'all' | 'attention' | 'warning' | 'on-track' | 'no-data';

export interface StatusFilterOption {
  value: StatusFilter;
  label: string;
}

/** Filter chips in severity order, matching `healthLabel`. */
export const STATUS_FILTERS: StatusFilterOption[] = [
  { value: 'all', label: 'All' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'warning', label: 'Warning' },
  { value: 'on-track', label: 'On track' },
  { value: 'no-data', label: 'No data' },
];

const STATUS_PARAMS = new Set<StatusFilter>(['attention', 'warning', 'on-track', 'no-data']);

/** Unknown or missing values fall back to "All" so a hand-edited URL still renders. */
export function parseStatusFilter(raw: string | null | undefined): StatusFilter {
  return raw && STATUS_PARAMS.has(raw as StatusFilter) ? (raw as StatusFilter) : 'all';
}

const SEVERITY: Record<HealthStatus, number> = { bad: 0, warn: 1, stable: 2 };

function matchesStatus(item: ClientHealthItem, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'no-data') return item.health.noData;
  // "No data" wins over the underlying status, so it must not leak into the other buckets.
  if (item.health.noData) return false;
  if (filter === 'attention') return item.health.status === 'bad';
  if (filter === 'warning') return item.health.status === 'warn';
  return item.health.status === 'stable';
}

export function matchesQuery(item: ClientHealthItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle === '' || item.client.name.toLowerCase().includes(needle);
}

export function filterClientRows(
  items: ClientHealthItem[],
  query: string,
  status: StatusFilter,
): ClientHealthItem[] {
  return items.filter((item) => matchesStatus(item, status) && matchesQuery(item, query));
}

/** Chip counts reflect the current search, so a count always matches what clicking the chip shows. */
export function countStatusFilters(items: ClientHealthItem[]): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = {
    all: items.length,
    attention: 0,
    warning: 0,
    'on-track': 0,
    'no-data': 0,
  };
  for (const item of items) {
    if (item.health.noData) {
      counts['no-data'] += 1;
    } else if (item.health.status === 'bad') {
      counts.attention += 1;
    } else if (item.health.status === 'warn') {
      counts.warning += 1;
    } else {
      counts['on-track'] += 1;
    }
  }
  return counts;
}

export type StatusSort = 'attention-first' | 'stable-first';

/**
 * Clients without data can't be judged, so they always sit last. Everyone else is
 * ranked by status severity, then by revenue so the biggest account leads a group.
 */
export function sortClientRows(items: ClientHealthItem[], order: StatusSort): ClientHealthItem[] {
  return [...items].sort((a, b) => {
    if (a.health.noData !== b.health.noData) return a.health.noData ? 1 : -1;
    const severity =
      order === 'attention-first'
        ? SEVERITY[a.health.status] - SEVERITY[b.health.status]
        : SEVERITY[b.health.status] - SEVERITY[a.health.status];
    return (
      severity ||
      b.summary.totals.revenue - a.summary.totals.revenue ||
      a.client.name.localeCompare(b.client.name)
    );
  });
}

/**
 * The integration to report for a platform when a client has more than one:
 * a working connection wins, then an enabled one, then anything left.
 */
export function bestConnection(
  integrations: Integration[],
  platform: 'shopify' | 'meta_ads',
): Integration | null {
  const matches = integrations.filter((integration) => integration.platform === platform);
  if (matches.length === 0) return null;
  const rank = (integration: Integration) =>
    integration.connectionStatus === 'connected' ? 0 : integration.enabled ? 1 : 2;
  return [...matches].sort((a, b) => rank(a) - rank(b))[0];
}
