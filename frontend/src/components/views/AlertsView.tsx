import { useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { Check, CircleAlert } from 'lucide-react';
import type { AlertItem } from '@/types';
import { cn, formatCurrency } from '@/lib/utils';
import type { HealthBreaches } from '@/lib/client-health';
import { useClientsHealth } from '@/lib/use-clients-health';
import { parseRangePreset, type DateRangePreset } from '@/lib/date-range';
import { formatAgo } from '@/lib/relative-time';
import { ROUTES } from '@/lib/routes';
import { replaceNavigate } from '@/lib/router';
import { useRules, type RulesSaveState } from '@/context/RulesContext';
import { useOrganization } from '@/context/OrganizationContext';
import { PageHeader } from '@/components/ui/page-header';
import { Page, PageBody } from '@/components/ui/page-layout';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { StatusDot } from '@/components/ui/status-dot';
import { Label } from '@/components/ui/label';
import { Link } from '@/components/ui/link';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { buildAlertFeed } from '@/components/AlertsFeed';
import { StockAlertBadge } from '@/components/StockAlertBadge';
import { StockRulesCard } from '@/components/views/StockRulesCard';
import { OpenDataRequests } from '@/components/OpenDataRequests';
import { stockAlertsByClient } from '@/lib/stock-alerts';

type RuleKey = 'merFloor' | 'roasDrop' | 'cpaCeiling';

interface RuleDefinition {
  key: RuleKey;
  breachKey: keyof HealthBreaches;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  help: string;
}

const RULES: RuleDefinition[] = [
  {
    key: 'merFloor',
    breachKey: 'mer',
    label: 'MER floor',
    min: 0.5,
    max: 5,
    step: 0.1,
    format: (value) => `${value.toFixed(1)}x`,
    help: 'Needs attention when MER is below this.',
  },
  {
    key: 'roasDrop',
    breachKey: 'merDrop',
    label: 'MER drop',
    min: 10,
    max: 50,
    step: 5,
    format: (value) => `${value}%`,
    help: 'Warning when MER falls by at least this much vs the previous period.',
  },
  {
    key: 'cpaCeiling',
    breachKey: 'cpa',
    label: 'CPA ceiling',
    min: 15,
    max: 90,
    step: 5,
    format: (value) => formatCurrency(value),
    help: 'Needs attention when blended CPA is above this.',
  },
];

const SAVE_STATE_TEXT: Record<RulesSaveState, string> = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved',
  error: "Couldn't save — try again",
};

const STATUS_ORDER = { bad: 0, warn: 1, stable: 2 } as const;

const RANGE_DAYS: Record<DateRangePreset, number> = { '7d': 7, '30d': 30, '90d': 90 };

function subscribeToUrl(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener('channel-sync:navigate', listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener('channel-sync:navigate', listener);
  };
}

function getSearchSnapshot() {
  return window.location.search;
}

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return { '--range-pct': `${pct}%` } as CSSProperties;
}

/** Value cell: accent colour when breached. */
function DangerValue({
  value,
  breached,
  tone = 'destructive',
  className,
}: {
  value: string;
  breached: boolean;
  tone?: 'destructive' | 'warning';
  className?: string;
}) {
  return (
    <span
      className={
        'tabular-nums text-sm' +
        (breached ? (tone === 'warning' ? ' text-warning' : ' text-destructive') : '') +
        (className ? ` ${className}` : '')
      }
    >
      {value}
    </span>
  );
}

/** Signed number with a true minus sign, e.g. "+1.45" / "−0.18". */
function signed(value: number, decimals = 2): string {
  return `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(decimals)}`;
}

/** Second line under a value: the distance to its rule threshold, coloured only when breached. */
function Headroom({
  text,
  breached,
  tone = 'destructive',
}: {
  text: string;
  breached: boolean;
  tone?: 'destructive' | 'warning';
}) {
  return (
    <span
      className={
        'mt-0.5 block text-xs tabular-nums' +
        (breached ? (tone === 'warning' ? ' text-warning' : ' text-destructive') : ' text-muted-foreground')
      }
    >
      {text}
    </span>
  );
}

interface AlertGroup {
  clientId: string;
  clientName: string;
  lastDataAt: string | null;
  severity: AlertItem['severity'];
  alerts: AlertItem[];
}

/** Collapse the flat, severity-sorted alert list into one block per client. */
function groupAlerts(alerts: AlertItem[]): AlertGroup[] {
  const groups = new Map<string, AlertGroup>();
  for (const alert of alerts) {
    const group = groups.get(alert.clientId);
    if (group) {
      group.alerts.push(alert);
      if (alert.severity === 'bad') group.severity = 'bad';
      continue;
    }
    groups.set(alert.clientId, {
      clientId: alert.clientId,
      clientName: alert.clientName,
      lastDataAt: alert.lastDataAt,
      severity: alert.severity,
      alerts: [alert],
    });
  }
  return [...groups.values()];
}

export function AlertsView() {
  const { rules, setRules, saveState, canEdit } = useRules();
  const { manages } = useOrganization();

  // Date range lives in the URL so it survives reloads and back/forward.
  const search = useSyncExternalStore(subscribeToUrl, getSearchSnapshot, () => '');
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const activeRange: DateRangePreset = parseRangePreset(searchParams.get('range'));
  const rangeDays = RANGE_DAYS[activeRange];

  const { items, stockAlerts, loading, error, refetch } = useClientsHealth(activeRange);
  const alerts = useMemo(
    () => buildAlertFeed(items, rules, stockAlerts),
    [items, rules, stockAlerts],
  );
  const alertGroups = useMemo(() => groupAlerts(alerts), [alerts]);
  const stockByClient = useMemo(() => stockAlertsByClient(stockAlerts), [stockAlerts]);

  const selectRange = (range: DateRangePreset) => {
    const params = new URLSearchParams(window.location.search);
    if (range === '30d') {
      params.delete('range');
    } else {
      params.set('range', range);
    }
    const qs = params.toString();
    replaceNavigate(`${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const badCount = items.filter((c) => !c.health.noData && c.health.status === 'bad').length;
  const warnCount = items.filter((c) => !c.health.noData && c.health.status === 'warn').length;
  const onTrackCount = items.filter((c) => !c.health.noData && c.health.status === 'stable').length;
  const noDataCount = items.filter((c) => c.health.noData).length;
  // Open stock alerts are their own count: they come from the backend check, not from a rule.
  const openStockCount = alerts.filter((alert) => alert.id.startsWith('stock:')).length;

  const sortedItems = useMemo(
    () =>
      [...items].sort((a, b) => {
        // Clients without data can't be judged, so they sit below the evaluated rows.
        if (a.health.noData !== b.health.noData) return a.health.noData ? 1 : -1;
        return (
          STATUS_ORDER[a.health.status] - STATUS_ORDER[b.health.status] ||
          a.client.name.localeCompare(b.client.name)
        );
      }),
    [items],
  );

  const saveText = saveState !== 'idle' ? SAVE_STATE_TEXT[saveState] : null;
  const countsUnavailable = Boolean(error) || (loading && items.length === 0);

  return (
    <Page className="lg:flex-none">
      <PageHeader
        title="Alerts"
        description={`Review client alerts from the last ${rangeDays} days and manage thresholds.`}
        actions={
          <div
            role="group"
            aria-label="Date range"
            className="inline-flex items-center rounded-md border bg-muted/30 p-0.5 text-xs"
          >
            {(['7d', '30d', '90d'] as const).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={activeRange === r}
                onClick={() => selectRange(r)}
                className={cn(
                  'min-h-8 rounded-sm px-3 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  activeRange === r
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {r.toUpperCase()}
              </button>
            ))}
          </div>
        }
      />

      <StatStrip
        items={[
          { label: 'Needs attention', value: badCount },
          { label: 'Warning', value: warnCount },
          { label: 'Low stock alerts', value: openStockCount },
          { label: 'On track', value: onTrackCount },
          { label: 'No data', value: noDataCount },
        ].map(({ label, value }) => ({ label, value: countsUnavailable ? '—' : value.toLocaleString() }))}
      />

      <PageBody
        className="lg:flex-none lg:grid-rows-none lg:items-start"
        aside={
          <>
            <Section
              title="Rules"
              description={
                canEdit
                  ? 'Changes re-evaluate every client immediately.'
                  : 'Only admins can change rules.'
              }
              action={
                saveText ? (
                  <span
                    role="status"
                    className={cn(
                      'text-xs',
                      saveState === 'error' ? 'text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {saveText}
                  </span>
                ) : undefined
              }
            >
              <div className="divide-y">
                {RULES.map((rule) => {
                  const value = rules[rule.key];
                  const breaching = items
                    .filter((item) => item.health.breaches[rule.breachKey])
                    .map((item) => item.client.name);
                  return (
                    <div key={rule.key} className="py-3 first:pt-0 last:pb-0">
                      <div className="flex items-center justify-between gap-3">
                        <Label htmlFor={`rule-${rule.key}`}>{rule.label}</Label>
                        <span className="shrink-0 rounded bg-muted px-2 py-0.5 text-sm font-medium tabular-nums">{rule.format(value)}</span>
                      </div>
                      <p id={`rule-help-${rule.key}`} className="mt-0.5 text-xs text-muted-foreground">{rule.help}</p>
                      <input
                        id={`rule-${rule.key}`}
                        type="range"
                        min={rule.min}
                        max={rule.max}
                        step={rule.step}
                        value={value}
                        aria-describedby={`rule-help-${rule.key}`}
                        aria-valuetext={rule.format(value)}
                        disabled={!canEdit}
                        onChange={(event) =>
                          canEdit && setRules({ ...rules, [rule.key]: Number(event.target.value) })
                        }
                        style={rangeStyle(value, rule.min, rule.max)}
                        className="threshold-range mt-2 w-full disabled:cursor-not-allowed disabled:opacity-60"
                      />
                      <p className="mt-1.5 break-words text-xs text-muted-foreground">
                        {breaching.length > 0 ? `Breaching now: ${breaching.join(', ')}` : 'No clients'}
                      </p>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                Low-stock alerts are opened by the scheduled check from your Shopify stock, not from these thresholds.
              </p>
            </Section>
            {manages && (
              <Section
                title="Low-stock thresholds"
                description="Per client, with optional per-product overrides for the daily stock check."
              >
                <StockRulesCard clients={items.map((item) => item.client)} canEdit={manages} />
              </Section>
            )}
          </>
        }
      >
        <OpenDataRequests />
        <Section
          title="Active alerts"
          description="Grouped by client, with the most urgent first."
        >
          {error ? (
            <div role="alert">
              <EmptyState
                className="py-8"
                icon={<CircleAlert aria-hidden />}
                title="Could not load client alerts"
                action={<Button variant="outline" size="sm" onClick={() => void refetch().catch(() => {})}>Try again</Button>}
              />
            </div>
          ) : loading && items.length === 0 ? (
            <div aria-busy className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              className="py-8"
              title="No connected clients to evaluate yet."
              action={<Button asChild variant="outline" size="sm"><Link href={ROUTES.clients}>View clients</Link></Button>}
            />
          ) : alertGroups.length === 0 && noDataCount === items.length ? (
            <EmptyState
              className="py-8"
              title="No client data in this date range"
              description="Try a longer date range or check your client connections."
            />
          ) : alertGroups.length === 0 ? (
            <EmptyState
              className="py-8"
              icon={<Check aria-hidden className="text-success" />}
              title="No client is breaking a rule."
            />
          ) : (
            <ul className="divide-y">
              {alertGroups.map((group) => {
                const ago = formatAgo(group.lastDataAt);
                const groupStock = stockByClient.get(group.clientId) ?? [];
                return (
                  <li key={group.clientId} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                        <StatusDot status={group.severity} dotOnly className="shrink-0" />
                        <Link
                          href={ROUTES.clientDetail(group.clientId)}
                          className="min-w-0 break-words text-sm font-medium hover:underline"
                        >
                          {group.clientName}
                        </Link>
                        {groupStock.length > 0 && (
                          <StockAlertBadge count={groupStock.length} className="shrink-0" />
                        )}
                      </div>
                      {ago && (
                        <span className="shrink-0 text-xs text-muted-foreground">Data as of {ago}</span>
                      )}
                    </div>
                    <ul className="mt-1 space-y-1.5 pl-4">
                      {group.alerts.map((alert) => (
                        <li key={alert.id} className="break-words text-sm">
                          <span
                            className={cn(
                              'font-medium',
                              alert.severity === 'bad' ? 'text-destructive' : 'text-warning',
                            )}
                          >
                            {alert.title}
                          </span>
                          <span className="text-muted-foreground">
                            {' · '}
                            <span className="tabular-nums">{alert.message}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="All clients" description="Status and performance against your thresholds.">
          {error ? (
            <p className="py-4 text-sm text-muted-foreground">Couldn&apos;t load clients.</p>
          ) : loading && items.length === 0 ? (
            <div aria-busy className="space-y-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : items.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">No connected clients to evaluate yet.</p>
          ) : (
            <>
              <ul className="divide-y sm:hidden">
                {sortedItems.map(({ client, summary, health }) => {
                  const mer = health.noData ? null : summary.totals.mer;
                  const cpa = health.noData ? null : summary.totals.blendedCpa;
                  return (
                    <li key={client.id} className={cn('py-2 first:pt-0', health.noData && 'opacity-60')}>
                      <Link
                        href={ROUTES.clientDetail(client.id)}
                        className="block truncate text-sm font-medium text-foreground"
                      >
                        {client.name}
                      </Link>
                      <div className="mt-1 flex items-center gap-1.5">
                        <StatusDot status={health.status} noData={health.noData} />
                      </div>
                      <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                        MER{' '}
                        <DangerValue
                          className="text-xs"
                          value={mer != null ? `${mer.toFixed(2)}x` : '—'}
                          breached={!health.noData && (health.breaches.mer || health.breaches.merDrop)}
                        />
                        {' · '}
                        CPA{' '}
                        <DangerValue
                          className="text-xs"
                          value={cpa != null ? formatCurrency(cpa, 2) : '—'}
                          breached={!health.noData && health.breaches.cpa}
                        />
                      </p>
                      {(stockByClient.get(client.id)?.length ?? 0) > 0 && (
                        <StockAlertBadge count={stockByClient.get(client.id)?.length} className="mt-1" />
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="hidden sm:block">
                <Table aria-label="Client rule status">
                  <TableHeader>
                    <TableRow className="[&_th]:h-8 [&_th]:px-2 sm:[&_th]:px-3">
                      <TableHead className="pl-0">Client</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">MER</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">CPA</TableHead>
                      <TableHead className="hidden text-right lg:table-cell">Spend</TableHead>
                      <TableHead className="pr-0 text-right">Revenue</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sortedItems.map(({ client, summary, health }) => {
                      const mer = health.noData ? null : summary.totals.mer;
                      const cpa = health.noData ? null : summary.totals.blendedCpa;
                      const spend = summary.totals.spend;
                      const revenue = summary.totals.revenue;
                      const clientStock = stockByClient.get(client.id) ?? [];

                      return (
                        <TableRow
                          key={client.id}
                          className={cn('[&_td]:px-2 [&_td]:py-2 sm:[&_td]:px-3', health.noData && 'opacity-60')}
                        >
                          <TableCell className="max-w-36 truncate pl-0 font-medium">
                            <Link href={ROUTES.clientDetail(client.id)}>{client.name}</Link>
                            {clientStock.length > 0 && (
                              <StockAlertBadge count={clientStock.length} className="mt-1 font-normal" />
                            )}
                          </TableCell>
                          <TableCell>
                            <StatusDot status={health.status} noData={health.noData} />
                          </TableCell>
                          <TableCell className="text-right">
                            <DangerValue
                              value={mer != null ? `${mer.toFixed(2)}x` : '—'}
                              breached={!health.noData && (health.breaches.mer || health.breaches.merDrop)}
                            />
                            {mer != null && (
                              <Headroom text={signed(mer - rules.merFloor)} breached={health.breaches.mer} />
                            )}
                          </TableCell>
                          <TableCell className="hidden text-right sm:table-cell">
                            <DangerValue
                              value={cpa != null ? formatCurrency(cpa, 2) : '—'}
                              breached={!health.noData && health.breaches.cpa}
                            />
                            {cpa != null && (
                              <Headroom
                                text={
                                  cpa > rules.cpaCeiling
                                    ? `+${formatCurrency(cpa - rules.cpaCeiling, 2)} over`
                                    : `${formatCurrency(rules.cpaCeiling - cpa, 2)} under`
                                }
                                breached={health.breaches.cpa}
                              />
                            )}
                          </TableCell>
                          <TableCell className="hidden text-right tabular-nums text-muted-foreground lg:table-cell">
                            {health.noData ? '—' : formatCurrency(spend)}
                          </TableCell>
                          <TableCell className="pr-0 text-right tabular-nums text-muted-foreground">
                            {health.noData ? '—' : formatCurrency(revenue)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </Section>
      </PageBody>
    </Page>
  );
}
