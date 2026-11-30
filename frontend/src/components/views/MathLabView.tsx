import { useState, type FormEvent, useEffect } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { RUN_STATS, RUN_REGRESSION, RUN_MARKOV, GET_DATASETS, CREATE_DATASET, DELETE_DATASET, GET_JOBS } from '../../lib/graphql';
import type { StatsResult, RegressionResult, MarkovResult, Dataset, AnalysisJob } from '../../types';
import { useDemoMode } from '@/context/DemoModeContext';
import { cn } from '@/lib/utils';
import { PageBody } from '@/components/ui/page-layout';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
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
    .filter(Boolean)
    .map(Number)
}

type LabTab = 'regression' | 'statistics' | 'markov';

// Saved datasets shown per page; one more is asked for, to know whether an older page exists.
const DATASET_PAGE = 50;

export function MathLabView() {
  // Calculations are mutations, which presentation mode blocks.
  const { on: presenting } = useDemoMode();
  const [tab, setTab] = useState<LabTab>('regression');
  const [analysisError, setAnalysisError] = useState<string | null>(null);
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
  const [createDataset, { loading: savingDataset }] = useMutation(CREATE_DATASET);
  const [deleteDataset] = useMutation(DELETE_DATASET);

  // Saved datasets a page at a time, newest first (accounts from before the limit can hold more than a page).
  const [datasetOffset, setDatasetOffset] = useState(0);
  const { data: dsData, loading: datasetsLoading, error: datasetsError, refetch: refetchDatasets } = useQuery<{ datasets: Dataset[] }>(GET_DATASETS, {
    variables: { offset: datasetOffset, limit: DATASET_PAGE + 1 },
    // Every page comes from the server: a page cached before a save or delete would offer pages that
    // no longer exist.
    fetchPolicy: 'network-only',
  });
  const { data: jobsData, loading: jobsLoading, error: jobsError, refetch: refetchJobs } = useQuery<{ jobs: AnalysisJob[] }>(GET_JOBS);

  const datasetPage = dsData?.datasets ?? [];
  const datasets = datasetPage.slice(0, DATASET_PAGE);
  const olderDatasets = datasetPage.length > DATASET_PAGE;
  // A page emptied by deleting its last dataset steps back to the newer page.
  useEffect(() => {
    if (dsData && datasetPage.length === 0 && datasetOffset > 0) setDatasetOffset(Math.max(0, datasetOffset - DATASET_PAGE));
  }, [dsData, datasetPage.length, datasetOffset]);
  const jobs = jobsData?.jobs ?? [];

  const runAnalysis = async (run: () => Promise<void>) => {
    setAnalysisError(null);
    try {
      await run();
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : 'The analysis could not be completed.');
    }
  };

  const handleStats = () => void runAnalysis(async () => {
    const values = parseNumbers(statsInput);
    if (values.length === 0 || values.some((value) => !Number.isFinite(value))) {
      setAnalysisError('Enter a list of numbers separated by commas or spaces.');
      return;
    }
    const res = await runStats({ variables: { values } });
    if (res.data?.runStats) {
      setStatsResult(res.data.runStats);
      await refetchJobs();
    }
  });

  const handleRegression = () => void runAnalysis(async () => {
    const x = parseNumbers(regX);
    const y = parseNumbers(regY);
    if (x.length !== y.length || x.length < 2 || [...x, ...y].some((value) => !Number.isFinite(value))) {
      setAnalysisError('Enter the same number of values in both series, with at least two numbers in each.');
      return;
    }
    const res = await runReg({ variables: { x, y } });
    if (res.data?.runRegression) {
      setRegResult(res.data.runRegression);
      await refetchJobs();
    }
  });

  const handleMarkov = () => void runAnalysis(async () => {
    const sequence = markovSeq.split(/[,\s]+/).filter(Boolean);
    if (sequence.length < 2) {
      setAnalysisError('Enter at least two states separated by commas or spaces.');
      return;
    }
    const res = await runMarkov({ variables: { sequence } });
    if (res.data?.runMarkov) {
      setMarkovResult(res.data.runMarkov);
      await refetchJobs();
    }
  });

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
    <PageBody
      aside={
        <>
          {presenting && (
            <p role="status" className="rounded-md border bg-muted/50 p-2.5 text-sm text-muted-foreground">
              Turn off presentation mode to run calculations.
            </p>
          )}
          {analysisError && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive [overflow-wrap:anywhere]">{analysisError}</p>}

          {tab === 'regression' && (
            <Section title="Linear regression" description="Meta spend vs Shopify revenue.">
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="reg-x">X values (Meta spend $)</Label>
                  <Input id="reg-x" value={regX} onChange={(e) => setRegX(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-y">Y values (Shopify revenue $)</Label>
                  <Input id="reg-y" value={regY} onChange={(e) => setRegY(e.target.value)} />
                </div>
                <Button size="sm" onClick={handleRegression} disabled={regLoading || presenting}>
                  {regLoading ? 'Calculating…' : 'Run regression'}
                </Button>
              </div>
            </Section>
          )}

          {tab === 'statistics' && (
            <Section
              title="Descriptive statistics"
              description="Mean, spread and range for a series of marketing metrics."
            >
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="stats-input">Input number series</Label>
                  <Input id="stats-input" value={statsInput} onChange={(e) => setStatsInput(e.target.value)} />
                </div>
                <Button size="sm" onClick={handleStats} disabled={statsLoading || presenting}>
                  {statsLoading ? 'Computing…' : 'Calculate stats'}
                </Button>
              </div>
            </Section>
          )}

          {tab === 'markov' && (
            <Section
              title="Markov chain"
              description="State transition dynamics, e.g. client health states or conversion journeys."
            >
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="markov-seq">State sequence (comma-separated)</Label>
                  <Input id="markov-seq" value={markovSeq} onChange={(e) => setMarkovSeq(e.target.value)} />
                </div>
                <Button size="sm" onClick={handleMarkov} disabled={markovLoading || presenting}>
                  {markovLoading ? 'Evaluating…' : 'Run Markov analysis'}
                </Button>
              </div>
            </Section>
          )}

          <Section title="Saved datasets" description={`${datasets.length} saved`} fill>
            <form onSubmit={handleCreateDataset} className="space-y-2">
              <div className="space-y-1.5">
                <Label htmlFor="dataset-name">Dataset name</Label>
                <Input id="dataset-name" value={dsName} onChange={(e) => setDsName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="dataset-data">Data (JSON)</Label>
                <Textarea id="dataset-data" value={dsJson} onChange={(e) => setDsJson(e.target.value)} className="font-mono text-xs" />
              </div>
              {dsError && <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">{dsError}</p>}
              <Button type="submit" size="sm" variant="secondary" disabled={presenting || savingDataset || !dsName.trim()}>
                {savingDataset ? 'Saving…' : 'Save dataset'}
              </Button>
            </form>

            {datasetsError ? (
              <p role="alert" className="py-4 text-xs text-destructive">
                Saved datasets could not be loaded.{' '}
                <button type="button" onClick={() => void refetchDatasets()} className="underline underline-offset-4">Try again</button>
              </p>
            ) : datasetsLoading && !dsData ? (
              <p className="py-4 text-xs text-muted-foreground">Loading saved datasets…</p>
            ) : datasets.length === 0 ? (
              <p className="py-4 text-xs text-muted-foreground">No datasets saved yet.</p>
            ) : (
              <div className="mt-4 divide-y">
                {datasets.map((d) => (
                  <div key={d.id} className="py-3 first:pt-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{d.name}</span>
                      <span className="flex flex-wrap items-baseline gap-2 text-xs tabular-nums text-muted-foreground">
                        {new Date(d.createdAt).toLocaleString()}
                        <button
                          type="button"
                          disabled={presenting}
                          aria-label={`Delete dataset ${d.name}`}
                          onClick={async () => {
                            try {
                              await deleteDataset({ variables: { id: d.id } });
                              await refetchDatasets();
                            } catch (err) {
                              setDsError((err as Error).message || 'Could not delete dataset.');
                            }
                          }}
                          className="text-destructive underline-offset-4 hover:underline"
                        >
                          Delete
                        </button>
                      </span>
                    </div>
                    <pre className="mt-1 truncate font-mono text-xs text-muted-foreground">{d.dataJson}</pre>
                  </div>
                ))}
              </div>
            )}
            {(datasetOffset > 0 || olderDatasets) && (
              <div className="mt-3 flex justify-between text-xs">
                <button
                  type="button"
                  disabled={datasetOffset === 0}
                  onClick={() => setDatasetOffset(Math.max(0, datasetOffset - DATASET_PAGE))}
                  className="text-accent-blue underline-offset-4 hover:underline disabled:opacity-50"
                >
                  Newer
                </button>
                <button
                  type="button"
                  disabled={!olderDatasets}
                  onClick={() => setDatasetOffset(datasetOffset + DATASET_PAGE)}
                  className="text-accent-blue underline-offset-4 hover:underline disabled:opacity-50"
                >
                  Older
                </button>
              </div>
            )}
          </Section>
        </>
      }
    >
      <Tabs value={tab} onValueChange={(value) => {
        setTab(value as LabTab);
        setAnalysisError(null);
      }} className="min-w-0 gap-3">
        <TabsList aria-label="Analysis tools" className="max-w-full overflow-x-auto px-1">
          <TabsTrigger value="regression">Regression</TabsTrigger>
          <TabsTrigger value="statistics">Statistics</TabsTrigger>
          <TabsTrigger value="markov">Markov chain</TabsTrigger>
        </TabsList>

        <TabsContent value="regression">
          <Section title="Result" description="Least-squares fit for the two series.">
            {regResult ? (
              <StatStrip
                items={[
                  { label: 'Slope', value: regResult.slope.toFixed(4) },
                  { label: 'Intercept', value: regResult.intercept.toFixed(2) },
                  { label: 'R²', value: regResult.r2.toFixed(4) },
                  { label: 'Points', value: regResult.n },
                ]}
              />
            ) : (
              <p className="py-4 text-xs text-muted-foreground">Run the regression to see the fit.</p>
            )}
          </Section>
        </TabsContent>

        <TabsContent value="statistics">
          <Section title="Result" description="Summary of the input series.">
            {statsResult ? (
              <StatStrip
                items={[
                  { label: 'Mean', value: statsResult.mean.toFixed(2) },
                  { label: 'Median', value: statsResult.median.toFixed(2) },
                  { label: 'Std dev', value: statsResult.stddev.toFixed(2) },
                  { label: 'Variance', value: statsResult.variance.toFixed(2) },
                  { label: 'Min', value: statsResult.min },
                  { label: 'Max', value: statsResult.max },
                  { label: 'n', value: statsResult.n },
                ]}
              />
            ) : (
              <p className="py-4 text-xs text-muted-foreground">Calculate to see the summary.</p>
            )}
          </Section>
        </TabsContent>

        <TabsContent value="markov">
          <Section title="Result" description="Predicted next state and transition matrix.">
            {markovResult ? (
              <>
                <StatStrip items={[{ label: 'Predicted next state', value: markovResult.nextFromLast }]} />
                <Table className="mt-5">
                  <TableHeader>
                    <TableRow>
                      <TableHead>From / to</TableHead>
                      {markovResult.states.map((s) => (
                        <TableHead
                          key={s}
                          className={cn(
                            'text-right',
                            s === markovResult.nextFromLast && 'font-semibold text-foreground'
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
                        <TableCell className="text-sm font-medium">{markovResult.states[i]}</TableCell>
                        {row.map((prob, j) => (
                          <TableCell
                            key={j}
                            className={cn(
                              'text-right text-xs tabular-nums',
                              markovResult.states[j] === markovResult.nextFromLast && 'font-semibold'
                            )}
                            style={{
                              background: `color-mix(in oklch, var(--accent-blue) ${Math.round(prob * 100)}%, transparent)`,
                            }}
                          >
                            {(prob * 100).toFixed(1)}%
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </>
            ) : (
              <p className="py-4 text-xs text-muted-foreground">Run the analysis to see the matrix.</p>
            )}
          </Section>
        </TabsContent>
      </Tabs>

      <Section title="Recent jobs" description={jobsData ? `${jobs.length} logged` : undefined} fill>
        {jobsError ? (
          <p role="alert" className="text-sm text-destructive">Recent jobs could not be loaded.</p>
        ) : jobsLoading && !jobsData ? (
          <Skeleton className="h-12 w-full" />
        ) : jobs.length === 0 ? (
          <EmptyState title="No analysis jobs yet" description="Run an analysis to see it logged here." />
        ) : (
          <div className="divide-y">
            {jobs.map((j) => (
              <div key={j.id} className="flex items-baseline gap-4 py-3 first:pt-0">
                <span className="shrink-0 text-sm font-medium">{j.type}</span>
                <span className="hidden min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground sm:block">
                  {j.outputJson}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {new Date(j.createdAt).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </PageBody>
  );
}
