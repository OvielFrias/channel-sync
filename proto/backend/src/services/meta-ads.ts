export interface MetaAdsInsight {
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number;
  roas: number;
  cpa: number;
  isMock: boolean;
}

type RawMetaAdsInsight = Omit<MetaAdsInsight, 'roas' | 'cpa' | 'isMock'>;

// Synthetic daily account totals for the Sprint 1 connector stub. Keep this
// provider boundary in place so a Graph API client can replace the fixture.
const mockInsights: RawMetaAdsInsight[] = [
  { date: '2026-09-24', spend: 412.5, impressions: 18420, clicks: 531, conversions: 18, conversionValue: 1320 },
  { date: '2026-09-25', spend: 438.2, impressions: 19210, clicks: 566, conversions: 21, conversionValue: 1575 },
  { date: '2026-09-26', spend: 395.75, impressions: 17680, clicks: 498, conversions: 16, conversionValue: 1088 },
  { date: '2026-09-27', spend: 461.1, impressions: 20540, clicks: 617, conversions: 23, conversionValue: 1840 },
  { date: '2026-09-28', spend: 447.6, impressions: 19870, clicks: 589, conversions: 20, conversionValue: 1490 },
  { date: '2026-09-29', spend: 489.3, impressions: 21340, clicks: 648, conversions: 25, conversionValue: 2075 },
  { date: '2026-09-30', spend: 472.8, impressions: 20890, clicks: 631, conversions: 22, conversionValue: 1760 },
];

export async function getMetaAdsInsights(): Promise<MetaAdsInsight[]> {
  return mockInsights.map((insight) => ({
    ...insight,
    roas: insight.spend === 0 ? 0 : insight.conversionValue / insight.spend,
    cpa: insight.conversions === 0 ? 0 : insight.spend / insight.conversions,
    isMock: true,
  }));
}
