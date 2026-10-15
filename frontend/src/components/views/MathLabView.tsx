import { useState, type FormEvent } from 'react';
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
import { cn } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Stat } from '@/components/ui/stat';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

function parseNumbers(str: string): number[] {
  return str
    .split(/[,\s]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

export function MathLabView() {
  const [statsInput, setStatsInput] = useState('12, 18, 14, 22, 19, 25, 31, 28, 35, 42');
  const [statsResult, setStatsResult] = useState<StatsResult | null>(null);

  const [regX, setRegX] = useState('412, 438, 395, 461, 447, 489, 472');
  const [regY, setRegY] = useState('1320, 1575, 1088, 1840, 1490, 2075, 1760');
  const [regResult, setRegResult] = useState<RegressionResult | null>(null);

  const [markovSeq, setMarkovSeq] = useState('stable,stable,warning,stable,critical,warning,stable');
  const [markovResult, setMarkovResult] = useState<MarkovResult | null>(null);

  const [dsName, setDsName] = useState('');
  const [dsJson, setDsJson] = useState('{"ad_spend": [100, 200], "roas": [3.2, 3.5]}');
  const [dsError, setDsError] = useState<string | null>(null);

  const [runStats, { loading: statsLoading }] = useMutation<{ runStats: StatsResult }>(RUN_STATS);
  const [runReg, { loading: regLoading }] = useMutation<{ runRegression: RegressionResult }>(RUN_REGRESSION);
  const [runMarkov, { loading: markovLoading }] = useMutation<{ runMarkov: MarkovResult }>(RUN_MARKOV);
  const [createDataset] = useMutation(CREATE_DATASET);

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

  const handleCreateDataset = async (e: FormEvent) => {
    e.preventDefault();
    if (!dsName.trim()) return;
    try {
      JSON.parse(dsJson);
    } catch {
      setDsError('Data must be valid JSON.');
      return;
    }
    try {
      setDsError(null);
      await createDataset({ variables: { name: dsName, dataJson: dsJson } });
      setDsName('');
      await refetchDatasets();
    } catch (err: any) {
      setDsError(err.message ?? 'Could not save dataset.');
    }
  };

  return (
    <div className="space-y-6">
      <Tabs defaultValue="regression">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="regression" className="text-xs sm:text-sm">Regression</TabsTrigger>
          <TabsTrigger value="statistics" className="text-xs sm:text-sm">Statistics</TabsTrigger>
          <TabsTrigger value="markov" className="text-xs sm:text-sm">Markov chain</TabsTrigger>
        </TabsList>

        {/* Regression */}
        <TabsContent value="regression">
          <Card>
            <CardHeader>
              <CardTitle className="text-base font-semibold">Linear regression</CardTitle>
              <CardDescription>Meta spend vs Shopify revenue.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="reg-x">X values (Meta spend $)</Label>
                <Input id="reg-x" value={regX} onChange={(e) => setRegX(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="reg-y">Y values (Shopify revenue $)</Label>
                <Input id="reg-y" value={regY} onChange={(e) => setRegY(e.target.value)} />
              </div>
              <Button onClick={handleRegression} disabled={regLoading}>
                {regLoading ? 'Calculating...' : 'Run regression'}
              </Button>

              {regResult && (
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                  <Stat label="Slope" value={regResult.slope.toFixed(4)} />
                  <Stat label="Intercept" value={regResult.intercept.toFixed(2)} />
                  <Stat label="R²" value={regResult.r2.toFixed(4)} />
                  <Stat label="Points" value={regResult.n} />
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Statistics */}
        <TabsContent value="statistics">
          <Card>
            <CardHeader>
              <CardTitle className="text-base font-semibold">Descriptive statistics</CardTitle>
              <CardDescription>Mean, spread and range for a series of marketing metrics.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="stats-input">Input number series</Label>
                <Input
                  id="stats-input"
                  value={statsInput}
                  onChange={(e) => setStatsInput(e.target.value)}
                />
              </div>
              <Button onClick={handleStats} disabled={statsLoading}>
                {statsLoading ? 'Computing...' : 'Calculate stats'}
              </Button>

              {statsResult && (
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                  <Stat label="Mean" value={statsResult.mean.toFixed(2)} />
                  <Stat label="Median" value={statsResult.median.toFixed(2)} />
                  <Stat label="Std dev" value={statsResult.stddev.toFixed(2)} />
                  <Stat label="Variance" value={statsResult.variance.toFixed(2)} />
                  <Stat label="Min" value={statsResult.min} />
                  <Stat label="Max" value={statsResult.max} />
                  <Stat label="n" value={statsResult.n} />
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Markov chain */}
        <TabsContent value="markov">
          <Card>
            <CardHeader>
              <CardTitle className="text-base font-semibold">Markov chain</CardTitle>
              <CardDescription>
                State transition dynamics, e.g. client health states or conversion journeys.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="markov-seq">State sequence (comma-separated)</Label>
                <Input
                  id="markov-seq"
                  value={markovSeq}
                  onChange={(e) => setMarkovSeq(e.target.value)}
                />
              </div>
              <Button onClick={handleMarkov} disabled={markovLoading}>
                {markovLoading ? 'Evaluating...' : 'Run Markov analysis'}
              </Button>

              {markovResult && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Predicted next state</span>
                    <Badge>{markovResult.nextFromLast}</Badge>
                  </div>

                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>From \ To</TableHead>
                        {markovResult.states.map((s) => (
                          <TableHead
                            key={s}
                            className={cn(
                              'text-right',
                              s === markovResult.nextFromLast && 'text-primary'
                            )}
                          >
                            {s}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {markovResult.matrix.map((row, i) => (
                        <TableRow key={markovResult.states[i]}>
                          <TableCell className="font-medium">{markovResult.states[i]}</TableCell>
                          {row.map((prob, j) => {
                            const isTarget = markovResult.states[j] === markovResult.nextFromLast;
                            return (
                              <TableCell
                                key={j}
                                className={cn(
                                  'text-right font-mono tabular-nums',
                                  prob > 0.5 ? 'text-primary-foreground' : 'text-foreground',
                                  isTarget && 'font-semibold'
                                )}
                                style={{
                                  background: `color-mix(in oklch, var(--primary) ${prob * 100}%, transparent)`,
                                }}
                              >
                                {(prob * 100).toFixed(1)}%
                              </TableCell>
                            );
                          })}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Saved datasets & recent jobs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold">Saved datasets</CardTitle>
            <CardDescription>{datasets.length} saved</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleCreateDataset} className="space-y-2">
              <Input
                placeholder="Dataset name"
                value={dsName}
                onChange={(e) => setDsName(e.target.value)}
              />
              <Input
                placeholder="Data (JSON)"
                value={dsJson}
                onChange={(e) => setDsJson(e.target.value)}
                className="font-mono"
              />
              {dsError && <p className="text-xs text-destructive">{dsError}</p>}
              <Button type="submit" size="sm" variant="secondary">
                Save dataset
              </Button>
            </form>

            {datasets.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No datasets saved yet.
              </p>
            ) : (
              <div className="max-h-64 space-y-2 overflow-y-auto">
                {datasets.map((d) => (
                  <div key={d.id} className="rounded-lg border p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{d.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {new Date(d.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <pre className="mt-1 truncate font-mono text-xs text-muted-foreground">
                      {d.dataJson}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold">Recent jobs</CardTitle>
            <CardDescription>{jobs.length} logged</CardDescription>
          </CardHeader>
          <CardContent>
            {jobs.length === 0 ? (
              <EmptyState
                title="No analysis jobs yet"
                description="Run an analysis to see it logged here."
              />
            ) : (
              <div className="max-h-72 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Type</TableHead>
                      <TableHead className="hidden sm:table-cell">Output</TableHead>
                      <TableHead className="text-right">When</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {jobs.map((j) => (
                      <TableRow key={j.id}>
                        <TableCell className="font-medium">{j.type}</TableCell>
                        <TableCell className="hidden max-w-[240px] truncate font-mono text-xs text-muted-foreground sm:table-cell">
                          {j.outputJson}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground">
                          {new Date(j.createdAt).toLocaleTimeString()}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
