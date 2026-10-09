import { useState, useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS, GET_META_INSIGHTS } from '../../lib/graphql';
import type { Client, MetaAdsInsight, TimeRange } from '../../types';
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

export function TrendsView({ timeRange: _timeRange }: TrendsViewProps) {
  const [selectedClientId, setSelectedClientId] = useState<string>('all');
  const [primaryMetric, setPrimaryMetric] = useState<'revenue' | 'conversionValue' | 'roas'>('revenue');
  const [secondaryMetric, setSecondaryMetric] = useState<'spend' | 'clicks' | 'cpa'>('spend');

  const { data: clientsData } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { limit: 100 },
  });
  const { data: metaData } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(GET_META_INSIGHTS);

  const clients = useMemo(() => clientsData?.clients ?? [], [clientsData?.clients]);
  const metaInsights = useMemo(() => metaData?.metaAdsInsights ?? [], [metaData?.metaAdsInsights]);

  // Generate multi-day trends
  const trendData = useMemo(() => {
    if (metaInsights.length === 0) return [];

    return metaInsights.map((d) => {
      const dt = new Date(d.date + 'T00:00:00Z');
      const label = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

      // Simulated client multiplier or specific client
      let multiplier = selectedClientId === 'all' ? 3 : 1;
      if (selectedClientId && selectedClientId !== 'all') {
        const idx = clients.findIndex((c) => c.id === selectedClientId);
        multiplier = idx === 1 ? 0.8 : idx === 2 ? 1.4 : 1.0;
      }

      const spend = Number((d.spend * multiplier).toFixed(2));
      const revenue = Number((d.conversionValue * 1.15 * multiplier).toFixed(2));
      const roas = spend > 0 ? Number((revenue / spend).toFixed(2)) : 0;
      const cpa = d.conversions > 0 ? Number((spend / (d.conversions * multiplier)).toFixed(2)) : 0;

      return {
        date: d.date,
        label,
        spend,
        revenue,
        conversionValue: Number((d.conversionValue * multiplier).toFixed(2)),
        clicks: Math.round(d.clicks * multiplier),
        impressions: Math.round(d.impressions * multiplier),
        conversions: Number((d.conversions * multiplier).toFixed(1)),
        roas,
        cpa,
      };
    });
  }, [metaInsights, selectedClientId, clients]);

  // Aggregate summary
  const totals = useMemo(() => {
    const totalSpend = trendData.reduce((acc, d) => acc + d.spend, 0);
    const totalRev = trendData.reduce((acc, d) => acc + d.revenue, 0);
    const avgRoas = totalSpend > 0 ? totalRev / totalSpend : 0;
    const totalConversions = trendData.reduce((acc, d) => acc + d.conversions, 0);
    const avgCpa = totalConversions > 0 ? totalSpend / totalConversions : 0;
    return { totalSpend, totalRev, avgRoas, totalConversions, avgCpa };
  }, [trendData]);

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-4 shadow-md">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[10.5px] font-bold uppercase tracking-wider text-[#8b9cba]">
              Select Client Scope
            </label>
            <select
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
              className="mt-1 rounded-lg border border-[#23304a] bg-[#0c1120] px-3 py-1.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            >
              <option value="all">All Clients (Blended Total)</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10.5px] font-bold uppercase tracking-wider text-[#8b9cba]">
              Primary Metric
            </label>
            <select
              value={primaryMetric}
              onChange={(e) => setPrimaryMetric(e.target.value as any)}
              className="mt-1 rounded-lg border border-[#23304a] bg-[#0c1120] px-3 py-1.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            >
              <option value="revenue">Shopify Revenue ($)</option>
              <option value="conversionValue">Meta Conversion Value ($)</option>
              <option value="roas">Blended ROAS (x)</option>
            </select>
          </div>

          <div>
            <label className="block text-[10.5px] font-bold uppercase tracking-wider text-[#8b9cba]">
              Secondary Metric
            </label>
            <select
              value={secondaryMetric}
              onChange={(e) => setSecondaryMetric(e.target.value as any)}
              className="mt-1 rounded-lg border border-[#23304a] bg-[#0c1120] px-3 py-1.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            >
              <option value="spend">Meta Ad Spend ($)</option>
              <option value="clicks">Ad Clicks</option>
              <option value="cpa">Cost Per Acquisition ($)</option>
            </select>
          </div>
        </div>

        {/* Summary Chips */}
        <div className="flex items-center gap-4 text-xs">
          <div>
            <span className="text-[#8b9cba]">Total Spend: </span>
            <strong className="text-white">${totals.totalSpend.toLocaleString()}</strong>
          </div>
          <div>
            <span className="text-[#8b9cba]">Total Revenue: </span>
            <strong className="text-[#7ff0bd]">${totals.totalRev.toLocaleString()}</strong>
          </div>
          <div>
            <span className="text-[#8b9cba]">Avg ROAS: </span>
            <strong className="text-[#ffd08a]">{totals.avgRoas.toFixed(2)}x</strong>
          </div>
        </div>
      </div>

      {/* Main Chart */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <h2 className="mb-4 text-sm font-semibold text-white">
          Historical Cross-Platform Timeline Analysis
        </h2>

        <div className="h-80 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={trendData}
              margin={{ top: 10, right: 20, left: 0, bottom: 0 }}
              barCategoryGap="20%"
            >
              <defs>
                <linearGradient id="trendRevGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#2fd48a" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#2fd48a" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2a40" vertical={false} />
              <XAxis dataKey="label" stroke="#5d6d8a" tick={{ fill: '#8b9cba', fontSize: 11 }} />
              <YAxis
                yAxisId="left"
                stroke="#5d6d8a"
                tick={{ fill: '#8b9cba', fontSize: 11 }}
                tickFormatter={(v) => (v >= 1000 ? `$${(v / 1000).toFixed(0)}k` : `$${v}`)}
              />
              <YAxis
                yAxisId="right"
                orientation="right"
                stroke="#5d6d8a"
                tick={{ fill: '#8b9cba', fontSize: 11 }}
              />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f1524', borderColor: '#23304a', borderRadius: '8px', fontSize: '12px' }}
              />
              <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />

              <Area
                yAxisId="left"
                type="monotone"
                dataKey={primaryMetric}
                name={primaryMetric.toUpperCase()}
                stroke="#2fd48a"
                strokeWidth={2}
                fill="url(#trendRevGrad)"
              />
              <Bar
                yAxisId="left"
                dataKey={secondaryMetric}
                name={secondaryMetric.toUpperCase()}
                fill="#4f8cff"
                radius={[4, 4, 0, 0]}
                maxBarSize={56}
              />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="roas"
                name="ROAS (x)"
                stroke="#ffd08a"
                strokeWidth={2}
                dot={{ r: 3 }}
              />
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
                <th className="py-2.5 text-right font-medium">Shopify Rev</th>
                <th className="py-2.5 text-right font-medium">ROAS</th>
                <th className="py-2.5 text-right font-medium">CPA</th>
                <th className="py-2.5 text-right font-medium">Clicks</th>
                <th className="py-2.5 text-right font-medium">Conversions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1a2438]">
              {trendData.map((d) => (
                <tr key={d.date} className="hover:bg-[#151d2e]/50">
                  <td className="py-2 font-medium text-white">{d.date}</td>
                  <td className="py-2 text-right tabular-nums text-[#8b9cba]">
                    ${d.spend.toFixed(2)}
                  </td>
                  <td className="py-2 text-right font-semibold tabular-nums text-[#7ff0bd]">
                    ${d.revenue.toFixed(2)}
                  </td>
                  <td className="py-2 text-right font-bold tabular-nums text-[#ffd08a]">
                    {d.roas}x
                  </td>
                  <td className="py-2 text-right tabular-nums text-white">
                    ${d.cpa.toFixed(2)}
                  </td>
                  <td className="py-2 text-right tabular-nums text-[#8b9cba]">
                    {d.clicks.toLocaleString()}
                  </td>
                  <td className="py-2 text-right tabular-nums text-[#8b9cba]">
                    {d.conversions}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
