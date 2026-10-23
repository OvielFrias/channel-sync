import { describe, expect, it } from 'vitest';
import type { ClientHealthItem } from '@/lib/client-health';
import type { ClientOverviewSummary, Integration } from '@/types';
import {
  bestConnection,
  countStatusFilters,
  filterClientRows,
  parseStatusFilter,
  sortClientRows,
} from './clients-list';

function item(
  name: string,
  options: {
    status?: 'stable' | 'warn' | 'bad';
    noData?: boolean;
    revenue?: number;
  } = {},
): ClientHealthItem {
  const summary = {
    clientId: name.toLowerCase(),
    currency: 'USD',
    mixedCurrency: false,
    isMock: false,
    hasShopify: true,
    hasMeta: true,
    lastDataAt: null,
    totals: { revenue: options.revenue ?? 0 },
    previousTotals: { revenue: 0 },
  } as ClientOverviewSummary;

  return {
    client: { id: name.toLowerCase(), name, reportingTimezone: 'UTC' },
    summary,
    health: {
      status: options.status ?? 'stable',
      reasons: [],
      breaches: { mer: false, cpa: false, merDrop: false },
      merChangePct: null,
      noData: options.noData ?? false,
    },
  };
}

function integration(overrides: Partial<Integration>): Integration {
  return {
    id: 'int-1',
    clientId: 'client',
    platform: 'shopify',
    sourceAccountId: 'account',
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
    ...overrides,
  };
}

const items = [
  item('Alpha Brand', { status: 'stable', revenue: 4000 }),
  item('Beta Apparel', { status: 'bad', revenue: 2500 }),
  item('Gamma Silent', { status: 'stable', noData: true }),
  item('Delta Goods', { status: 'warn', revenue: 1000 }),
];

describe('parseStatusFilter', () => {
  it('accepts the canonical values and falls back to all', () => {
    expect(parseStatusFilter('attention')).toBe('attention');
    expect(parseStatusFilter('on-track')).toBe('on-track');
    expect(parseStatusFilter('no-data')).toBe('no-data');
    expect(parseStatusFilter('nonsense')).toBe('all');
    expect(parseStatusFilter(null)).toBe('all');
  });
});

describe('countStatusFilters', () => {
  it('counts every bucket and keeps no-data out of the statuses', () => {
    expect(countStatusFilters(items)).toEqual({
      all: 4,
      attention: 1,
      warning: 1,
      'on-track': 1,
      'no-data': 1,
    });
  });
});

describe('filterClientRows', () => {
  it('matches names case-insensitively', () => {
    expect(filterClientRows(items, 'BETA', 'all').map((entry) => entry.client.name)).toEqual([
      'Beta Apparel',
    ]);
  });

  it('ignores surrounding whitespace and shows everything for an empty query', () => {
    expect(filterClientRows(items, '   ', 'all')).toHaveLength(4);
    expect(filterClientRows(items, '  delta  ', 'all')).toHaveLength(1);
  });

  it('filters by health status and never returns no-data rows as on track', () => {
    expect(filterClientRows(items, '', 'attention').map((entry) => entry.client.name)).toEqual([
      'Beta Apparel',
    ]);
    expect(filterClientRows(items, '', 'warning').map((entry) => entry.client.name)).toEqual([
      'Delta Goods',
    ]);
    expect(filterClientRows(items, '', 'on-track').map((entry) => entry.client.name)).toEqual([
      'Alpha Brand',
    ]);
    expect(filterClientRows(items, '', 'no-data').map((entry) => entry.client.name)).toEqual([
      'Gamma Silent',
    ]);
  });

  it('combines search and status', () => {
    expect(filterClientRows(items, 'alpha', 'attention')).toHaveLength(0);
  });
});

describe('sortClientRows', () => {
  it('puts needs attention first, then revenue, and no-data rows last', () => {
    expect(sortClientRows(items, 'attention-first').map((entry) => entry.client.name)).toEqual([
      'Beta Apparel',
      'Delta Goods',
      'Alpha Brand',
      'Gamma Silent',
    ]);
  });

  it('reverses the severity order but keeps no-data rows last', () => {
    expect(sortClientRows(items, 'stable-first').map((entry) => entry.client.name)).toEqual([
      'Alpha Brand',
      'Delta Goods',
      'Beta Apparel',
      'Gamma Silent',
    ]);
  });
});

describe('bestConnection', () => {
  it('returns null when the client has no integration for the platform', () => {
    expect(bestConnection([], 'shopify')).toBeNull();
    expect(bestConnection([integration({ platform: 'meta_ads' })], 'shopify')).toBeNull();
  });

  it('prefers a connected connection, then an enabled one', () => {
    const broken = integration({ id: 'broken', connectionStatus: 'not_registered' });
    const disabled = integration({ id: 'disabled', connectionStatus: 'disabled', enabled: false });
    const connected = integration({ id: 'connected' });

    expect(bestConnection([broken, disabled, connected], 'shopify')?.id).toBe('connected');
    expect(bestConnection([disabled, broken], 'shopify')?.id).toBe('broken');
  });
});
