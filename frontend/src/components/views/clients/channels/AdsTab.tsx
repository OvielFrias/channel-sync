import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { GET_META_INSIGHTS, SYNC_META_INSIGHTS } from '@/lib/graphql';
import { navigate } from '@/lib/router';
import { useAuth } from '@/context/AuthContext';
import { formatCurrency } from '@/lib/utils';
import type { Integration, MetaAdsInsight } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { StatStrip } from '@/components/ui/stat-strip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TrendOverlayChart, type DailyPoint } from '@/components/TrendOverlayChart';
import {
  connectionBadgeVariant,
  connectionLabel,
  shortAccountLabel,
} from './channel-utils';
import { AccountSelector, ChannelStatusCard, EmptyPlatformPrompt, StatusNote } from './shared';

function shortDate(iso: string) {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function MetaRowsCollector({
  integration,
  onData,
}: {
  integration: Integration;
  onData: (id: string, rows: MetaAdsInsight[], loading: boolean, error?: Error) => void;
}) {
  const enabled =
    integration.connectionStatus === 'connected' ||
    integration.connectionStatus === 'not_registered';

  const { data, loading, error } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(
    GET_META_INSIGHTS,
    {
      variables: { integrationId: integration.id },
      skip: !enabled,
      fetchPolicy: 'network-only',
    },
  );

  useEffect(() => {
    onData(integration.id, data?.metaAdsInsights ?? [], loading, error as Error | undefined);
  }, [integration.id, data?.metaAdsInsights, loading, error, onData]);

  return null;
}

/**
 * Common dashboard visualisations: compact stat strip, daily chart, and scrollable table.
 */
function AdsDashboard({
  insights,
  loading,
  error,
}: {
  insights: MetaAdsInsight[];
  loading: boolean;
  error?: Error;
}) {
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

  const hasMock = insights.some((row) => row.isMock);

  const chartPoints: DailyPoint[] = [...insights]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((row) => ({
      date: row.date,
      label: shortDate(row.date),
      spend: row.spend,
      revenue: row.conversionValue,
      roas: row.roas,
    }));

  const tableRows = [...insights].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <>
      {/* Compact Stat Strip */}
      <StatStrip
        items={[
          { label: 'Spend', value: formatCurrency(totalSpend) },
          { label: 'Impressions', value: totalImpr.toLocaleString() },
          { label: 'Clicks', value: totalClicks.toLocaleString() },
          { label: 'CTR', value: `${ctr.toFixed(2)}%` },
          { label: 'CPC', value: formatCurrency(cpc, 2) },
          { label: 'CPM', value: formatCurrency(cpm, 2) },
          { label: 'Conversions', value: totalConv.toLocaleString() },
          { label: 'CPA', value: formatCurrency(avgCpa, 2) },
          { label: 'Meta ROAS', value: `${blendedRoas.toFixed(2)}x` },
        ]}
        className="grid-cols-3 sm:grid-cols-5 lg:grid-cols-9"
      />

      {/* Spend vs Conversion Value Daily Chart */}
      <Section
        title="Spend vs conversion value"
        description="Meta spend (bars) and Meta-reported conversion value (line)."
      >
        <TrendOverlayChart data={chartPoints} />
      </Section>

      {/* Daily Table in internal scroll area */}
      <Section
        title="Daily totals"
        fill
        action={hasMock ? <Badge variant="warning">Sample data</Badge> : undefined}
        description={
          hasMock
            ? 'ROAS and CPA are calculated for each day. Sample data shown.'
            : 'ROAS and CPA are calculated for each day.'
        }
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
            No Meta Ads insights found for this period.
          </p>
        ) : (
          <div className="overflow-y-auto max-h-[480px] rounded-md border">
            <Table className="text-xs [&_td]:px-3 [&_td]:py-2 [&_th]:h-9 [&_th]:px-3">
              <TableHeader className="sticky top-0 bg-background z-10 shadow-xs">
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
                {tableRows.map((row) => (
                  <TableRow key={row.date}>
                    <TableCell className="whitespace-nowrap font-medium">
                      {shortDate(row.date)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatCurrency(row.spend, 2)}
                    </TableCell>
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
                    <TableCell className="text-right font-mono tabular-nums">
                      {row.roas.toFixed(2)}x
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatCurrency(row.cpa, 2)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Section>
    </>
  );
}

/**
 * Single Meta account view.
 */
function SingleMetaView({
  integration,
  from,
  to,
  toolbar,
}: {
  integration: Integration;
  from: string;
  to: string;
  toolbar: React.ReactNode;
}) {
  const enabled =
    integration.connectionStatus === 'connected' ||
    integration.connectionStatus === 'not_registered';

  const { data, loading, error } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(
    GET_META_INSIGHTS,
    {
      variables: { integrationId: integration.id },
      skip: !enabled,
      fetchPolicy: 'network-only',
    },
  );

  const raw = data?.metaAdsInsights ?? [];
  const filtered = raw.filter((r) => {
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  });

  const isNotRegistered = integration.connectionStatus === 'not_registered';
  const isDisconnected = !enabled;

  return (
    <div className="space-y-5">
      {toolbar}

      {isNotRegistered && (
        <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={connectionBadgeVariant(integration.connectionStatus)}>
                {connectionLabel(integration.connectionStatus)}
              </Badge>
              <span className="text-sm font-medium">Showing stored data</span>
            </div>
            <p className="max-w-prose text-sm text-muted-foreground">
              Add the agency Meta token in Settings → Connections to sync new data.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => navigate('/settings/connections')}
          >
            Manage in Settings
          </Button>
        </div>
      )}

      {isDisconnected ? (
        <ChannelStatusCard integration={integration} />
      ) : (
        <AdsDashboard insights={filtered} loading={loading} error={error as Error | undefined} />
      )}
    </div>
  );
}

/**
 * Aggregated Meta accounts view when "All" is active.
 */
function AllMetaView({
  integrations,
  from,
  to,
  toolbar,
}: {
  integrations: Integration[];
  from: string;
  to: string;
  toolbar: React.ReactNode;
}) {
  const [multiData, setMultiData] = useState<
    Record<string, { rows: MetaAdsInsight[]; loading: boolean; error?: Error }>
  >({});

  const handleCollectorData = useCallback(
    (id: string, rows: MetaAdsInsight[], loading: boolean, error?: Error) => {
      setMultiData((prev) => {
        const cur = prev[id];
        if (cur && cur.rows === rows && cur.loading === loading && cur.error === error) {
          return prev;
        }
        return { ...prev, [id]: { rows, loading, error } };
      });
    },
    [],
  );

  const eligible = integrations.filter(
    (i) => i.connectionStatus === 'connected' || i.connectionStatus === 'not_registered',
  );

  const loading = eligible.some((i) => multiData[i.id]?.loading);
  const error = eligible.map((i) => multiData[i.id]?.error).find(Boolean);

  // Sum rows per day
  const dayMap = new Map<string, MetaAdsInsight>();
  for (const intg of eligible) {
    const rows = multiData[intg.id]?.rows ?? [];
    for (const row of rows) {
      const existing = dayMap.get(row.date);
      if (!existing) {
        dayMap.set(row.date, { ...row });
      } else {
        existing.spend += row.spend;
        existing.impressions += row.impressions;
        existing.clicks += row.clicks;
        existing.conversions += row.conversions;
        existing.conversionValue += row.conversionValue;
        existing.isMock = existing.isMock || row.isMock;
        existing.roas = existing.spend > 0 ? existing.conversionValue / existing.spend : 0;
        existing.cpa = existing.conversions > 0 ? existing.spend / existing.conversions : 0;
      }
    }
  }

  const rawInsights = Array.from(dayMap.values());
  const filtered = rawInsights.filter((r) => {
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  });

  const allNotRegistered =
    eligible.length > 0 && eligible.every((i) => i.connectionStatus === 'not_registered');

  return (
    <div className="space-y-5">
      {eligible.map((intg) => (
        <MetaRowsCollector key={intg.id} integration={intg} onData={handleCollectorData} />
      ))}

      {toolbar}

      {allNotRegistered && (
        <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="destructive">Not registered</Badge>
              <span className="text-sm font-medium">Showing stored data</span>
            </div>
            <p className="max-w-prose text-sm text-muted-foreground">
              Add the agency Meta token in Settings → Connections to sync new data.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => navigate('/settings/connections')}
          >
            Manage in Settings
          </Button>
        </div>
      )}

      {eligible.length === 0 ? (
        <ChannelStatusCard integration={integrations[0]} />
      ) : (
        <AdsDashboard insights={filtered} loading={loading} error={error} />
      )}
    </div>
  );
}

/**
 * AdsTab: Meta Ads insights with an account selector, compact stat row,
 * spend vs conversion value chart, daily table with internal scrolling,
 * and admin sync control.
 */
export function AdsTab({
  integrations,
  from,
  to,
}: {
  integrations: Integration[];
  from: string;
  to: string;
}) {
  const { isAdmin } = useAuth();
  const metaIntegrations = integrations.filter((i) => i.platform === 'meta_ads');

  const [selectedId, setSelectedId] = useState<string>(
    metaIntegrations.length > 1 ? 'all' : (metaIntegrations[0]?.id ?? ''),
  );
  const [syncStatus, setSyncStatus] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );

  const [syncMeta, { loading: syncing }] = useMutation<{ syncMetaInsights: number }>(
    SYNC_META_INSIGHTS,
  );

  // 1. Empty platform prompt
  if (metaIntegrations.length === 0) {
    return <EmptyPlatformPrompt platform="meta_ads" />;
  }

  // Account selector options
  const accountOptions = [
    { id: 'all', label: 'All' },
    ...metaIntegrations.map((i) => ({
      id: i.id,
      label: shortAccountLabel(i),
    })),
  ];

  const selectedIntegration =
    metaIntegrations.find((i) => i.id === selectedId) || metaIntegrations[0];

  // Determine sync disabled reason
  let syncDisabledReason: string | undefined = undefined;
  if (selectedId === 'all') {
    const hasConnected = metaIntegrations.some((i) => i.connectionStatus === 'connected');
    if (!hasConnected) {
      syncDisabledReason =
        'Add the agency Meta token in Settings → Connections to sync new data.';
    }
  } else if (selectedIntegration?.connectionStatus === 'not_registered') {
    syncDisabledReason =
      'Add the agency Meta token in Settings → Connections to sync new data.';
  } else if (selectedIntegration?.connectionStatus !== 'connected') {
    syncDisabledReason = 'This integration is not connected.';
  }

  const handleSync = async () => {
    try {
      setSyncStatus(null);
      const targets =
        selectedId === 'all'
          ? metaIntegrations.filter((i) => i.connectionStatus === 'connected')
          : selectedIntegration?.connectionStatus === 'connected'
            ? [selectedIntegration]
            : [];

      let totalImported = 0;
      for (const target of targets) {
        const res = await syncMeta({ variables: { integrationId: target.id, isMock: true } });
        totalImported += res.data?.syncMetaInsights ?? 0;
      }

      setSyncStatus({
        tone: 'success',
        text: `Imported ${totalImported} metrics into the database.`,
      });
    } catch (err: any) {
      setSyncStatus({ tone: 'error', text: `Error: ${err.message}` });
    }
  };

  const toolbar = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div className="flex flex-wrap items-center gap-2">
          {metaIntegrations.length > 1 && (
            <AccountSelector
              options={accountOptions}
              value={selectedId}
              onChange={setSelectedId}
            />
          )}
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={handleSync}
              disabled={syncing || Boolean(syncDisabledReason)}
              title={syncDisabledReason}
              className="h-8 text-xs shrink-0"
            >
              {syncing ? 'Syncing…' : 'Sync to metrics'}
            </Button>
          </div>
        )}
      </div>

      {syncStatus && <StatusNote tone={syncStatus.tone}>{syncStatus.text}</StatusNote>}
    </div>
  );

  return selectedId === 'all' ? (
    <AllMetaView
      integrations={metaIntegrations}
      from={from}
      to={to}
      toolbar={toolbar}
    />
  ) : (
    <SingleMetaView
      key={selectedIntegration.id}
      integration={selectedIntegration}
      from={from}
      to={to}
      toolbar={toolbar}
    />
  );
}
