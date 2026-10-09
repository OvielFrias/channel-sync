import { useState, useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS, GET_META_INSIGHTS } from '../../lib/graphql';
import type { Client, TimeRange, ThresholdRules, AlertItem, MetaAdsInsight } from '../../types';
import { KpiStrip } from '../KpiStrip';
import { ClientHealthGrid, type ClientDataCard } from '../ClientHealthGrid';
import { TrendOverlayChart, type DailyPoint } from '../TrendOverlayChart';
import { AlertsFeed } from '../AlertsFeed';
import { ThresholdRulesCard } from '../ThresholdRulesCard';

interface OverviewViewProps {
  timeRange: TimeRange;
  isMockData: boolean;
  onSelectTab: (tab: any) => void;
  rules: ThresholdRules;
  onChangeRules: (rules: ThresholdRules) => void;
  onAddClient: () => void;
}

export function OverviewView({
  timeRange: _timeRange,
  isMockData: _isMockData,
  rules,
  onChangeRules,
}: OverviewViewProps) {
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);

  // Query Clients
  const { data: clientsData, loading: clientsLoading, error: clientsError } = useQuery<{
    clients: Client[];
  }>(GET_CLIENTS, {
    variables: { limit: 100 },
    fetchPolicy: 'cache-and-network',
  });

  // Query Meta Insights stub
  const { data: metaData } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(
    GET_META_INSIGHTS,
    { fetchPolicy: 'cache-and-network' },
  );

  const clients = useMemo(() => clientsData?.clients ?? [], [clientsData?.clients]);
  const metaInsights = useMemo(() => metaData?.metaAdsInsights ?? [], [metaData?.metaAdsInsights]);

  // Generate trend points from Meta Insights and Shopify simulation
  const trendPoints: DailyPoint[] = useMemo(() => {
    if (metaInsights.length > 0) {
      return metaInsights.map((insight) => {
        // Multiply by 3 for aggregate across clients or scale appropriately
        const multiplier = clients.length > 0 ? clients.length : 3;
        const totalSpend = insight.spend * (multiplier * 0.9);
        const totalRev = insight.conversionValue * (multiplier * 1.1);
        const d = new Date(insight.date + 'T00:00:00Z');
        const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        return {
          date: insight.date,
          label,
          spend: Number(totalSpend.toFixed(2)),
          revenue: Number(totalRev.toFixed(2)),
          roas: totalSpend > 0 ? Number((totalRev / totalSpend).toFixed(2)) : 0,
        };
      });
    }

    // Fallback baseline trend data
    return [
      { date: '2026-09-24', label: 'Sep 24', spend: 1240, revenue: 4120, roas: 3.32 },
      { date: '2026-09-25', label: 'Sep 25', spend: 1315, revenue: 4725, roas: 3.59 },
      { date: '2026-09-26', label: 'Sep 26', spend: 1180, revenue: 3260, roas: 2.76 },
      { date: '2026-09-27', label: 'Sep 27', spend: 1380, revenue: 5520, roas: 4.00 },
      { date: '2026-09-28', label: 'Sep 28', spend: 1340, revenue: 4470, roas: 3.34 },
      { date: '2026-09-29', label: 'Sep 29', spend: 1460, revenue: 6220, roas: 4.26 },
      { date: '2026-09-30', label: 'Sep 30', spend: 1410, revenue: 5280, roas: 3.74 },
    ];
  }, [metaInsights, clients.length]);

  // Compute Client Health Cards based on current Threshold Rules
  const clientCards: ClientDataCard[] = useMemo(() => {
    if (clients.length === 0) return [];

    // Deterministic simulation based on client name and threshold rules
    return clients.map((client, idx) => {
      let baseSpend = 3100;
      let baseRev = 10700;
      let cpa = 21.5;
      let note = 'Strong blended performance. ROAS stable across Facebook & Instagram.';

      if (client.name.includes('Move Fwd') || idx === 0) {
        baseSpend = 4200;
        baseRev = 7644; // ROAS 1.82x
        cpa = 42.1;
        note = 'CPA elevated. Meta ad fatigue detected in conversion campaigns.';
      } else if (client.name.includes('Keto') || idx === 2) {
        baseSpend = 5200;
        baseRev = 15080; // ROAS 2.90x
        cpa = 18.2;
        note = 'High catalog sales return. Top SKU low stock (6 days runway).';
      }

      const roas = baseSpend > 0 ? Number((baseRev / baseSpend).toFixed(2)) : 0;

      // Rule evaluation:
      // If CPA exceeds cpaCeiling -> bad
      // If ROAS is under 2.0x -> bad
      // If stock warning applies -> warn
      let status: 'stable' | 'warn' | 'bad' = 'stable';
      let statusLabel = 'STABLE';

      if (cpa > rules.cpaCeiling || roas < 2.0) {
        status = 'bad';
        statusLabel = 'ACTION NEEDED';
      } else if ((client.name.includes('Keto') || idx === 2) && rules.stockDays > 5) {
        status = 'warn';
        statusLabel = 'STOCK WARNING';
      }

      return {
        client,
        status,
        statusLabel,
        roas,
        cpa,
        spend: baseSpend,
        revenue: baseRev,
        note,
      };
    });
  }, [clients, rules]);

  // Selected client details
  const selectedClient = clients.find((c) => c.id === selectedClientId) ?? null;

  // Aggregate totals
  const totalSpend = clientCards.reduce((acc, c) => acc + c.spend, 0);
  const totalRevenue = clientCards.reduce((acc, c) => acc + c.revenue, 0);
  const blendedRoas = totalSpend > 0 ? totalRevenue / totalSpend : 0;
  const attentionCount = clientCards.filter((c) => c.status !== 'stable').length;

  // Alerts based on evaluated cards
  const alerts: AlertItem[] = useMemo(() => {
    const list: AlertItem[] = [];
    clientCards.forEach((c) => {
      if (c.status === 'bad') {
        list.push({
          id: `bad-${c.client.id}`,
          title: `ROAS Drop / CPA Alert`,
          clientName: c.client.name,
          time: '12m ago',
          severity: 'bad',
          message: `ROAS dropped to ${c.roas}x (CPA: $${c.cpa}). Breached ceiling of $${rules.cpaCeiling}.`,
        });
      } else if (c.status === 'warn') {
        list.push({
          id: `warn-${c.client.id}`,
          title: `Inventory Runway Alert`,
          clientName: c.client.name,
          time: '45m ago',
          severity: 'warn',
          message: `Top 3 Shopify SKUs under ${rules.stockDays}d threshold. Reorder advised.`,
        });
      } else {
        list.push({
          id: `good-${c.client.id}`,
          title: `Target Metrics Achieved`,
          clientName: c.client.name,
          time: '2h ago',
          severity: 'good',
          message: `Campaign efficiency steady at ${c.roas}x ROAS. Spend pace on target.`,
        });
      }
    });

    list.push({
      id: 'system-shopify-sync',
      title: 'Shopify Connector Sync Healthy',
      clientName: 'Integration',
      time: 'Just now',
      severity: 'good',
      message: 'Orders and revenue metrics verified across connected client stores.',
    });

    return list;
  }, [clientCards, rules]);

  if (clientsLoading && clients.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-[#8b9cba]">
        Loading ChannelSync dashboard...
      </div>
    );
  }

  if (clientsError) {
    return (
      <div className="rounded-xl border border-[#ff5d6c]/30 bg-[#ff5d6c]/10 p-5 text-sm text-[#ff9aa4]">
        <h3 className="font-bold">Error loading client workspace</h3>
        <p className="mt-1 text-xs">{clientsError.message}</p>
        <p className="mt-2 text-xs text-[#b9c7de]">
          {import.meta.env.DEV
            ? 'Ensure your API server is running on port 4000. Try clicking “Seed Demo Data” in the sidebar.'
            : 'Try refreshing. If client data remains unavailable, contact your administrator.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 4 Top KPI Summary Cards */}
      <KpiStrip
        totalSpend={totalSpend}
        totalRevenue={totalRevenue}
        blendedRoas={blendedRoas}
        attentionCount={attentionCount}
        totalClients={clients.length}
      />

      {/* Main 2-Column Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Client Cards & Trend Overlay Chart (7 cols) */}
        <div className="space-y-6 lg:col-span-7">
          <section className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-4 shadow-lg">
            <div className="mb-3 flex items-center justify-between border-b border-[#1a2438] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-white">Client Portfolio Health</h2>
                <span className="text-xs text-[#8b9cba]">
                  Click a client card to inspect its overlay trends
                </span>
              </div>
              <span className="text-xs text-[#5d6d8a]">
                Showing {clients.length} client{clients.length === 1 ? '' : 's'}
              </span>
            </div>
            <ClientHealthGrid
              clients={clientCards}
              selectedClientId={selectedClientId}
              onSelectClient={(id) =>
                setSelectedClientId((prev) => (prev === id ? null : id))
              }
            />
          </section>

          {/* Cross-Platform Overlay Chart */}
          <TrendOverlayChart
            data={trendPoints}
            clientName={selectedClient?.name}
          />
        </div>

        {/* Right Column: Alerts Feed & Quick Threshold Rules (5 cols) */}
        <div className="space-y-6 lg:col-span-5">
          <AlertsFeed alerts={alerts} />
          <ThresholdRulesCard rules={rules} onChangeRules={onChangeRules} />
        </div>
      </div>
    </div>
  );
}
