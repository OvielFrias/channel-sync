import { useEffect, useMemo, useState } from 'react';
import { useApolloClient, useQuery } from '@apollo/client/react';
import { GET_CLIENTS, GET_CLIENT_TRENDS } from '../../lib/graphql';
import { money, rangeDates, ratioText } from '../../lib/dateRange';
import type { Client, TimeRange, ThresholdRules, AlertItem, TrendSeries } from '../../types';
import { KpiStrip } from '../KpiStrip';
import { ClientHealthGrid, type ClientDataCard } from '../ClientHealthGrid';
import { TrendOverlayChart, type DailyPoint } from '../TrendOverlayChart';
import { AlertsFeed } from '../AlertsFeed';
import { ThresholdRulesCard } from '../ThresholdRulesCard';
import { NoTrendData } from '../NoTrendData';

interface OverviewViewProps {
  timeRange: TimeRange;
  onSelectTab: (tab: any) => void;
  rules: ThresholdRules;
  onChangeRules: (rules: ThresholdRules) => void;
  onAddClient: () => void;
}

type TrendsResult = { clientTrends: TrendSeries[] };
const ROAS_FLOOR = 2.0;

export function OverviewView({ timeRange, rules, onChangeRules }: OverviewViewProps) {
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const range = useMemo(() => rangeDates(timeRange), [timeRange]);
  const rangeLabel = timeRange === 'ytd' ? 'YTD' : `Last ${timeRange}d`;
  const apollo = useApolloClient();

  const { data: clientsData, loading: clientsLoading, error: clientsError } = useQuery<{
    clients: Client[];
  }>(GET_CLIENTS, {
    variables: { limit: 100 },
    fetchPolicy: 'cache-and-network',
  });
  const clients = useMemo(() => clientsData?.clients ?? [], [clientsData?.clients]);

  // Overlay chart: the selected client, or every client the user can read.
  const { data: chartData } = useQuery<TrendsResult>(GET_CLIENT_TRENDS, {
    variables: { clientId: selectedClientId, ...range },
    fetchPolicy: 'cache-and-network',
  });
  const { data: allData } = useQuery<TrendsResult>(GET_CLIENT_TRENDS, {
    variables: { clientId: null, ...range },
    fetchPolicy: 'cache-and-network',
  });

  // Per-client totals for the cards: one clientTrends call per client.
  const [perClient, setPerClient] = useState<Record<string, TrendSeries[]>>({});
  useEffect(() => {
    let current = true;
    Promise.all(clients.map(async (client) => {
      const { data } = await apollo.query<TrendsResult>({
        query: GET_CLIENT_TRENDS, variables: { clientId: client.id, ...range }, fetchPolicy: 'network-only',
      });
      return [client.id, data?.clientTrends ?? []] as const;
    })).then((entries) => { if (current) setPerClient(Object.fromEntries(entries)); }, () => {});
    return () => { current = false; };
  }, [apollo, clients, range]);

  // Money is only combined within one currency: show the first series and say which others exist.
  const allSeries = allData?.clientTrends ?? [];
  const portfolio = allSeries[0];
  const otherCurrencies = allSeries.slice(1).map((s) => s.currency ?? 'no currency');
  const chartSeries = chartData?.clientTrends?.[0];

  const trendPoints: DailyPoint[] = useMemo(
    () => (chartSeries?.days ?? []).map((d) => ({
      date: d.day!,
      label: new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
      spend: d.metaSpend,
      revenue: d.shopifyNetSales,
      mer: d.mer,
    })),
    [chartSeries],
  );

  // Health is judged only on numbers that were actually synced; a client with none is flagged as such.
  const clientCards: ClientDataCard[] = useMemo(() => clients.map((client) => {
    const series = perClient[client.id] ?? [];
    const total = series[0]?.total;
    const extra = series.slice(1).map((s) => s.currency ?? 'no currency');
    if (!total) {
      return { client, status: 'warn', statusLabel: 'NO DATA', currency: null, roas: null, cpa: null,
        spend: null, revenue: null, note: 'No synced Meta or Shopify days in this range.' };
    }
    const breached = (total.cpa != null && total.cpa > rules.cpaCeiling) || (total.roas != null && total.roas < ROAS_FLOOR);
    return {
      client,
      status: breached ? 'bad' : 'stable',
      statusLabel: breached ? 'ACTION NEEDED' : 'STABLE',
      currency: series[0].currency,
      roas: total.roas,
      cpa: total.cpa,
      spend: total.metaSpend,
      revenue: total.shopifyNetSales,
      note: extra.length ? `Also reports in ${extra.join(', ')}; shown separately in Trends.` : '',
    };
  }), [clients, perClient, rules]);

  const selectedClient = clients.find((c) => c.id === selectedClientId) ?? null;
  const attentionCount = clientCards.filter((c) => c.status !== 'stable').length;

  const alerts: AlertItem[] = useMemo(() => clientCards.map((c) => {
    if (c.status === 'warn') {
      return { id: `nodata-${c.client.id}`, title: 'No synced data', clientName: c.client.name, time: rangeLabel,
        severity: 'warn', message: 'Link an account and run Sync to see this client\'s numbers.' };
    }
    if (c.status === 'bad') {
      return { id: `bad-${c.client.id}`, title: 'ROAS / CPA threshold breached', clientName: c.client.name, time: rangeLabel,
        severity: 'bad', message: `ROAS ${ratioText(c.roas)} (floor ${ROAS_FLOOR.toFixed(2)}x), CPA ${money(c.cpa, c.currency)} (ceiling ${rules.cpaCeiling}).` };
    }
    return { id: `good-${c.client.id}`, title: 'Within thresholds', clientName: c.client.name, time: rangeLabel,
      severity: 'good', message: `ROAS ${ratioText(c.roas)}, CPA ${money(c.cpa, c.currency)}.` };
  }), [clientCards, rules, rangeLabel]);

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
      <KpiStrip
        currency={portfolio?.currency ?? null}
        totalSpend={portfolio?.total.metaSpend ?? null}
        totalRevenue={portfolio?.total.shopifyNetSales ?? null}
        blendedMer={portfolio?.total.mer ?? null}
        attentionCount={attentionCount}
        totalClients={clients.length}
      />
      {otherCurrencies.length > 0 && (
        <p className="-mt-4 text-xs text-[#ffd08a]">
          Totals above are {portfolio?.currency ?? 'no currency'} only. Clients also report in {otherCurrencies.join(', ')};
          those are not added together. Use Trends to view each currency.
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <section className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-4 shadow-lg">
            <div className="mb-3 flex items-center justify-between border-b border-[#1a2438] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-white">Client Portfolio Health</h2>
                <span className="text-xs text-[#8b9cba]">
                  {rangeLabel} · click a client card to inspect its overlay trends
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

          {chartSeries ? (
            <TrendOverlayChart data={trendPoints} currency={chartSeries.currency} clientName={selectedClient?.name} />
          ) : (
            <NoTrendData scope={selectedClient?.name ?? 'your clients'} />
          )}
        </div>

        <div className="space-y-6 lg:col-span-5">
          <AlertsFeed alerts={alerts} />
          <ThresholdRulesCard rules={rules} onChangeRules={onChangeRules} />
        </div>
      </div>
    </div>
  );
}
