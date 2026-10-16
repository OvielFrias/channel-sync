import { useState, useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS, GET_CLIENT_TRENDS } from '../../lib/graphql';
import { money, rangeDates, ratioText } from '../../lib/dateRange';
import type { Client, TimeRange, TrendSeries } from '../../types';
import { NoTrendData } from '../NoTrendData';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Bar,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';

interface TrendsViewProps {
  timeRange: TimeRange;
}

const PRIMARY = {
  shopifyNetSales: 'Shopify Net Sales',
  metaConversionValue: 'Meta Conversion Value',
  mer: 'MER (net sales / spend)',
} as const;
const SECONDARY = {
  metaSpend: 'Meta Ad Spend',
  metaLinkClicks: 'Meta Link Clicks',
  cpa: 'Meta CPA',
} as const;

const selectClass =
  'mt-1 rounded-lg border border-[#23304a] bg-[#0c1120] px-3 py-1.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none';
const labelClass = 'block text-[10.5px] font-bold uppercase tracking-wider text-[#8b9cba]';

export function TrendsView({ timeRange }: TrendsViewProps) {
  const [selectedClientId, setSelectedClientId] = useState<string>('all');
  const [currency, setCurrency] = useState<string | null>(null);
  const [primaryMetric, setPrimaryMetric] = useState<keyof typeof PRIMARY>('shopifyNetSales');
  const [secondaryMetric, setSecondaryMetric] = useState<keyof typeof SECONDARY>('metaSpend');

  const { data: clientsData } = useQuery<{ clients: Client[] }>(GET_CLIENTS, { variables: { limit: 100 } });
  const { data, loading, error } = useQuery<{ clientTrends: TrendSeries[] }>(GET_CLIENT_TRENDS, {
    variables: { clientId: selectedClientId === 'all' ? null : selectedClientId, ...rangeDates(timeRange) },
    fetchPolicy: 'cache-and-network',
  });

  const clients = clientsData?.clients ?? [];
  const allSeries = data?.clientTrends ?? [];
  // Each currency is its own series; money is never added across currencies.
  const series = allSeries.find((s) => s.currency === currency) ?? allSeries[0];
  const total = series?.total;

  const chartData = useMemo(
    () => (series?.days ?? []).map((d) => ({
      ...d,
      label: new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    })),
    [series],
  );
  const scope = selectedClientId === 'all' ? 'your clients' : clients.find((c) => c.id === selectedClientId)?.name ?? 'this client';

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-4 shadow-md">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className={labelClass}>Select Client Scope</label>
            <select value={selectedClientId} onChange={(e) => setSelectedClientId(e.target.value)} className={selectClass}>
              <option value="all">All Clients (Blended Total)</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {allSeries.length > 1 && (
            <div>
              <label className={labelClass}>Currency</label>
              <select
                value={series?.currency ?? ''}
                onChange={(e) => setCurrency(e.target.value || null)}
                className={selectClass}
              >
                {allSeries.map((s) => (
                  <option key={s.currency ?? ''} value={s.currency ?? ''}>
                    {s.currency ?? 'No currency'}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className={labelClass}>Primary Metric</label>
            <select
              value={primaryMetric}
              onChange={(e) => setPrimaryMetric(e.target.value as keyof typeof PRIMARY)}
              className={selectClass}
            >
              {Object.entries(PRIMARY).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className={labelClass}>Secondary Metric</label>
            <select
              value={secondaryMetric}
              onChange={(e) => setSecondaryMetric(e.target.value as keyof typeof SECONDARY)}
              className={selectClass}
            >
              {Object.entries(SECONDARY).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Summary Chips */}
        {total && (
          <div className="flex items-center gap-4 text-xs">
            <div>
              <span className="text-[#8b9cba]">Total Spend: </span>
              <strong className="text-white">{money(total.metaSpend, series.currency)}</strong>
            </div>
            <div>
              <span className="text-[#8b9cba]">Net Sales: </span>
              <strong className="text-[#7ff0bd]">{money(total.shopifyNetSales, series.currency)}</strong>
            </div>
            <div>
              <span className="text-[#8b9cba]">ROAS: </span>
              <strong className="text-[#ffd08a]">{ratioText(total.roas)}</strong>
            </div>
            <div>
              <span className="text-[#8b9cba]">MER: </span>
              <strong className="text-[#ffd08a]">{ratioText(total.mer)}</strong>
            </div>
          </div>
        )}
      </div>

      {error ? (
        <div className="rounded-xl border border-[#ff5d6c]/30 bg-[#ff5d6c]/10 p-5 text-sm text-[#ff9aa4]">{error.message}</div>
      ) : !series ? (
        loading ? (
          <div className="flex h-40 items-center justify-center text-sm text-[#8b9cba]">Loading trends...</div>
        ) : (
          <NoTrendData scope={scope} />
        )
      ) : (
        <>
          {/* Main Chart */}
          <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
            <h2 className="mb-4 text-sm font-semibold text-white">
              Historical Cross-Platform Timeline Analysis {series.currency ? `(${series.currency})` : ''}
            </h2>

            <div className="h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }} barCategoryGap="20%">
                  <defs>
                    <linearGradient id="trendRevGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2fd48a" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#2fd48a" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1f2a40" vertical={false} />
                  <XAxis dataKey="label" stroke="#5d6d8a" tick={{ fill: '#8b9cba', fontSize: 11 }} />
                  <YAxis yAxisId="left" stroke="#5d6d8a" tick={{ fill: '#8b9cba', fontSize: 11 }} />
                  <YAxis yAxisId="right" orientation="right" stroke="#5d6d8a" tick={{ fill: '#8b9cba', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#0f1524', borderColor: '#23304a', borderRadius: '8px', fontSize: '12px' }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />

                  <Area
                    yAxisId={primaryMetric === 'mer' ? 'right' : 'left'}
                    type="monotone"
                    dataKey={primaryMetric}
                    name={PRIMARY[primaryMetric]}
                    stroke="#2fd48a"
                    strokeWidth={2}
                    fill="url(#trendRevGrad)"
                  />
                  <Bar
                    yAxisId="left"
                    dataKey={secondaryMetric}
                    name={SECONDARY[secondaryMetric]}
                    fill="#4f8cff"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={56}
                  />
                  <Line yAxisId="right" type="monotone" dataKey="roas" name="Meta ROAS (x)" stroke="#ffd08a" strokeWidth={2} dot={{ r: 3 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Tabular Data View */}
          <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
            <h3 className="mb-3 text-sm font-semibold text-white">Granular Daily Observations</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#23304a] text-[#8b9cba]">
                  <tr>
                    <th className="py-2.5 font-medium">Date</th>
                    <th className="py-2.5 text-right font-medium">Meta Spend</th>
                    <th className="py-2.5 text-right font-medium">Shopify Net Sales</th>
                    <th className="py-2.5 text-right font-medium">Orders</th>
                    <th className="py-2.5 text-right font-medium">ROAS</th>
                    <th className="py-2.5 text-right font-medium">MER</th>
                    <th className="py-2.5 text-right font-medium">CPA</th>
                    <th className="py-2.5 text-right font-medium">Link Clicks</th>
                    <th className="py-2.5 text-right font-medium">Conversions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2438]">
                  {series.days.map((d) => (
                    <tr key={d.day} className="hover:bg-[#151d2e]/50">
                      <td className="py-2 font-medium text-white">{d.day}</td>
                      <td className="py-2 text-right tabular-nums text-[#8b9cba]">{money(d.metaSpend, series.currency)}</td>
                      <td className="py-2 text-right font-semibold tabular-nums text-[#7ff0bd]">{money(d.shopifyNetSales, series.currency)}</td>
                      <td className="py-2 text-right tabular-nums text-[#8b9cba]">{d.shopifyOrders ?? '—'}</td>
                      <td className="py-2 text-right font-bold tabular-nums text-[#ffd08a]">{ratioText(d.roas)}</td>
                      <td className="py-2 text-right tabular-nums text-[#ffd08a]">{ratioText(d.mer)}</td>
                      <td className="py-2 text-right tabular-nums text-white">{money(d.cpa, series.currency)}</td>
                      <td className="py-2 text-right tabular-nums text-[#8b9cba]">{d.metaLinkClicks?.toLocaleString() ?? '—'}</td>
                      <td className="py-2 text-right tabular-nums text-[#8b9cba]">{d.metaConversions ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
