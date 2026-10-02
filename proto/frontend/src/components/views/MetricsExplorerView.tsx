import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS, GET_INTEGRATIONS, GET_METRICS } from '../../lib/graphql';
import type { Client, Integration, Metric } from '../../types';
import { IconDatabase, IconRefresh } from '../Icons';

function unscale(valueScaled: string, scale: number): string {
  if (scale === 0) return valueScaled;
  const val = BigInt(valueScaled);
  const divisor = 10n ** BigInt(scale);
  const whole = val / divisor;
  const rem = val % divisor;
  if (rem === 0n) return whole.toString();
  const frac = rem.toString().padStart(scale, '0').replace(/0+$/, '');
  return `${whole}.${frac}`;
}

export function MetricsExplorerView() {
  const [selectedClientId, setSelectedClientId] = useState('');
  const [selectedIntegrationId, setSelectedIntegrationId] = useState('');
  const [metricKey, setMetricKey] = useState('ad_spend');
  const [granularity, setGranularity] = useState('day');
  const [attributionKey, setAttributionKey] = useState('none');
  const [currency, setCurrency] = useState('USD');
  const [isMock, setIsMock] = useState(false);

  const [from, setFrom] = useState(() => {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);
    return `${thirtyDaysAgo.toISOString().slice(0, 10)}T00:00:00Z`;
  });
  const [to, setTo] = useState(() => {
    const tomorrow = new Date(Date.now() + 86400000);
    return `${tomorrow.toISOString().slice(0, 10)}T00:00:00Z`;
  });

  // Client query
  const { data: clientsData } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = clientsData?.clients ?? [];
  const effectiveClientId = selectedClientId || (clients[0]?.id ?? '');

  // Integrations query
  const { data: intData } = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId: effectiveClientId },
    skip: !effectiveClientId,
  });
  const integrations = intData?.integrations ?? [];
  const effectiveIntegrationId = selectedIntegrationId || (integrations[0]?.id ?? '');

  // Adjust defaults when metricKey changes
  const handleMetricKeyChange = (key: string) => {
    setMetricKey(key);
    if (key === 'impressions' || key === 'clicks' || key === 'order_count') {
      setCurrency('');
    } else {
      setCurrency('USD');
    }

    if (key === 'conversions' || key === 'conversion_value') {
      setAttributionKey('purchase:7d-click:1d-view:impression-time');
    } else {
      setAttributionKey('none');
    }

    if (key === 'order_revenue' || key === 'order_count' || key === 'discount_amount' || key === 'refund_amount') {
      setGranularity('event');
    } else {
      setGranularity('day');
    }
  };

  // Metrics query
  const {
    data: metricsData,
    loading: metricsLoading,
    error: metricsError,
    refetch,
  } = useQuery<{ metrics: Metric[] }>(GET_METRICS, {
    variables: {
      integrationId: effectiveIntegrationId,
      metricKey,
      granularity,
      attributionKey,
      currency,
      from,
      to,
      isMock,
      limit: 100,
    },
    skip: !effectiveIntegrationId,
    fetchPolicy: 'network-only',
  });

  const metrics = metricsData?.metrics ?? [];

  return (
    <div className="space-y-6">
      {/* Banner */}
      <div className="rounded-xl border border-[#4f8cff]/30 bg-gradient-to-br from-[#10192d] to-[#0e1421] p-5 shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#4f8cff]/20 text-[#4f8cff]">
              <IconDatabase className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Raw Normalized Metrics Explorer</h2>
              <p className="text-xs text-[#8b9cba]">
                Direct inspector for SQLite <code>Metric</code> records · Verifies 64-bit integer scaling &amp; DST day boundaries
              </p>
            </div>
          </div>

          <button
            onClick={() => refetch()}
            className="flex items-center gap-1.5 rounded-lg border border-[#23304a] bg-[#111827] px-3 py-1.5 text-xs font-semibold text-[#cfe0ff] hover:bg-[#151d2e]"
          >
            <IconRefresh className="h-3.5 w-3.5" />
            <span>Execute Query</span>
          </button>
        </div>
      </div>

      {/* Query Filter Builder */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#8b9cba]">
          Query Parameters (query metrics)
        </h3>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Client */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">Client</label>
            <select
              value={effectiveClientId}
              onChange={(e) => {
                setSelectedClientId(e.target.value);
                setSelectedIntegrationId('');
              }}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            >
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {/* Integration */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">Integration</label>
            <select
              value={effectiveIntegrationId}
              onChange={(e) => setSelectedIntegrationId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            >
              {integrations.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.platform} ({i.sourceAccountId})
                </option>
              ))}
            </select>
          </div>

          {/* Metric Key */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">Metric Key</label>
            <select
              value={metricKey}
              onChange={(e) => handleMetricKeyChange(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            >
              <option value="ad_spend">ad_spend (Meta - Money)</option>
              <option value="order_revenue">order_revenue (Shopify - Money)</option>
              <option value="conversion_value">conversion_value (Meta - Money)</option>
              <option value="conversions">conversions (Meta - Decimal Count)</option>
              <option value="impressions">impressions (Meta - Integer Count)</option>
              <option value="clicks">clicks (Meta - Integer Count)</option>
              <option value="discount_amount">discount_amount (Shopify - Money)</option>
              <option value="order_count">order_count (Shopify - Integer Count)</option>
              <option value="refund_amount">refund_amount (Shopify - Money)</option>
            </select>
          </div>

          {/* Granularity & Attribution */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">Granularity &amp; Grain</label>
            <div className="mt-1 flex gap-2">
              <input
                type="text"
                value={granularity}
                onChange={(e) => setGranularity(e.target.value)}
                className="w-1/2 rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
                placeholder="day | event"
              />
              <input
                type="text"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-1/2 rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
                placeholder="USD"
              />
            </div>
          </div>

          {/* From Timestamp */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">From (ISO timestamp)</label>
            <input
              type="text"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
            />
          </div>

          {/* To Timestamp */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">To (ISO timestamp)</label>
            <input
              type="text"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
            />
          </div>

          {/* Attribution Key */}
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">Attribution Key</label>
            <input
              type="text"
              value={attributionKey}
              onChange={(e) => setAttributionKey(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
            />
          </div>

          {/* isMock Toggle */}
          <div className="flex items-center gap-3 pt-6">
            <label className="flex items-center gap-2 text-xs text-[#cfe0ff] cursor-pointer">
              <input
                type="checkbox"
                checked={isMock}
                onChange={(e) => setIsMock(e.target.checked)}
                className="h-4 w-4 rounded accent-[#4f8cff]"
              />
              <span>Include isMock fixtures</span>
            </label>
          </div>
        </div>

        {metricsError && (
          <div className="mt-4 rounded-lg border border-[#ff5d6c]/30 bg-[#ff5d6c]/10 p-3 text-xs text-[#ff9aa4]">
            {metricsError.message}
          </div>
        )}
      </div>

      {/* Results Table */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <div className="mb-4 flex items-center justify-between border-b border-[#1a2438] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Observations Returned</h3>
            <p className="text-xs text-[#8b9cba]">
              Values stored as BigInt scaled decimals with explicit scale factor
            </p>
          </div>
          <span className="rounded bg-[#4f8cff]/15 px-2.5 py-0.5 text-xs font-semibold text-[#cfe0ff]">
            {metrics.length} observations
          </span>
        </div>

        {metricsLoading ? (
          <div className="py-12 text-center text-xs text-[#8b9cba]">Querying SQLite metric table...</div>
        ) : metrics.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#5d6d8a]">
            No metrics found matching query parameters. Try toggling &ldquo;Include isMock fixtures&rdquo; or syncing
            orders/insights above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-[#23304a] font-sans text-[#8b9cba]">
                <tr>
                  <th className="py-2.5 font-medium">Source Key</th>
                  <th className="py-2.5 font-medium">Period Start</th>
                  <th className="py-2.5 text-right font-medium">Raw valueScaled</th>
                  <th className="py-2.5 text-center font-medium">Scale</th>
                  <th className="py-2.5 text-right font-medium">Formatted Decimal</th>
                  <th className="py-2.5 text-center font-medium">Unit / Currency</th>
                  <th className="py-2.5 text-center font-medium">Mock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2438]">
                {metrics.map((m) => (
                  <tr key={m.id} className="hover:bg-[#151d2e]/50">
                    <td className="py-2.5 text-[#cfe0ff]">{m.sourceKey}</td>
                    <td className="py-2.5 text-[#8b9cba]">
                      {new Date(m.periodStart).toLocaleDateString()} {new Date(m.periodStart).toLocaleTimeString()}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-[#8b9cba]">{m.valueScaled}</td>
                    <td className="py-2.5 text-center text-white">{m.scale}</td>
                    <td className="py-2.5 text-right font-bold tabular-nums text-[#7ff0bd]">
                      {unscale(m.valueScaled, m.scale)}
                    </td>
                    <td className="py-2.5 text-center text-[#8b9cba]">
                      {m.unit} {m.currency}
                    </td>
                    <td className="py-2.5 text-center">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] uppercase ${
                          m.isMock ? 'bg-[#a56bff]/20 text-[#caa0ff]' : 'bg-[#2fd48a]/20 text-[#7ff0bd]'
                        }`}
                      >
                        {String(m.isMock)}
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
