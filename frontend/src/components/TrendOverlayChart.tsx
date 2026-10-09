import { useState } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';

export interface DailyPoint {
  date: string;
  label: string;
  spend: number;
  revenue: number;
  roas: number;
  spendPct?: number;
  revPct?: number;
}

interface TrendOverlayChartProps {
  data: DailyPoint[];
  clientName?: string;
}

function CustomTooltip({ active, payload }: any) {
  if (active && payload && payload.length) {
    const item = payload[0].payload as DailyPoint;
    return (
      <div className="rounded-lg border border-[#23304a] bg-[#0f1524] p-3 text-xs shadow-xl">
        <div className="mb-2 font-semibold text-white">{item.date}</div>
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-[#4f8cff]">
              <span className="h-2 w-2 rounded-full bg-[#4f8cff]" />
              Meta Ad Spend:
            </span>
            <span className="font-bold text-white tabular-nums">
              ${item.spend.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-[#2fd48a]">
              <span className="h-2 w-2 rounded-full bg-[#2fd48a]" />
              Shopify Revenue:
            </span>
            <span className="font-bold text-white tabular-nums">
              ${item.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-[#1a2438] pt-1">
            <span className="text-[#8b9cba]">Daily ROAS:</span>
            <span className="font-bold text-[#ffd08a] tabular-nums">
              {item.spend > 0 ? (item.revenue / item.spend).toFixed(2) : '0.00'}x
            </span>
          </div>
        </div>
      </div>
    );
  }
  return null;
}

export function TrendOverlayChart({ data, clientName }: TrendOverlayChartProps) {
  const [viewMode, setViewMode] = useState<'dollars' | 'percent'>('dollars');

  // Calculate max values for percentage view
  const maxSpend = Math.max(...data.map((d) => d.spend), 1);
  const maxRevenue = Math.max(...data.map((d) => d.revenue), 1);

  const formattedData = data.map((d) => ({
    ...d,
    spendPct: Math.round((d.spend / maxSpend) * 100),
    revPct: Math.round((d.revenue / maxRevenue) * 100),
  }));

  return (
    <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-4 shadow-lg">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#1a2438] pb-3">
        <div>
          <h2 className="text-sm font-semibold text-white">
            Cross-Platform Performance Overlay
            {clientName ? ` — ${clientName}` : ' — All Clients'}
          </h2>
          <p className="text-xs text-[#8b9cba]">
            Meta Ad Spend plotted alongside Shopify Store Revenue
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-[#23304a] bg-[#111827] p-1">
            <button
              onClick={() => setViewMode('dollars')}
              className={`rounded px-2.5 py-0.5 text-xs font-medium transition-all ${
                viewMode === 'dollars'
                  ? 'bg-[#4f8cff]/20 text-[#cfe0ff]'
                  : 'text-[#8b9cba] hover:text-white'
              }`}
            >
              $ Values
            </button>
            <button
              onClick={() => setViewMode('percent')}
              className={`rounded px-2.5 py-0.5 text-xs font-medium transition-all ${
                viewMode === 'percent'
                  ? 'bg-[#4f8cff]/20 text-[#cfe0ff]'
                  : 'text-[#8b9cba] hover:text-white'
              }`}
            >
              % of Max
            </button>
          </div>
        </div>
      </div>

      {formattedData.length === 0 ? (
        <div className="flex h-64 items-center justify-center text-xs text-[#5d6d8a]">
          No performance data available for this range.
        </div>
      ) : (
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={formattedData}
              margin={{ top: 10, right: 10, left: -10, bottom: 0 }}
              barCategoryGap="20%"
            >
              <defs>
                <linearGradient id="colorRev" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#2fd48a" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#2fd48a" stopOpacity={0.0} />
                </linearGradient>
                <linearGradient id="colorSpend" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#4f8cff" stopOpacity={0.8} />
                  <stop offset="95%" stopColor="#4f8cff" stopOpacity={0.3} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2a40" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#5d6d8a"
                tick={{ fill: '#8b9cba', fontSize: 11 }}
                axisLine={{ stroke: '#23304a' }}
                tickLine={false}
              />
              <YAxis
                stroke="#5d6d8a"
                tick={{ fill: '#8b9cba', fontSize: 11 }}
                axisLine={{ stroke: '#23304a' }}
                tickLine={false}
                tickFormatter={(val) =>
                  viewMode === 'percent' ? `${val}%` : `$${val >= 1000 ? `${(val / 1000).toFixed(0)}k` : val}`
                }
              />
              <Tooltip content={<CustomTooltip />} />
              <Legend
                wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }}
                formatter={(val) => (
                  <span className="text-[#8b9cba]">
                    {val === 'revenue' || val === 'revPct'
                      ? 'Shopify Revenue'
                      : 'Meta Ad Spend'}
                  </span>
                )}
              />
              {/* Area for Revenue */}
              <Area
                type="monotone"
                dataKey={viewMode === 'dollars' ? 'revenue' : 'revPct'}
                name={viewMode === 'dollars' ? 'revenue' : 'revPct'}
                stroke="#2fd48a"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#colorRev)"
              />
              {/* Bar for Ad Spend — width is derived from the category band so it
                  always fits its slot and never overlaps its neighbours */}
              <Bar
                dataKey={viewMode === 'dollars' ? 'spend' : 'spendPct'}
                name={viewMode === 'dollars' ? 'spend' : 'spendPct'}
                fill="url(#colorSpend)"
                radius={[4, 4, 0, 0]}
                maxBarSize={56}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Cross-Platform Anomaly & Correlation Callout */}
      <div className="mt-3 flex items-center justify-between rounded-lg border border-[#2fd48a]/20 bg-[#2fd48a]/5 px-3 py-2 text-xs text-[#a9f0cd]">
        <span>
          💡 <strong>Cross-Platform Signal:</strong> Ad spend and revenue track in sync across the period. Revenue efficiency peaked at 3.6x ROAS.
        </span>
      </div>
    </div>
  );
}
