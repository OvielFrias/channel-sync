import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { Sparkles, RefreshCw } from 'lucide-react';
import { GET_META_INSIGHTS, SYNC_META_INSIGHTS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { MetaAdsInsight } from '../../types';
import { cn, formatCurrency } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat } from '@/components/ui/stat';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { MetaConnectionCard } from '../MetaConnectionCard';

export function MetaAdsView() {
  const { isAdmin } = useAuth();
  const [selectedIntId, setSelectedIntId] = useState('');
  const [syncStatus, setSyncStatus] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const { data, loading, error, refetch } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(
    GET_META_INSIGHTS,
    { fetchPolicy: 'network-only' },
  );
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
      {isAdmin && <MetaConnectionCard />}

      {/* KPI summary */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Spend" value={formatCurrency(totalSpend)} />
        <Stat label="Conversion value" value={formatCurrency(totalVal)} />
        <Stat label="ROAS" value={`${blendedRoas.toFixed(2)}x`} />
        <Stat label="CPA" value={formatCurrency(avgCpa, 2)} />
      </div>

      {/* Secondary metrics */}
      <Card>
        <CardContent className="grid grid-cols-2 gap-3 pt-4 sm:grid-cols-4 sm:pt-6">
          {(
            [
              ['Impressions', totalImpr.toLocaleString()],
              ['Clicks', totalClicks.toLocaleString()],
              ['CTR', `${ctr.toFixed(2)}%`],
              ['Conversions', totalConv.toLocaleString()],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <div className="text-xs text-muted-foreground">{label}</div>
              <div className="mt-0.5 font-mono text-sm tabular-nums">{value}</div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Daily totals */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <CardTitle>Daily totals</CardTitle>
                {hasMock && <Badge variant="outline">Sample data</Badge>}
              </div>
              <CardDescription>ROAS and CPA are calculated for each day.</CardDescription>
              <p className="font-mono text-xs text-muted-foreground">query metaAdsInsights</p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              {isAdmin && (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <div className="space-y-1.5">
                    <Label htmlFor="meta-integration">Integration ID</Label>
                    <Input
                      id="meta-integration"
                      placeholder="Target integration ID"
                      value={selectedIntId}
                      onChange={(e) => setSelectedIntId(e.target.value)}
                    />
                  </div>
                  <Button onClick={handleSync}>
                    <Sparkles className="size-4" />
                    Sync to metrics
                  </Button>
                </div>
              )}
              <Button
                variant="outline"
                size="icon-md"
                onClick={() => refetch()}
                aria-label="Refresh insights"
              >
                <RefreshCw className="size-4" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {syncStatus && (
            <p
              className={cn(
                'rounded-lg border p-3 text-sm',
                syncStatus.tone === 'success'
                  ? 'border-success/40 bg-success/10 text-success'
                  : 'border-destructive/40 bg-destructive/10 text-destructive',
              )}
            >
              {syncStatus.text}
            </p>
          )}

          {loading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : error ? (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              {error.message}
            </p>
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
                  <TableHead className="text-right">CPA</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {insights.map((row) => (
                  <TableRow key={row.date}>
                    <TableCell className="whitespace-nowrap font-medium">{row.date}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(row.spend, 2)}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums text-muted-foreground md:table-cell">
                      {row.impressions.toLocaleString()}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums text-muted-foreground md:table-cell">
                      {row.clicks.toLocaleString()}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {row.conversions}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {formatCurrency(row.conversionValue, 2)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.roas.toFixed(2)}x</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(row.cpa, 2)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Raw JSON inspector */}
      <details className="group rounded-xl border bg-card text-card-foreground shadow-xs">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 text-sm font-medium sm:p-6 [&::-webkit-details-marker]:hidden">
          <span>
            Raw response
            <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">
              {insights.length} records
            </span>
          </span>
          <span className="text-xs text-muted-foreground group-open:hidden">Show</span>
          <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
        </summary>
        <div className="px-4 pb-4 sm:px-6 sm:pb-6">
          <pre className="max-h-80 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs">
            {JSON.stringify(insights, null, 2)}
          </pre>
        </div>
      </details>
    </div>
  );
}
