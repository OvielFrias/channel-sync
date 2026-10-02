import { useState } from 'react';
import type { AlertItem } from '../types';

interface AlertsFeedProps {
  alerts: AlertItem[];
}

export function AlertsFeed({ alerts }: AlertsFeedProps) {
  const [filter, setFilter] = useState<'all' | 'bad' | 'warn' | 'good'>('all');

  const filtered = alerts.filter((a) => {
    if (filter === 'all') return true;
    return a.severity === filter;
  });

  const borderStyles = {
    bad: 'border-l-4 border-l-[#ff5d6c] border-[#1a2438] bg-[#14121d]',
    warn: 'border-l-4 border-l-[#ffb547] border-[#1a2438] bg-[#1a1818]',
    good: 'border-l-4 border-l-[#2fd48a] border-[#1a2438] bg-[#0f191f]',
  };

  const badgeStyles = {
    bad: 'bg-[#ff5d6c]/15 text-[#ff9aa4] border-[#ff5d6c]/30',
    warn: 'bg-[#ffb547]/15 text-[#ffd08a] border-[#ffb547]/30',
    good: 'bg-[#2fd48a]/15 text-[#7ff0bd] border-[#2fd48a]/30',
  };

  return (
    <div className="flex flex-col rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-4 shadow-lg">
      <div className="mb-3 flex items-center justify-between border-b border-[#1a2438] pb-3">
        <div>
          <h2 className="text-sm font-semibold text-white">Alerts &amp; Anomaly Log</h2>
          <p className="text-xs text-[#8b9cba]">Automated rule-based detection</p>
        </div>

        {/* Filter pills */}
        <div className="flex items-center gap-1 text-[11px]">
          {(['all', 'bad', 'warn', 'good'] as const).map((key) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`rounded px-2 py-0.5 capitalize transition-all ${
                filter === key
                  ? 'bg-[#4f8cff]/20 font-semibold text-[#cfe0ff]'
                  : 'text-[#8b9cba] hover:text-white'
              }`}
            >
              {key === 'bad' ? 'Critical' : key === 'warn' ? 'Warning' : key === 'good' ? 'Stable' : 'All'}
            </button>
          ))}
        </div>
      </div>

      <div className="flex max-h-[360px] flex-col gap-2.5 overflow-y-auto pr-1">
        {filtered.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#5d6d8a]">
            No alerts for selected filter.
          </div>
        ) : (
          filtered.map((alert) => (
            <div
              key={alert.id}
              className={`rounded-lg border p-3 transition-all hover:brightness-105 ${
                borderStyles[alert.severity]
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-bold text-white">{alert.title}</span>
                <span className="text-[10.5px] text-[#5d6d8a]">{alert.time}</span>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <span
                  className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                    badgeStyles[alert.severity]
                  }`}
                >
                  {alert.clientName}
                </span>
                <p className="text-xs text-[#b0bed6]">{alert.message}</p>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
