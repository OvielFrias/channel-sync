import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_META_INSIGHTS, SYNC_META_INSIGHTS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { MetaAdsInsight } from '../../types';
import { IconMeta, IconSparkles, IconRefresh } from '../Icons';

export function MetaAdsView({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { isAdmin } = useAuth();
  const [showJson, setShowJson] = useState(false);
  const [selectedIntId, setSelectedIntId] = useState<string>('');
  const [syncStatus, setSyncStatus] = useState<string | null>(null);

  // Queries
  const { data, loading, error, refetch } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(
    GET_META_INSIGHTS,
    { fetchPolicy: 'network-only' },
  );

  const [syncMeta] = useMutation<{ syncMetaInsights: number }>(SYNC_META_INSIGHTS);

  const insights = data?.metaAdsInsights ?? [];

  // Calculate totals
  const totalSpend = insights.reduce((acc, r) => acc + r.spend, 0);
  const totalImpr = insights.reduce((acc, r) => acc + r.impressions, 0);
  const totalClicks = insights.reduce((acc, r) => acc + r.clicks, 0);
  const totalConv = insights.reduce((acc, r) => acc + r.conversions, 0);
  const totalVal = insights.reduce((acc, r) => acc + r.conversionValue, 0);
  const blendedRoas = totalSpend > 0 ? totalVal / totalSpend : 0;
  const avgCpa = totalConv > 0 ? totalSpend / totalConv : 0;

  const handleSync = async () => {
    if (!selectedIntId) {
      setSyncStatus('Please select a Meta integration first');
      return;
    }
    try {
      setSyncStatus('Syncing Meta insights into Metric table...');
      const res = await syncMeta({ variables: { integrationId: selectedIntId, isMock: true } });
      setSyncStatus(`Imported ${res.data?.syncMetaInsights ?? 0} metrics into database!`);
      setTimeout(() => setSyncStatus(null), 4000);
    } catch (err: any) {
      setSyncStatus(`Error: ${err.message}`);
    }
  };

  return (
    <div className="space-y-6">
      {isAdmin && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#1a2438] bg-[#111827] px-4 py-3 text-xs text-[#8b9cba]">
          <span>The Meta connection is managed in Settings.</span>
          <button onClick={onOpenSettings} className="font-semibold text-[#4f8cff] hover:text-white">Open Settings</button>
        </div>
      )}

      {/* Overview Banner */}
      <div className="rounded-xl border border-[#4f8cff]/30 bg-gradient-to-br from-[#10192d] to-[#0e1421] p-5 shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#4f8cff]/20 text-[#4f8cff]">
              <IconMeta className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Meta Ads Connector Stub</h2>
              <p className="text-xs text-[#8b9cba]">
                Resolves <code className="text-[#cfe0ff]">query metaAdsInsights</code> · Verified with Apollo GraphQL Server
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => refetch()}
              className="flex items-center gap-1.5 rounded-lg border border-[#23304a] bg-[#111827] px-3 py-1.5 text-xs font-semibold text-[#cfe0ff] hover:bg-[#151d2e]"
            >
              <IconRefresh className="h-3.5 w-3.5" />
              <span>Query Stub</span>
            </button>
            <button
              onClick={() => setShowJson(!showJson)}
              className="rounded-lg border border-[#23304a] bg-[#111827] px-3 py-1.5 text-xs font-semibold text-[#8b9cba] hover:text-white"
            >
              {showJson ? 'Hide JSON' : 'Inspect JSON'}
            </button>
          </div>
        </div>

        {syncStatus && (
          <div className="mt-4 rounded-lg border border-[#4f8cff]/40 bg-[#4f8cff]/10 p-3 text-xs text-[#cfe0ff]">
            {syncStatus}
          </div>
        )}
      </div>

      {/* JSON Inspector */}
      {showJson && (
        <div className="rounded-xl border border-[#23304a] bg-[#0c1120] p-4 text-xs font-mono text-[#a5c3ff]">
          <div className="mb-2 flex items-center justify-between text-[11px] font-sans text-[#8b9cba]">
            <span>Raw GraphQL Response from query metaAdsInsights</span>
            <span>{insights.length} records</span>
          </div>
          <pre className="max-h-60 overflow-y-auto rounded bg-[#070a12] p-3 text-[11px]">
            {JSON.stringify(insights, null, 2)}
          </pre>
        </div>
      )}

      {/* KPI Tiles */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[#1a2438] bg-[#101725] p-3">
          <div className="text-[10.5px] uppercase tracking-wider text-[#8b9cba]">Total Spend</div>
          <div className="mt-1 text-lg font-bold text-white tabular-nums">${totalSpend.toFixed(2)}</div>
        </div>
        <div className="rounded-xl border border-[#1a2438] bg-[#101725] p-3">
          <div className="text-[10.5px] uppercase tracking-wider text-[#8b9cba]">Conversion Value</div>
          <div className="mt-1 text-lg font-bold text-[#7ff0bd] tabular-nums">${totalVal.toFixed(2)}</div>
        </div>
        <div className="rounded-xl border border-[#1a2438] bg-[#101725] p-3">
          <div className="text-[10.5px] uppercase tracking-wider text-[#8b9cba]">Derived ROAS</div>
          <div className="mt-1 text-lg font-bold text-[#ffd08a] tabular-nums">{blendedRoas.toFixed(2)}x</div>
        </div>
        <div className="rounded-xl border border-[#1a2438] bg-[#101725] p-3">
          <div className="text-[10.5px] uppercase tracking-wider text-[#8b9cba]">Average CPA</div>
          <div className="mt-1 text-lg font-bold text-white tabular-nums">${avgCpa.toFixed(2)}</div>
        </div>
        <div className="rounded-xl border border-[#1a2438] bg-[#101725] p-3">
          <div className="text-[10.5px] uppercase tracking-wider text-[#8b9cba]">Impressions</div>
          <div className="mt-1 text-lg font-bold text-[#cfe0ff] tabular-nums">{totalImpr.toLocaleString()}</div>
        </div>
        <div className="rounded-xl border border-[#1a2438] bg-[#101725] p-3">
          <div className="text-[10.5px] uppercase tracking-wider text-[#8b9cba]">Clicks / CTR</div>
          <div className="mt-1 text-lg font-bold text-[#cfe0ff] tabular-nums">
            {totalClicks.toLocaleString()} ({totalImpr > 0 ? ((totalClicks / totalImpr) * 100).toFixed(2) : 0}%)
          </div>
        </div>
      </div>

      {/* Main Table */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#1a2438] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Daily Account Totals (Synthetic Records)</h3>
            <p className="text-xs text-[#8b9cba]">Derived ROAS and CPA are calculated on each day</p>
          </div>

          {isAdmin && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Target Integration ID"
                value={selectedIntId}
                onChange={(e) => setSelectedIntId(e.target.value)}
                className="rounded-lg border border-[#23304a] bg-[#0c1120] px-3 py-1.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
              />
              <button
                onClick={handleSync}
                className="flex items-center gap-1 rounded-lg bg-[#4f8cff] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3b79ee]"
              >
                <IconSparkles className="h-3.5 w-3.5" />
                <span>Sync to Metrics Table</span>
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="py-8 text-center text-xs text-[#8b9cba]">Loading Meta Ads insights...</div>
        ) : error ? (
          <div className="py-8 text-center text-xs text-[#ff9aa4]">Error: {error.message}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#23304a] text-[#8b9cba]">
                <tr>
                  <th className="py-2.5 font-medium">Date</th>
                  <th className="py-2.5 text-right font-medium">Spend ($)</th>
                  <th className="py-2.5 text-right font-medium">Impressions</th>
                  <th className="py-2.5 text-right font-medium">Clicks</th>
                  <th className="py-2.5 text-right font-medium">Conversions</th>
                  <th className="py-2.5 text-right font-medium">Conversion Val ($)</th>
                  <th className="py-2.5 text-right font-medium">ROAS</th>
                  <th className="py-2.5 text-right font-medium">CPA ($)</th>
                  <th className="py-2.5 text-center font-medium">Mock Flag</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2438]">
                {insights.map((row) => (
                  <tr key={row.date} className="hover:bg-[#151d2e]/50">
                    <td className="py-2.5 font-semibold text-white">{row.date}</td>
                    <td className="py-2.5 text-right tabular-nums text-[#8b9cba]">
                      ${row.spend.toFixed(2)}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-[#8b9cba]">
                      {row.impressions.toLocaleString()}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-[#8b9cba]">
                      {row.clicks.toLocaleString()}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-white">
                      {row.conversions}
                    </td>
                    <td className="py-2.5 text-right font-semibold tabular-nums text-[#7ff0bd]">
                      ${row.conversionValue.toFixed(2)}
                    </td>
                    <td className="py-2.5 text-right font-bold tabular-nums text-[#ffd08a]">
                      {row.roas.toFixed(2)}x
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-white">
                      ${row.cpa.toFixed(2)}
                    </td>
                    <td className="py-2.5 text-center">
                      <span className="rounded bg-[#a56bff]/20 px-2 py-0.5 text-[10px] font-bold text-[#caa0ff]">
                        isMock: true
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
