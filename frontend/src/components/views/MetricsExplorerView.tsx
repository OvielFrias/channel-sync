import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { Play, RotateCcw } from 'lucide-react';
import { GET_CLIENTS, GET_INTEGRATIONS, GET_METRICS } from '../../lib/graphql';
import type { Client, Integration, Metric } from '../../types';
import { formatCurrency } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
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

export function MetricsExplorerView() {
  const [selectedClientId, setSelectedClientId] = useState('');
  const [selectedIntegrationId, setSelectedIntegrationId] = useState('');
  const [metricKey, setMetricKey] = useState('ad_spend');
  const [granularity, setGranularity] = useState('day');
  const [attributionKey, setAttributionKey] = useState('none');
  const [currency, setCurrency] = useState('USD');
  const [isMock, setIsMock] = useState(false);

  const [from, setFrom] = useState(() => iso(-30));
  const [to, setTo] = useState(() => iso(1));

  const { data: clientsData } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = clientsData?.clients ?? [];
  const effectiveClientId = selectedClientId || (clients[0]?.id ?? '');

  const { data: intData } = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId: effectiveClientId },
    skip: !effectiveClientId,
  });
  const integrations = intData?.integrations ?? [];
  const effectiveIntegrationId = selectedIntegrationId || (integrations[0]?.id ?? '');

  const handleMetricKeyChange = (key: string) => {
    setMetricKey(key);
    if (key === 'impressions' || key === 'clicks' || key === 'order_count') {
      setCurrency('');
    } else {
      setCurrency('USD');
    }

    if (key === 'conversions' || key === 'conversion_value') {
      setAttributionKey('purchase:7d-click:1d-view:impression-time');
    } else {
      setAttributionKey('none');
    }

    if (key === 'order_revenue' || key === 'order_count' || key === 'discount_amount' || key === 'refund_amount') {
      setGranularity('event');
    } else {
      setGranularity('day');
    }
  };

  const resetFilters = () => {
    setSelectedClientId('');
    setSelectedIntegrationId('');
    setMetricKey('ad_spend');
    setGranularity('day');
    setAttributionKey('none');
    setCurrency('USD');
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
    skip: !effectiveIntegrationId,
    fetchPolicy: 'network-only',
  });

  const metrics = metricsData?.metrics ?? [];

  return (
    <div className="space-y-6">
      {/* Query filters */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">Query parameters</CardTitle>
          <CardDescription>
            Inspect normalized <code className="font-mono">Metric</code> records directly from the
            database.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-2">
              <Label htmlFor="metric-client">Client</Label>
              <Select
                id="metric-client"
                value={effectiveClientId}
                onChange={(e) => {
                  setSelectedClientId(e.target.value);
                  setSelectedIntegrationId('');
                }}
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-integration">Integration</Label>
              <Select
                id="metric-integration"
                value={effectiveIntegrationId}
                onChange={(e) => setSelectedIntegrationId(e.target.value)}
              >
                {integrations.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.platform} ({i.sourceAccountId})
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-key">Metric key</Label>
              <Select
                id="metric-key"
                value={metricKey}
                onChange={(e) => handleMetricKeyChange(e.target.value)}
              >
                <option value="ad_spend">ad_spend (Meta - Money)</option>
                <option value="order_revenue">order_revenue (Shopify - Money)</option>
                <option value="conversion_value">conversion_value (Meta - Money)</option>
                <option value="conversions">conversions (Meta - Decimal Count)</option>
                <option value="impressions">impressions (Meta - Integer Count)</option>
                <option value="clicks">clicks (Meta - Integer Count)</option>
                <option value="discount_amount">discount_amount (Shopify - Money)</option>
                <option value="order_count">order_count (Shopify - Integer Count)</option>
                <option value="refund_amount">refund_amount (Shopify - Money)</option>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-granularity">Granularity</Label>
              <Input
                id="metric-granularity"
                value={granularity}
                onChange={(e) => setGranularity(e.target.value)}
                placeholder="day | event"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-attribution">Attribution key</Label>
              <Input
                id="metric-attribution"
                value={attributionKey}
                onChange={(e) => setAttributionKey(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-currency">Currency</Label>
              <Input
                id="metric-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                placeholder="USD"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-from">From (ISO timestamp)</Label>
              <Input id="metric-from" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-to">To (ISO timestamp)</Label>
              <Input id="metric-to" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>

            <div className="flex items-center gap-2 pt-1 sm:pt-6">
              <input
                id="metric-ismock"
                type="checkbox"
                checked={isMock}
                onChange={(e) => setIsMock(e.target.checked)}
                className="size-4 rounded accent-primary"
              />
              <Label htmlFor="metric-ismock" className="font-normal">
                Include isMock fixtures
              </Label>
            </div>
          </div>

          {metricsError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              {metricsError.message}
            </div>
          )}

          <div className="flex flex-col gap-3 sm:flex-row">
            <Button onClick={() => refetch()}>
              <Play className="size-4" />
              Run query
            </Button>
            <Button variant="outline" onClick={resetFilters}>
              <RotateCcw className="size-4" />
              Reset
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Results */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <CardTitle className="text-base font-semibold">Observations</CardTitle>
              <CardDescription>
                Stored as scaled BigInt integers; the formatted decimal applies the 10^scale factor.
              </CardDescription>
            </div>
            <Badge variant="secondary">{metrics.length} observations</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {metricsLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          ) : metrics.length === 0 ? (
            <EmptyState
              title="No metrics found"
              description="No observations match these parameters. Try toggling isMock fixtures or syncing data first."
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
                  <TableHead className="text-center">isMock</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {metrics.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="font-mono">{m.metricKey}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {new Date(m.periodStart).toLocaleDateString()}{' '}
                      {new Date(m.periodStart).toLocaleTimeString()}
                    </TableCell>
                    <TableCell className="text-right font-mono font-medium tabular-nums">
                      {m.unit === 'money'
                        ? formatCurrency(Number(unscale(m.valueScaled, m.scale)), 2)
                        : unscale(m.valueScaled, m.scale)}
                    </TableCell>
                    <TableCell className="text-center text-muted-foreground">
                      {m.unit} {m.currency}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {m.granularity}
                    </TableCell>
                    <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground md:table-cell">
                      {m.valueScaled}
                    </TableCell>
                    <TableCell className="hidden text-center font-mono tabular-nums text-muted-foreground md:table-cell">
                      {m.scale}
                    </TableCell>
                    <TableCell className="hidden font-mono text-muted-foreground lg:table-cell">
                      {m.sourceKey}
                    </TableCell>
                    <TableCell className="text-center">
                      <Badge variant={m.isMock ? 'warning' : 'secondary'}>
                        {m.isMock ? 'Mock' : 'Live'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
