import { describe, expect, it } from 'vitest';
import {
  alertSeverity,
  isStockAlert,
  mergeAlerts,
  stockAlertItems,
  stockAlertsByClient,
  stockWarning,
  thresholdProblem,
} from './stock-alerts';
import type { AlertItem, Notification } from '@/types';

function makeStockAlert(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'alert-1',
    clientId: 'c1',
    clientName: 'Alpha Brand',
    severity: 'WARNING',
    title: 'Low stock: Field Jacket — Size 101',
    message: '2 left, below the 5-unit threshold',
    metricType: 'inventory',
    metricKey: 'stock_units',
    subjectKey: 'gid://shopify/ProductVariant/101',
    currentValue: '2',
    thresholdValue: '5',
    valueScale: 0,
    thresholdOperator: 'lt',
    sourceAt: '2026-10-28T02:00:00.000Z',
    createdAt: '2026-10-28T02:00:00.000Z',
    resolvedAt: null,
    ...overrides,
  };
}

const ruleAlert = (overrides: Partial<AlertItem> = {}): AlertItem => ({
  id: 'mer:c1:1.68:2.0',
  clientId: 'c1',
  clientName: 'Alpha Brand',
  title: 'MER below floor',
  message: '1.68x vs 2.0x floor',
  severity: 'bad',
  lastDataAt: '2026-10-27T09:00:00Z',
  ...overrides,
});

describe('stock alerts', () => {
  it('recognizes a persisted stock alert by its metric type', () => {
    expect(isStockAlert(makeStockAlert())).toBe(true);
    expect(isStockAlert({ metricType: 'ad_spend' })).toBe(false);
  });

  it('shows a CRITICAL alert as bad and everything else as warn', () => {
    expect(alertSeverity('CRITICAL')).toBe('bad');
    expect(alertSeverity('WARNING')).toBe('warn');
    expect(alertSeverity('INFO')).toBe('warn');
  });

  it('ignores resolved alerts when grouping by client', () => {
    const open = makeStockAlert();
    const resolved = makeStockAlert({ id: 'alert-2', resolvedAt: '2026-10-28T03:00:00.000Z' });

    const grouped = stockAlertsByClient([open, resolved]);

    expect([...grouped.keys()]).toEqual(['c1']);
    expect(grouped.get('c1')).toEqual([open]);
    expect(stockAlertsByClient(undefined).size).toBe(0);
  });

  it('summarizes one alert by its title and several by their count', () => {
    const one = makeStockAlert();
    expect(stockWarning([one])).toBe('Low stock: Field Jacket — Size 101');

    const two = [one, makeStockAlert({ id: 'alert-2', subjectKey: 'variant-2' })];
    expect(stockWarning(two)).toBe('2 products below their stock thresholds');

    expect(stockWarning([makeStockAlert({ resolvedAt: '2026-10-28T03:00:00.000Z' })])).toBeNull();
    expect(stockWarning([])).toBeNull();
    expect(stockWarning(undefined)).toBeNull();
  });

  it('turns each open alert into one feed item keyed by its persisted id', () => {
    expect(stockAlertItems([makeStockAlert()])).toEqual([
      {
        // The persisted id, not a value hash: the same crossing never re-notifies on a re-render.
        id: 'stock:alert-1',
        clientId: 'c1',
        clientName: 'Alpha Brand',
        title: 'Low stock: Field Jacket — Size 101',
        message: '2 left, below the 5-unit threshold',
        severity: 'warn',
        lastDataAt: '2026-10-28T02:00:00.000Z',
      },
    ]);
    expect(stockAlertItems([])).toEqual([]);
  });

  it('merges rule breaches and stock alerts, bad first then by client name', () => {
    const merged = mergeAlerts(
      [ruleAlert({ id: 'mer:c2', clientId: 'c2', clientName: 'Beta Apparel' })],
      [
        makeStockAlert({ id: 'alert-c1', clientId: 'c1', clientName: 'Alpha Brand' }),
        makeStockAlert({
          id: 'alert-c3', clientId: 'c3', clientName: 'Zeta Store',
          severity: 'CRITICAL', title: 'Low stock: Cap — One Size',
        }),
      ],
    );

    expect(merged.map((alert) => [alert.severity, alert.clientName])).toEqual([
      ['bad', 'Beta Apparel'],
      ['bad', 'Zeta Store'],
      ['warn', 'Alpha Brand'],
    ]);
    // Every rule breach is kept: merging adds stock alerts, it never replaces them.
    expect(merged).toHaveLength(3);
  });
});

// Regression: the typed threshold accepted "1e6" and "0x10" because it validated Number(value),
// so a field showing one thing could save another. Only plain decimal digits are a unit count.
describe('thresholdProblem', () => {
  it('accepts only plain whole numbers from 0 to 1,000,000', () => {
    for (const value of ['0', '1', ' 42 ', '999', '1000000']) expect(thresholdProblem(value)).toBeNull();
    for (const value of ['', '   ', '1.5', '-1', '1000001', '1e6', '0x10', '1,000', 'NaN', 'Infinity', '١٢٣', '0.0']) {
      expect(thresholdProblem(value)).toBe('Use a whole number of units from 0 to 1,000,000.');
    }
  });
});
