import { useState, type ReactNode } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { ChevronDown } from 'lucide-react';
import { GET_META_INSIGHTS, SYNC_META_INSIGHTS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { MetaAdsInsight } from '../../types';
import { cn, formatCurrency } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { MetaConnectionSection } from '../MetaConnectionSection';

function StatusNote({ tone, children }: { tone: 'success' | 'error'; children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 rounded-md border p-3 text-sm">
      <span
        aria-hidden
        className={cn('size-1.5 shrink-0 rounded-full', tone === 'success' ? 'bg-success' : 'bg-destructive')}
      />
      {children}
    </p>
  );
}

export function MetaAdsView() {
  const { isAdmin } = useAuth();
  const [selectedIntId, setSelectedIntId] = useState('');
  const [syncStatus, setSyncStatus] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const { data, loading, error } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(GET_META_INSIGHTS, {
    fetchPolicy: 'network-only',
  });
  const [syncMeta] = useMutation<{ syncMetaInsights: number }>(SYNC_META_INSIGHTS);

  const insights = data?.metaAdsInsights ?? [];
  const hasMock = insights.some((row) => row.isMock);

  const totalSpend = insights.reduce((acc, r) => acc + r.spend, 0);
  const totalImpr = insights.reduce((acc, r) => acc + r.impressions, 0);
  const totalClicks = insights.reduce((acc, r) => acc + r.clicks, 0);
  const totalConv = insights.reduce((acc, r) => acc + r.conversions, 0);
  const totalVal = insights.reduce((acc, r) => acc + r.conversionValue, 0);
  const blendedRoas = totalSpend > 0 ? totalVal / totalSpend : 0;
  const avgCpa = totalConv > 0 ? totalSpend / totalConv : 0;
  const ctr = totalImpr > 0 ? (totalClicks / totalImpr) * 100 : 0;

  const handleSync = async () => {
    if (!selectedIntId) {
      setSyncStatus({ tone: 'error', text: 'Select a Meta integration first.' });
      return;
    }
    try {
      setSyncStatus(null);
      const res = await syncMeta({ variables: { integrationId: selectedIntId, isMock: true } });
      setSyncStatus({
        tone: 'success',
        text: `Imported ${res.data?.syncMetaInsights ?? 0} metrics into the database.`,
      });
      setTimeout(() => setSyncStatus(null), 4000);
    } catch (err: any) {
      setSyncStatus({ tone: 'error', text: `Error: ${err.message}` });
    }
  };

  return (
    <div className="space-y-6">
      {isAdmin && <MetaConnectionSection />}

      <Section title="Totals" description="Across the date range already imported.">
        <StatStrip
          items={[
            { label: 'Spend', value: formatCurrency(totalSpend) },
            { label: 'Conversion value', value: formatCurrency(totalVal) },
            { label: 'ROAS', value: `${blendedRoas.toFixed(2)}x` },
            { label: 'CPA', value: formatCurrency(avgCpa, 2) },
          ]}
        />
        <p className="mt-5 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>
            Impressions <span className="font-mono tabular-nums text-foreground">{totalImpr.toLocaleString()}</span>
          </span>
          <span>
            Clicks <span className="font-mono tabular-nums text-foreground">{totalClicks.toLocaleString()}</span>
          </span>
          <span>
            CTR <span className="font-mono tabular-nums text-foreground">{ctr.toFixed(2)}%</span>
          </span>
          <span>
            Conversions <span className="font-mono tabular-nums text-foreground">{totalConv.toLocaleString()}</span>
          </span>
        </p>
      </Section>

      <Section
        title="Daily totals"
        description={hasMock ? 'ROAS and CPA are calculated for each day. Sample data shown.' : 'ROAS and CPA are calculated for each day.'}
      >
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : insights.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            No Meta Ads insights yet. Connect an account and sync to see daily totals.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Spend</TableHead>
                <TableHead className="hidden text-right md:table-cell">Impressions</TableHead>
                <TableHead className="hidden text-right md:table-cell">Clicks</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Conversions</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Conv. value</TableHead>
                <TableHead className="text-right">ROAS</TableHead>
                <TableHead className="hidden text-right sm:table-cell">CPA</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {insights.map((row) => (
                <TableRow key={row.date}>
                  <TableCell className="whitespace-nowrap font-medium">{row.date}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{formatCurrency(row.spend, 2)}</TableCell>
                  <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground md:table-cell">
                    {row.impressions.toLocaleString()}
                  </TableCell>
                  <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground md:table-cell">
                    {row.clicks.toLocaleString()}
                  </TableCell>
                  <TableCell className="hidden text-right font-mono tabular-nums sm:table-cell">{row.conversions}</TableCell>
                  <TableCell className="hidden text-right font-mono tabular-nums sm:table-cell">
                    {formatCurrency(row.conversionValue, 2)}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{row.roas.toFixed(2)}x</TableCell>
                  <TableCell className="hidden text-right font-mono tabular-nums sm:table-cell">
                    {formatCurrency(row.cpa, 2)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      {isAdmin && (
        <Section title="Sync" description="Import the latest Meta insight rows into normalized metrics.">
          {syncStatus && <StatusNote tone={syncStatus.tone}>{syncStatus.text}</StatusNote>}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="w-full space-y-1.5 sm:w-72">
              <Label htmlFor="meta-integration">Integration ID</Label>
              <Input
                id="meta-integration"
                placeholder="Target integration ID"
                value={selectedIntId}
                onChange={(e) => setSelectedIntId(e.target.value)}
              />
            </div>
            <Button onClick={handleSync}>Sync to metrics</Button>
          </div>
        </Section>
      )}

      <details className="group border-t pt-5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <span>
            Raw response
            <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{insights.length} records</span>
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="mt-4">
          <pre className="max-h-80 overflow-x-auto font-mono text-xs text-muted-foreground">
            {JSON.stringify(insights, null, 2)}
          </pre>
        </div>
      </details>
    </div>
  );
}
