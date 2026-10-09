import { useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import {
  RUN_STATS,
  RUN_REGRESSION,
  RUN_MARKOV,
  GET_DATASETS,
  CREATE_DATASET,
  GET_JOBS,
} from '../../lib/graphql';
import type { StatsResult, RegressionResult, MarkovResult, Dataset, AnalysisJob } from '../../types';
import { IconMath } from '../Icons';

function parseNumbers(str: string): number[] {
  return str
    .split(/[,\s]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

export function MathLabView() {
  // Stats state
  const [statsInput, setStatsInput] = useState('12, 18, 14, 22, 19, 25, 31, 28, 35, 42');
  const [statsResult, setStatsResult] = useState<StatsResult | null>(null);

  // Regression state
  const [regX, setRegX] = useState('412, 438, 395, 461, 447, 489, 472');
  const [regY, setRegY] = useState('1320, 1575, 1088, 1840, 1490, 2075, 1760');
  const [regResult, setRegResult] = useState<RegressionResult | null>(null);

  // Markov state
  const [markovSeq, setMarkovSeq] = useState('stable,stable,warning,stable,critical,warning,stable');
  const [markovResult, setMarkovResult] = useState<MarkovResult | null>(null);

  // Dataset creation
  const [dsName, setDsName] = useState('');
  const [dsJson, setDsJson] = useState('{"ad_spend": [100, 200], "roas": [3.2, 3.5]}');

  // Mutations
  const [runStats, { loading: statsLoading }] = useMutation<{ runStats: StatsResult }>(RUN_STATS);
  const [runReg, { loading: regLoading }] = useMutation<{ runRegression: RegressionResult }>(RUN_REGRESSION);
  const [runMarkov, { loading: markovLoading }] = useMutation<{ runMarkov: MarkovResult }>(RUN_MARKOV);
  const [createDataset] = useMutation(CREATE_DATASET);

  // Queries
  const { data: dsData, refetch: refetchDatasets } = useQuery<{ datasets: Dataset[] }>(GET_DATASETS);
  const { data: jobsData, refetch: refetchJobs } = useQuery<{ jobs: AnalysisJob[] }>(GET_JOBS);

  const datasets = dsData?.datasets ?? [];
  const jobs = jobsData?.jobs ?? [];

  const handleStats = async () => {
    const values = parseNumbers(statsInput);
    if (values.length === 0) return;
    const res = await runStats({ variables: { values } });
    if (res.data?.runStats) {
      setStatsResult(res.data.runStats);
      refetchJobs();
    }
  };

  const handleRegression = async () => {
    const x = parseNumbers(regX);
    const y = parseNumbers(regY);
    if (x.length !== y.length || x.length < 2) return;
    const res = await runReg({ variables: { x, y } });
    if (res.data?.runRegression) {
      setRegResult(res.data.runRegression);
      refetchJobs();
    }
  };

  const handleMarkov = async () => {
    const sequence = markovSeq.split(/[,\s]+/).filter(Boolean);
    if (sequence.length < 2) return;
    const res = await runMarkov({ variables: { sequence } });
    if (res.data?.runMarkov) {
      setMarkovResult(res.data.runMarkov);
      refetchJobs();
    }
  };

  const handleCreateDataset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dsName.trim()) return;
    try {
      JSON.parse(dsJson);
      await createDataset({ variables: { name: dsName, dataJson: dsJson } });
      setDsName('');
      await refetchDatasets();
    } catch {
      alert('Invalid JSON in dataset dataJson field');
    }
  };

  return (
    <div className="space-y-6">
      {/* Banner */}
      <div className="rounded-xl border border-[#a56bff]/30 bg-gradient-to-br from-[#181126] to-[#0e1421] p-5 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#a56bff]/20 text-[#a56bff]">
            <IconMath className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Mathematical Analysis Lab</h2>
            <p className="text-xs text-[#8b9cba]">
              Descriptive statistics, linear regression correlation, and Markov state transition modeling
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Regression Card */}
        <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
          <h3 className="text-sm font-semibold text-white">Linear Regression (Meta Spend vs Shopify Revenue)</h3>
          <p className="mt-1 text-xs text-[#8b9cba]">
            Computes slope, intercept, sample size, and coefficient of determination (r²).
          </p>

          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#c3cfe3]">X Values (Meta Spend $)</label>
              <input
                type="text"
                value={regX}
                onChange={(e) => setRegX(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#c3cfe3]">Y Values (Shopify Revenue $)</label>
              <input
                type="text"
                value={regY}
                onChange={(e) => setRegY(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
              />
            </div>

            <button
              onClick={handleRegression}
              disabled={regLoading}
              className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee] disabled:opacity-50"
            >
              {regLoading ? 'Calculating...' : 'Run Regression'}
            </button>

            {regResult && (
              <div className="mt-3 grid grid-cols-4 gap-2 rounded-lg border border-[#23304a] bg-[#0c1120] p-3 text-center">
                <div>
                  <div className="text-[10px] text-[#8b9cba]">Slope</div>
                  <div className="text-sm font-bold text-white tabular-nums">{regResult.slope.toFixed(4)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">Intercept</div>
                  <div className="text-sm font-bold text-white tabular-nums">{regResult.intercept.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">R² Fit</div>
                  <div className="text-sm font-bold text-[#7ff0bd] tabular-nums">{regResult.r2.toFixed(4)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">N Points</div>
                  <div className="text-sm font-bold text-[#ffd08a] tabular-nums">{regResult.n}</div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Descriptive Stats Card */}
        <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
          <h3 className="text-sm font-semibold text-white">Descriptive Statistics</h3>
          <p className="mt-1 text-xs text-[#8b9cba]">
            Analyzes mean, median, standard deviation, variance, and spread for marketing metrics.
          </p>

          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#c3cfe3]">Input Number Series</label>
              <input
                type="text"
                value={statsInput}
                onChange={(e) => setStatsInput(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
              />
            </div>

            <button
              onClick={handleStats}
              disabled={statsLoading}
              className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee] disabled:opacity-50"
            >
              {statsLoading ? 'Computing...' : 'Calculate Stats'}
            </button>

            {statsResult && (
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-[#23304a] bg-[#0c1120] p-3 text-center sm:grid-cols-6">
                <div>
                  <div className="text-[10px] text-[#8b9cba]">Mean</div>
                  <div className="text-xs font-bold text-white tabular-nums">{statsResult.mean.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">Median</div>
                  <div className="text-xs font-bold text-white tabular-nums">{statsResult.median.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">StdDev</div>
                  <div className="text-xs font-bold text-white tabular-nums">{statsResult.stddev.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">Variance</div>
                  <div className="text-xs font-bold text-white tabular-nums">{statsResult.variance.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">Min</div>
                  <div className="text-xs font-bold text-[#7ff0bd] tabular-nums">{statsResult.min}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#8b9cba]">Max</div>
                  <div className="text-xs font-bold text-[#ffd08a] tabular-nums">{statsResult.max}</div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Markov Chains */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <h3 className="text-sm font-semibold text-white">Markov Chain State Transition</h3>
        <p className="mt-1 text-xs text-[#8b9cba]">
          Models state sequence dynamics (e.g. client health states or conversion journeys).
        </p>

        <div className="mt-4 space-y-3">
          <div>
            <label className="block text-[11px] font-medium text-[#c3cfe3]">State Sequence (comma-separated)</label>
            <input
              type="text"
              value={markovSeq}
              onChange={(e) => setMarkovSeq(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
            />
          </div>

          <button
            onClick={handleMarkov}
            disabled={markovLoading}
            className="rounded-lg bg-[#a56bff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#9250f5] disabled:opacity-50"
          >
            {markovLoading ? 'Evaluating...' : 'Run Markov Analysis'}
          </button>

          {markovResult && (
            <div className="mt-3 space-y-3 rounded-lg border border-[#23304a] bg-[#0c1120] p-4 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-[#8b9cba]">Next Predicted State from last:</span>
                <span className="rounded bg-[#a56bff]/20 px-2 py-0.5 font-bold text-[#caa0ff]">
                  {markovResult.nextFromLast}
                </span>
              </div>

              <div>
                <div className="mb-1 text-[11px] text-[#8b9cba]">Transition Matrix (States: {markovResult.states.join(', ')})</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-[11px]">
                    <thead>
                      <tr className="text-[#8b9cba]">
                        <th className="p-1">State</th>
                        {markovResult.states.map((s) => (
                          <th key={s} className="p-1 text-right">{s}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1a2438]">
                      {markovResult.matrix.map((row, i) => (
                        <tr key={markovResult.states[i]}>
                          <td className="p-1 font-bold text-[#cfe0ff]">{markovResult.states[i]}</td>
                          {row.map((prob, j) => (
                            <td key={j} className="p-1 text-right tabular-nums text-white">
                              {(prob * 100).toFixed(1)}%
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Datasets & Past Analysis Jobs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Datasets */}
        <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
          <h3 className="text-sm font-semibold text-white">Saved Datasets ({datasets.length})</h3>
          <form onSubmit={handleCreateDataset} className="mt-3 space-y-2">
            <input
              type="text"
              placeholder="Dataset Name"
              value={dsName}
              onChange={(e) => setDsName(e.target.value)}
              className="w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs text-white"
            />
            <input
              type="text"
              placeholder="Data JSON"
              value={dsJson}
              onChange={(e) => setDsJson(e.target.value)}
              className="w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2 text-xs font-mono text-white"
            />
            <button
              type="submit"
              className="rounded-lg bg-[#23304a] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2c3d5e]"
            >
              Save Dataset
            </button>
          </form>

          <div className="mt-4 flex max-h-48 flex-col gap-2 overflow-y-auto">
            {datasets.map((d) => (
              <div key={d.id} className="rounded-lg border border-[#1a2438] bg-[#0c1120] p-2.5 text-xs">
                <div className="font-semibold text-white">{d.name}</div>
                <div className="mt-0.5 text-[10px] text-[#5d6d8a]">{new Date(d.createdAt).toLocaleString()}</div>
                <pre className="mt-1 truncate font-mono text-[10.5px] text-[#8b9cba]">{d.dataJson}</pre>
              </div>
            ))}
          </div>
        </div>

        {/* Jobs */}
        <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
          <h3 className="text-sm font-semibold text-white">Recent Analysis Jobs ({jobs.length})</h3>
          <div className="mt-3 flex max-h-72 flex-col gap-2 overflow-y-auto">
            {jobs.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#5d6d8a]">No analysis jobs logged yet.</div>
            ) : (
              jobs.map((j) => (
                <div key={j.id} className="rounded-lg border border-[#1a2438] bg-[#0c1120] p-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#cfe0ff]">{j.type}</span>
                    <span className="text-[10px] text-[#5d6d8a]">{new Date(j.createdAt).toLocaleTimeString()}</span>
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-[#8b9cba] truncate">
                    Output: {j.outputJson}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
