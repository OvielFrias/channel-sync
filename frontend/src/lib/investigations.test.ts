import { describe, expect, it } from 'vitest';
import { buildInvestigation, buildInvestigationQueue, investigationHref, parseInvestigationFocus } from './investigations';
import { investigationItem, investigationRules as rules } from '@/test/investigation-fixtures';

describe('investigation queue', () => {
  const totals = investigationItem('base').summary.totals;
  it('ranks severity before spend and breaks equal-spend ties deterministically', () => {
    const bad = (id: string, spend: number) => investigationItem(id, { totals: { ...totals, spend, mer: 1 } });
    const warning = investigationItem('large-warning', { totals: { ...totals, spend: 100000, mer: 2.1 } });
    const data = investigationItem('data', { hasMeta: false });
    expect(buildInvestigationQueue([data, warning, bad('Z', 100), bad('B', 1000), bad('A', 1000)], rules)
      .map((entry) => entry.item.client.id)).toEqual(['A', 'B', 'Z', 'large-warning', 'data']);
  });

  it('never ranks different currencies by their raw spend', () => {
    const entry = (id: string, currency: string | null, spend: number, mixedCurrency = false) =>
      investigationItem(id, { currency, mixedCurrency, totals: { ...totals, mer: 1, spend } });
    expect(buildInvestigationQueue([
      entry('unknown', null, 100000), entry('USD', 'USD', 100000),
      entry('mixed', 'USD', 100000, true), entry('CAD', 'CAD', 100),
    ], rules).map((e) => e.item.client.id)).toEqual(['CAD', 'USD', 'mixed', 'unknown']);
  });

  it('groups all breaches into one client investigation and explains the threshold and comparison', () => {
    const item = investigationItem('client', { totals: { ...totals, mer: 1, blendedCpa: 45 } });
    const entries = buildInvestigationQueue([item], rules);
    expect(entries).toHaveLength(1);
    expect(entries[0].focus).toBe('cpa');
    expect(entries[0].evidence).toHaveLength(3);
    expect(entries[0].evidence.map((e) => e.text).join(' ')).toContain('3.00x → 1.00x vs previous period');
    expect(entries[0].evidence[0].text).toContain('2.00x floor');
    expect(entries[0].nextStep).toContain('spend and orders');
    expect(investigationHref(entries[0], '7d')).toBe('/clients/client?range=7d&tab=overview&investigate=cpa');
  });

  it('keeps missing and stale data visible even without a performance breach', () => {
    const missing = investigationItem('missing', { hasShopify: false, lastDataAt: null });
    const stale = investigationItem('stale', { lastDataAt: '2000-01-01' });
    const empty = investigationItem('empty', { totals: { ...totals, spend: 0, revenue: 0, mer: null } });
    const entries = buildInvestigationQueue([missing, stale, empty], rules);
    expect(entries).toHaveLength(3);
    expect(entries.every((e) => e.focus === 'data')).toBe(true);
    expect(buildInvestigation(missing, rules)?.cautions.join(' ')).toContain('Shopify data missing');
    expect(buildInvestigation(stale, rules)?.cautions.join(' ')).toContain('over 48 hours');
    expect(buildInvestigation(empty, rules)?.cautions.join(' ')).toContain('No spend or revenue');
  });

  it('flags mixed currencies, unknown times and sample data without making healthy samples actionable', () => {
    expect(buildInvestigation(investigationItem('healthy'), rules)).toBeNull();
    expect(buildInvestigation(investigationItem('sample', { isMock: true }), rules)).toBeNull();
    const entry = buildInvestigation(investigationItem('mixed', { mixedCurrency: true, lastDataAt: 'invalid', isMock: true }), rules);
    expect(entry?.cautions.join(' ')).toMatch(/time unavailable.*Mixed currencies.*Sample data/);
    expect(parseInvestigationFocus('cpa')).toBe('cpa');
    expect(parseInvestigationFocus('anything')).toBeNull();
  });
});
