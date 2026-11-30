import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { Play, RotateCcw } from 'lucide-react';
import { GET_CLIENTS, GET_INTEGRATIONS, GET_METRICS } from '../../lib/graphql';
import { useOrganization } from '../../context/OrganizationContext';
import type { Client, Integration, Metric } from '../../types';
import { METRIC_OPTIONS, type MetricOption } from '@/lib/metric-options';
import { formatConnectionLabel } from '@/lib/connection-label';
import { cn, formatCurrency } from '@/lib/utils';
import { PageBody } from '@/components/ui/page-layout';
import { Section } from '@/components/ui/section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

function iso(offsetDays: number): string {
  return `${new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10)}T00:00:00Z`;
}

function unscale(valueScaled: string, scale: number): string {
  if (scale === 0) return valueScaled;
  const val = BigInt(valueScaled);
  const divisor = 10n ** BigInt(scale);
  const whole = val / divisor;
  const rem = val % divisor;
  if (rem === 0n) return whole.toString();
  const frac = rem.toString().padStart(scale, '0').replace(/0+$/, '');
  return `${whole}.${frac}`;
}

function metricOption(key: string, platform: string): MetricOption | undefined {
  return METRIC_OPTIONS.find((option) => option.key === key && option.platform === platform)
    ?? METRIC_OPTIONS.find((option) => option.platform === platform);
}

/** Default metric (and its granularity, currency and attribution) for a platform. */
function firstSelection(platform: string) {
  const first = METRIC_OPTIONS.find((option) => option.platform === platform);
  return {
    key: first?.key ?? '',
    granularity: first?.granularity ?? 'day',
    currency: first?.currency ?? 'USD',
    attributionKey: first?.attributionKey ?? 'none',
  };
}

export function MetricsExplorerView() {
  const [selectedClientId, setSelectedClientId] = useState('');
  const [selectedIntegrationId, setSelectedIntegrationId] = useState('');
  const [metricSelection, setMetricSelection] = useState(firstSelection(''));
  const [isMock, setIsMock] = useState(false);

  const [from, setFrom] = useState(() => iso(-30));
  const [to, setTo] = useState(() => iso(1));

  const { organizationId, loading: organizationLoading } = useOrganization();
  const { data: clientsData, loading: clientsLoading, error: clientsError } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { organizationId },
    skip: organizationLoading,
  });
  const clients = clientsData?.clients ?? [];
  const effectiveClientId = selectedClientId || (clients[0]?.id ?? '');

  const { data: intData, loading: integrationsLoading, error: integrationsError } = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId: effectiveClientId },
    skip: !effectiveClientId,
  });
  const integrations = intData?.integrations ?? [];
  const effectiveIntegrationId = selectedIntegrationId || (integrations[0]?.id ?? '');
  const integration = integrations.find((item) => item.id === effectiveIntegrationId);
  const platform = integration?.platform ?? '';
  const metricOptions = METRIC_OPTIONS.filter((option) => option.platform === platform);
  const selectionIsValid = metricOptions.some((option) => option.key === metricSelection.key);
  // A metric key belongs to one platform, so a different integration falls back
  // to that platform's first key (and its matching defaults) during render.
  const activeMetricKey = selectionIsValid ? metricSelection.key : metricOptions[0]?.key;
  const metricKey = activeMetricKey ?? '';
  const granularity = selectionIsValid ? metricSelection.granularity : (metricOptions[0]?.granularity ?? 'day');
  const currency = selectionIsValid ? metricSelection.currency : (metricOptions[0]?.currency ?? 'USD');
  const attributionKey = selectionIsValid
    ? metricSelection.attributionKey
    : (metricOptions[0]?.attributionKey ?? 'none');

  const handleMetricKeyChange = (key: string) => {
    const option = metricOption(key, platform);
    if (!option) return;
    setMetricSelection({
      key: option.key,
      granularity: option.granularity,
      currency: option.currency,
      attributionKey: option.attributionKey,
    });
  };

  const resetFilters = () => {
    setSelectedClientId('');
    setSelectedIntegrationId('');
    setMetricSelection(firstSelection(platform));
    setIsMock(false);
    setFrom(iso(-30));
    setTo(iso(1));
  };

  const {
    data: metricsData,
    loading: metricsLoading,
    error: metricsError,
    refetch,
  } = useQuery<{ metrics: Metric[] }>(GET_METRICS, {
    variables: {
      integrationId: effectiveIntegrationId,
      metricKey,
      granularity,
      attributionKey,
      currency,
      from,
      to,
      isMock,
      limit: 100,
    },
    skip: !effectiveIntegrationId || !metricKey,
    fetchPolicy: 'network-only',
  });

  const metrics = metricsData?.metrics ?? [];
  const preparingQuery = organizationLoading || clientsLoading || integrationsLoading;
  const canQuery = !!effectiveIntegrationId && !!metricKey;

  return (
    <PageBody
      aside={
        <Section
          title="Query parameters"
          description="Choose a client, connection, and date range to inspect the stored data."
          fill
        >
          <div className="grid grid-cols-1 gap-y-2.5">
            <div className="space-y-1.5">
              <Label htmlFor="metric-client">Client</Label>
              <Select
                id="metric-client"
                value={effectiveClientId}
                disabled={preparingQuery || clients.length === 0}
                onChange={(e) => {
                  setSelectedClientId(e.target.value);
                  setSelectedIntegrationId('');
                  // The new client's integrations load next; fall back to the
                  // first valid key for whichever platform comes back.
                  setMetricSelection((current) => ({ ...current, key: '' }));
                }}
              >
                {clients.length === 0 && <option value="">{clientsLoading || organizationLoading ? 'Loading clients…' : 'No clients available'}</option>}
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="metric-integration">Integration</Label>
              <Select
                id="metric-integration"
                value={effectiveIntegrationId}
                disabled={preparingQuery || integrations.length === 0}
                onChange={(e) => {
                  const id = e.target.value;
                  const next = integrations.find((item) => item.id === id);
                  setSelectedIntegrationId(id);
                  setMetricSelection(firstSelection(next?.platform ?? ''));
                }}
              >
                {integrations.length === 0 && <option value="">{integrationsLoading ? 'Loading connections…' : 'No connections available'}</option>}
                {integrations.map((i) => (
                  <option key={i.id} value={i.id}>
                    {/* Developer screen: the readable name plus the raw id used by the API. */}
                    {formatConnectionLabel(i)} ({i.platform}, {i.sourceAccountId})
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="metric-key">Metric key</Label>
              <Select
                id="metric-key"
                value={metricKey}
                onChange={(e) => handleMetricKeyChange(e.target.value)}
                disabled={metricOptions.length === 0}
              >
                {metricOptions.length === 0 ? (
                  <option value="">
                    {integration ? 'No metric keys for this platform' : 'Select an integration first'}
                  </option>
                ) : (
                  metricOptions.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))
                )}
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="metric-granularity">Granularity</Label>
                <Input
                  id="metric-granularity"
                  value={granularity}
                  onChange={(e) =>
                    setMetricSelection((current) => ({ ...current, granularity: e.target.value }))
                  }
                  placeholder="day | event"
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="metric-currency">Currency</Label>
                <Input
                  id="metric-currency"
                  value={currency}
                  onChange={(e) =>
                    setMetricSelection((current) => ({ ...current, currency: e.target.value }))
                  }
                  placeholder="USD"
                />
              </div>
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="metric-attribution">Attribution key</Label>
              <Input
                id="metric-attribution"
                value={attributionKey}
                onChange={(e) =>
                  setMetricSelection((current) => ({ ...current, attributionKey: e.target.value }))
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="metric-from">From (ISO timestamp)</Label>
              <Input id="metric-from" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="metric-to">To (ISO timestamp)</Label>
              <Input id="metric-to" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>

            <div className="flex items-center gap-2">
              <input
                id="metric-ismock"
                type="checkbox"
                checked={isMock}
                onChange={(e) => setIsMock(e.target.checked)}
                className="size-4 rounded accent-primary"
              />
              <Label htmlFor="metric-ismock" className="font-normal">
                Show sample observations
              </Label>
            </div>
          </div>

          {(clientsError || integrationsError) && (
            <div role="alert" className="mt-3 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
              {clientsError ? 'Could not load clients.' : 'Could not load connections.'}
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" disabled={!canQuery || preparingQuery || metricsLoading} onClick={() => void refetch().catch(() => {})}>
              <Play className="size-4" />
              Run query
            </Button>
            <Button size="sm" variant="outline" onClick={resetFilters}>
              <RotateCcw className="size-4" />
              Reset
            </Button>
          </div>
        </Section>
      }
    >
      <Section
        title="Observations"
        description="Stored as scaled BigInt integers; the formatted decimal applies the 10^scale factor."
        action={metrics.length > 0 && <span className="text-xs text-muted-foreground">{metrics.length} {metrics.length === 1 ? 'observation' : 'observations'}</span>}
        fill
      >
        {metricsLoading || preparingQuery ? (
          <div className="space-y-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : metricsError ? (
          <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive [overflow-wrap:anywhere]">
            Could not load observations. {metricsError.message}
          </p>
        ) : !canQuery ? (
          <EmptyState title="Choose a connection" description="Select a client with a connection to inspect its metrics." />
        ) : metrics.length === 0 ? (
          <EmptyState
            title="No metrics found"
            description="No observations match these parameters. Check the metric key and date range, or sync this connection first."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Metric key</TableHead>
                <TableHead>Period</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead className="text-center">Unit / currency</TableHead>
                <TableHead className="hidden sm:table-cell">Granularity</TableHead>
                <TableHead className="hidden text-right md:table-cell">valueScaled</TableHead>
                <TableHead className="hidden text-center md:table-cell">Scale</TableHead>
                <TableHead className="hidden lg:table-cell">Source key</TableHead>
                <TableHead className="text-center">Live / mock</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {metrics.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="font-mono text-xs">{m.metricKey}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {new Date(m.periodStart).toLocaleDateString()}{' '}
                    {new Date(m.periodStart).toLocaleTimeString()}
                  </TableCell>
                  <TableCell className="text-right text-sm font-medium tabular-nums">
                    {m.unit === 'money'
                      ? formatCurrency(Number(unscale(m.valueScaled, m.scale)), 2)
                      : unscale(m.valueScaled, m.scale)}
                  </TableCell>
                  <TableCell className="text-center text-xs text-muted-foreground">
                    {m.unit} {m.currency}
                  </TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                    {m.granularity}
                  </TableCell>
                  <TableCell className="hidden text-right text-xs tabular-nums text-muted-foreground md:table-cell">
                    {m.valueScaled}
                  </TableCell>
                  <TableCell className="hidden text-center text-xs tabular-nums text-muted-foreground md:table-cell">
                    {m.scale}
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs text-muted-foreground lg:table-cell">
                    {m.sourceKey}
                  </TableCell>
                  <TableCell className="text-center">
                    <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                      <span
                        aria-hidden
                        className={cn('size-1.5 rounded-full', m.isMock ? 'bg-warning' : 'bg-success')}
                      />
                      {m.isMock ? 'Mock' : 'Live'}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
    </PageBody>
  );
}
