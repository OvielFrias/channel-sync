import { useState, type ReactNode } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { ChevronDown } from 'lucide-react';
import { GET_META_INSIGHTS, SYNC_META_INSIGHTS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { MetaAdsInsight } from '../../types';
import { cn, formatCurrency } from '@/lib/utils';
import { PageBody } from '@/components/ui/page-layout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TrendOverlayChart, type DailyPoint } from '@/components/TrendOverlayChart';
import { MetaConnectionSection } from '../MetaConnectionSection';

function shortDate(iso: string) {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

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

/** Compact definition row: muted label left, mono value right, hairline separated. */
function DefRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 first:pt-0 last:pb-0">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right font-mono text-sm tabular-nums">{value}</span>
    </div>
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
  const cpc = totalClicks > 0 ? totalSpend / totalClicks : 0;
  const cpm = totalImpr > 0 ? (totalSpend / totalImpr) * 1000 : 0;
  const convRate = totalClicks > 0 ? (totalConv / totalClicks) * 100 : 0;
  const avgDailySpend = insights.length > 0 ? totalSpend / insights.length : 0;

  const chartPoints: DailyPoint[] = [...insights]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((row) => ({
      date: row.date,
      label: shortDate(row.date),
      spend: row.spend,
      revenue: row.conversionValue,
      roas: row.roas,
    }));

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
    <>
      <StatStrip
        items={[
          { label: 'Spend', value: formatCurrency(totalSpend) },
          { label: 'Conv. value', value: formatCurrency(totalVal) },
          { label: 'ROAS', value: `${blendedRoas.toFixed(2)}x` },
          { label: 'CPA', value: formatCurrency(avgCpa, 2) },
        ]}
      />

      <PageBody
        aside={
          <>
            <Section fill title="Delivery" description="Secondary totals for the synced period.">
              <div className="divide-y">
                <DefRow label="Impressions" value={totalImpr.toLocaleString()} />
                <DefRow label="Clicks" value={totalClicks.toLocaleString()} />
                <DefRow label="CTR" value={`${ctr.toFixed(2)}%`} />
                <DefRow label="Conversions" value={totalConv.toLocaleString()} />
                <DefRow label="CPC" value={formatCurrency(cpc, 2)} />
                <DefRow label="CPM" value={formatCurrency(cpm, 2)} />
                <DefRow label="Conversion rate" value={`${convRate.toFixed(2)}%`} />
                <DefRow label="Avg daily spend" value={formatCurrency(avgDailySpend, 2)} />
              </div>
            </Section>

            {isAdmin && <MetaConnectionSection />}

            {isAdmin && (
              <Section title="Sync" description="Import the latest Meta insight rows into normalized metrics.">
                {syncStatus && <StatusNote tone={syncStatus.tone}>{syncStatus.text}</StatusNote>}
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <div className="w-full space-y-1.5">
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

            <details className="group border-t pt-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
                <span>
                  Raw response
                  <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{insights.length} records</span>
                </span>
                <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="mt-3">
                <pre className="max-h-48 overflow-auto font-mono text-xs text-muted-foreground">
                  {JSON.stringify(insights, null, 2)}
                </pre>
              </div>
            </details>
          </>
        }
      >
        <div className="hidden fhd:contents">
          <Section
            title="Spend vs conversion value"
            description="Meta spend (bars) and Meta-reported conversion value (line)."
          >
            <TrendOverlayChart data={chartPoints} />
          </Section>
        </div>

        <Section
          title="Daily totals"
          fill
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
            <p className="py-8 text-center text-sm text-muted-foreground">
              No Meta Ads insights yet. Connect an account and sync to see daily totals.
            </p>
          ) : (
            <Table className="text-xs [&_td]:px-2 [&_td]:py-1.5 [&_th]:h-8 [&_th]:px-2">
              <TableHeader className="sticky top-0 bg-background">
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Spend</TableHead>
                  <TableHead className="text-right">Impressions</TableHead>
                  <TableHead className="text-right">Clicks</TableHead>
                  <TableHead className="text-right">Conversions</TableHead>
                  <TableHead className="text-right">Conv. value</TableHead>
                  <TableHead className="text-right">ROAS</TableHead>
                  <TableHead className="text-right">CPA</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {insights.map((row) => (
                  <TableRow key={row.date}>
                    <TableCell className="whitespace-nowrap font-medium">{shortDate(row.date)}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{formatCurrency(row.spend, 2)}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                      {row.impressions.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                      {row.clicks.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {row.conversions.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatCurrency(row.conversionValue, 2)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{row.roas.toFixed(2)}x</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{formatCurrency(row.cpa, 2)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>
      </PageBody>
    </>
  );
}
