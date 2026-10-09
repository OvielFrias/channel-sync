import type { CSSProperties } from 'react';
import type { ThresholdRules } from '../types';

interface ThresholdRulesCardProps {
  rules: ThresholdRules;
  onChangeRules: (rules: ThresholdRules) => void;
}

function rangePct(value: number, min: number, max: number): string {
  if (max <= min) return '0%';
  return `${((value - min) / (max - min)) * 100}%`;
}

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  return { '--range-pct': rangePct(value, min, max) } as CSSProperties;
}

export function ThresholdRulesCard({ rules, onChangeRules }: ThresholdRulesCardProps) {
  return (
    <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-4 shadow-lg">
      <div className="mb-4 border-b border-[#1a2438] pb-3">
        <h2 className="text-sm font-semibold text-white">Dynamic Threshold Rules</h2>
        <p className="text-xs text-[#8b9cba]">
          Adjust alert sensitivity; changes immediately re-evaluate all client health statuses.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* Rule 1: ROAS Drop */}
        <div className="min-w-0 rounded-lg border border-[#1a2438] bg-[#101725] p-3">
          <label className="block text-xs font-medium text-[#c3cfe3]">
            ROAS Drop Threshold
          </label>
          <div className="mt-2 grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-2">
            <input
              type="range"
              min="10"
              max="50"
              step="5"
              value={rules.roasDrop}
              onChange={(e) =>
                onChangeRules({ ...rules, roasDrop: Number(e.target.value) })
              }
              style={rangeStyle(rules.roasDrop, 10, 50)}
              className="threshold-range min-w-0"
            />
            <span className="text-right text-xs font-bold text-[#cfe0ff] tabular-nums">
              {rules.roasDrop}%
            </span>
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-[#5d6d8a]">
            Triggers action if 7d blended ROAS falls by more than this percentage.
          </p>
        </div>

        {/* Rule 2: CPA Ceiling */}
        <div className="min-w-0 rounded-lg border border-[#1a2438] bg-[#101725] p-3">
          <label className="block text-xs font-medium text-[#c3cfe3]">
            CPA Ceiling Limit
          </label>
          <div className="mt-2 grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-2">
            <input
              type="range"
              min="15"
              max="90"
              step="5"
              value={rules.cpaCeiling}
              onChange={(e) =>
                onChangeRules({ ...rules, cpaCeiling: Number(e.target.value) })
              }
              style={rangeStyle(rules.cpaCeiling, 15, 90)}
              className="threshold-range min-w-0"
            />
            <span className="text-right text-xs font-bold text-[#cfe0ff] tabular-nums">
              ${rules.cpaCeiling}
            </span>
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-[#5d6d8a]">
            Triggers critical alert when client CPA breaches this dollar ceiling.
          </p>
        </div>

        {/* Rule 3: Stockout runway */}
        <div className="min-w-0 rounded-lg border border-[#1a2438] bg-[#101725] p-3">
          <label className="block text-xs font-medium text-[#c3cfe3]">
            Inventory Stock Warning
          </label>
          <div className="mt-2 grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-2">
            <input
              type="range"
              min="5"
              max="30"
              step="1"
              value={rules.stockDays}
              onChange={(e) =>
                onChangeRules({ ...rules, stockDays: Number(e.target.value) })
              }
              style={rangeStyle(rules.stockDays, 5, 30)}
              className="threshold-range min-w-0"
            />
            <span className="text-right text-xs font-bold text-[#cfe0ff] tabular-nums">
              {rules.stockDays}d
            </span>
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-[#5d6d8a]">
            Flags client if top-selling SKU stock is depleted in fewer than N days.
          </p>
        </div>
      </div>
    </div>
  );
}
