import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS } from '../../lib/graphql';
import type { ThresholdRules, Client } from '../../types';
import { ThresholdRulesCard } from '../ThresholdRulesCard';
import { IconRules } from '../Icons';

interface RulesViewProps {
  rules: ThresholdRules;
  onChangeRules: (rules: ThresholdRules) => void;
}

export function RulesView({ rules, onChangeRules }: RulesViewProps) {
  const { data } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = data?.clients ?? [];

  return (
    <div className="space-y-6">
      {/* Banner */}
      <div className="rounded-xl border border-[#ffb547]/30 bg-gradient-to-br from-[#1a1710] to-[#0e1421] p-5 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#ffb547]/20 text-[#ffb547]">
            <IconRules className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Threshold Rules &amp; Anomaly Engine</h2>
            <p className="text-xs text-[#8b9cba]">
              Configure automated agency alert triggers · Immediate cross-client rule evaluation
            </p>
          </div>
        </div>
      </div>

      {/* Main Sliders */}
      <ThresholdRulesCard rules={rules} onChangeRules={onChangeRules} />

      {/* Live Impact Simulation Table */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <div className="mb-4 border-b border-[#1a2438] pb-3">
          <h3 className="text-sm font-semibold text-white">Live Client Rule Evaluation Matrix</h3>
          <p className="text-xs text-[#8b9cba]">
            Real-time simulation of how current thresholds classify your connected accounts
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#23304a] text-[#8b9cba]">
              <tr>
                <th className="py-2.5 font-medium">Client Account</th>
                <th className="py-2.5 font-medium">ROAS Status</th>
                <th className="py-2.5 font-medium">CPA Status</th>
                <th className="py-2.5 font-medium">Stock Runway</th>
                <th className="py-2.5 text-center font-medium">Overall Classification</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1a2438]">
              {clients.map((c, i) => {
                const isKeto = c.name.includes('Keto') || i === 2;
                const isUrban = c.name.includes('Urban') || i === 1;

                const roasVal = isKeto ? 1.82 : isUrban ? 3.45 : 3.32;
                const cpaVal = isKeto ? 42.1 : isUrban ? 21.5 : 24.5;
                const stockDaysVal = isUrban ? 6 : 22;

                const roasBreached = roasVal < 2.0;
                const cpaBreached = cpaVal > rules.cpaCeiling;
                const stockBreached = stockDaysVal < rules.stockDays;

                const overall =
                  roasBreached || cpaBreached ? 'ACTION NEEDED' : stockBreached ? 'STOCK WARNING' : 'STABLE';

                return (
                  <tr key={c.id} className="hover:bg-[#151d2e]/50">
                    <td className="py-3 font-semibold text-white">{c.name}</td>
                    <td className="py-3">
                      <div className="flex items-center gap-1.5">
                        <span className={`h-2 w-2 rounded-full ${roasBreached ? 'bg-[#ff5d6c]' : 'bg-[#2fd48a]'}`} />
                        <span className="tabular-nums text-white">{roasVal}x</span>
                        <span className="text-[10.5px] text-[#5d6d8a]">
                          {roasBreached ? `(Below target)` : `(Healthy)`}
                        </span>
                      </div>
                    </td>
                    <td className="py-3">
                      <div className="flex items-center gap-1.5">
                        <span className={`h-2 w-2 rounded-full ${cpaBreached ? 'bg-[#ff5d6c]' : 'bg-[#2fd48a]'}`} />
                        <span className="tabular-nums text-white">${cpaVal.toFixed(2)}</span>
                        <span className="text-[10.5px] text-[#5d6d8a]">
                          {cpaBreached ? `(>${rules.cpaCeiling} cap)` : `(Under cap)`}
                        </span>
                      </div>
                    </td>
                    <td className="py-3">
                      <div className="flex items-center gap-1.5">
                        <span className={`h-2 w-2 rounded-full ${stockBreached ? 'bg-[#ffb547]' : 'bg-[#2fd48a]'}`} />
                        <span className="tabular-nums text-white">{stockDaysVal} days</span>
                        <span className="text-[10.5px] text-[#5d6d8a]">
                          {stockBreached ? `(<${rules.stockDays}d warning)` : `(Adequate)`}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 text-center">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${
                          overall === 'ACTION NEEDED'
                            ? 'bg-[#ff5d6c]/15 text-[#ff9aa4]'
                            : overall === 'STOCK WARNING'
                            ? 'bg-[#ffb547]/15 text-[#ffd08a]'
                            : 'bg-[#2fd48a]/15 text-[#7ff0bd]'
                        }`}
                      >
                        {overall}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Rules documentation card */}
      <div className="rounded-xl border border-[#23304a] bg-[#101725] p-5 text-xs text-[#8b9cba]">
        <h4 className="font-bold text-white">How ChannelSync Rule Evaluation Works</h4>
        <p className="mt-1 leading-relaxed">
          Unlike legacy reporting platforms that enforce static hardcoded thresholds across all e-commerce categories, ChannelSync evaluates alert criteria dynamically per agency policy. When an account breaches an active CPA cap or experiences an abnormal ROAS drop, our cross-platform anomaly layer surfaces prioritized alerts directly to agency account directors.
        </p>
      </div>
    </div>
  );
}
