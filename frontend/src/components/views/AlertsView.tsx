import type { CSSProperties } from 'react';
import type { ThresholdRules } from '@/types';
import { cn, formatCurrency } from '@/lib/utils';
import { MER_FLOOR, type HealthBreaches } from '@/lib/client-health';
import { useClientsHealth } from '@/lib/use-clients-health';
import { useRules } from '@/context/RulesContext';
import { PageHeader } from '@/components/ui/page-header';
import { Page, PageBody } from '@/components/ui/page-layout';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { StatusDot } from '@/components/ui/status-dot';
import { BarList } from '@/components/ui/bar-list';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AlertFeed, buildAlerts } from '@/components/AlertsFeed';

type RuleKey = keyof ThresholdRules;

interface RuleDefinition {
  key: RuleKey;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  help: string;
}

const RULES: RuleDefinition[] = [
  {
    key: 'roasDrop',
    label: 'MER drop',
    min: 10,
    max: 50,
    step: 5,
    format: (value) => `${value}%`,
    help: 'Triggers action if MER falls by more than this vs previous period.',
  },
  {
    key: 'cpaCeiling',
    label: 'CPA ceiling',
    min: 15,
    max: 90,
    step: 5,
    format: (value) => formatCurrency(value),
    help: 'Triggers a critical alert when a client CPA breaches this ceiling.',
  },
  {
    key: 'stockDays',
    label: 'Stock warning',
    min: 5,
    max: 30,
    step: 1,
    format: (value) => `${value}d`,
    help: 'Coming soon — needs inventory sync',
  },
];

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
        'font-mono tabular-nums text-sm' +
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

export function AlertsView() {
  const { rules, setRules } = useRules();
  const { items, loading } = useClientsHealth('30d');
  const alerts = buildAlerts(items, rules);

  const badCount = items.filter((c) => c.health.status === 'bad').length;
  const warnCount = items.filter((c) => c.health.status === 'warn').length;
  const stableCount = items.filter((c) => c.health.status === 'stable').length;

  const impactRules: { key: keyof HealthBreaches; label: string }[] = [
    { key: 'mer', label: 'MER floor' },
    { key: 'cpa', label: 'CPA ceiling' },
    { key: 'merDrop', label: 'MER drop' },
  ];
  const impact = impactRules.map(({ key, label }) => {
    const names = items.filter((c) => c.health.breaches[key]).map((c) => c.client.name);
    return {
      key,
      label,
      value: names.length,
      display: `${names.length} of ${items.length}`,
      hint: names.length > 0 ? names.join(' · ') : 'No clients affected',
    };
  });

  return (
    <Page>
      <PageHeader
        title="Alerts"
        description="Thresholds for when a client needs attention, applied to every connected account."
      />

      <StatStrip
        items={[
          { label: 'Needs attention', value: String(badCount) },
          { label: 'Warning', value: String(warnCount) },
          { label: 'On track', value: String(stableCount) },
          { label: 'Alerts', value: String(alerts.length) },
        ]}
      />

      <PageBody
        aside={
          <>
            <Section title="Rules" description="Changes re-evaluate every client immediately.">
              <div className="divide-y">
                {RULES.map((rule) => {
                  const isStock = rule.key === 'stockDays';
                  const value = rules[rule.key];
                  return (
                    <div key={rule.key} className={cn('py-3 first:pt-0 last:pb-0', isStock && 'opacity-60')}>
                      <div className="flex items-center justify-between">
                        <Label htmlFor={`rule-${rule.key}`}>{rule.label}</Label>
                        {isStock && (
                          <span className="text-[11px] font-medium text-warning">
                            Coming soon — needs inventory sync
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{rule.help}</p>
                      <div className="mt-2 flex items-center gap-3">
                        <input
                          id={`rule-${rule.key}`}
                          type="range"
                          min={rule.min}
                          max={rule.max}
                          step={rule.step}
                          value={value}
                          disabled={isStock}
                          onChange={(event) =>
                            !isStock &&
                            setRules({ ...rules, [rule.key]: Number(event.target.value) })
                          }
                          style={rangeStyle(value, rule.min, rule.max)}
                          className="threshold-range w-full disabled:cursor-not-allowed"
                        />
                        <span className="w-14 shrink-0 text-right font-mono text-sm tabular-nums">
                          {rule.format(value)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Section>

            <Section fill title="Rule impact" description="Clients breaching each rule right now.">
              <BarList items={impact} />
            </Section>
          </>
        }
      >
        <Section
          title="Live evaluation"
          description="How the current thresholds classify each client, right now."
        >
          {loading && items.length === 0 ? (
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
                {items.map(({ client, summary, health }) => {
                  const mer = summary.totals.mer;
                  const cpa = summary.totals.blendedCpa;
                  return (
                    <li key={client.id} className={cn('py-2 first:pt-0', health.noData && 'opacity-60')}>
                      <div className="truncate text-sm font-medium text-foreground">{client.name}</div>
                      <div className="flex items-center gap-1.5 mt-1">
                        <StatusDot status={health.status} />
                        {health.noData && <span className="text-xs text-muted-foreground">No data</span>}
                      </div>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                        MER{' '}
                        <DangerValue
                          className="text-xs"
                          value={mer != null ? `${mer.toFixed(2)}x` : '—'}
                          breached={health.breaches.mer || health.breaches.merDrop}
                        />
                        {' · '}
                        CPA{' '}
                        <DangerValue
                          className="text-xs"
                          value={cpa != null ? formatCurrency(cpa, 2) : '—'}
                          breached={health.breaches.cpa}
                        />
                      </p>
                    </li>
                  );
                })}
              </ul>
              <div className="hidden sm:block">
                <Table>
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
                    {items.map(({ client, summary, health }) => {
                      const mer = summary.totals.mer;
                      const cpa = summary.totals.blendedCpa;
                      const spend = summary.totals.spend;
                      const revenue = summary.totals.revenue;

                      return (
                        <TableRow
                          key={client.id}
                          className={cn('[&_td]:px-2 [&_td]:py-2 sm:[&_td]:px-3', health.noData && 'opacity-60')}
                        >
                          <TableCell className="max-w-36 truncate pl-0 font-medium">
                            {client.name}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5">
                              <StatusDot status={health.status} />
                              {health.noData && <span className="text-xs text-muted-foreground">No data</span>}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <DangerValue
                              value={mer != null ? `${mer.toFixed(2)}x` : '—'}
                              breached={health.breaches.mer || health.breaches.merDrop}
                            />
                            {mer != null && (
                              <Headroom text={signed(mer - MER_FLOOR)} breached={health.breaches.mer} />
                            )}
                          </TableCell>
                          <TableCell className="hidden text-right sm:table-cell">
                            <DangerValue
                              value={cpa != null ? formatCurrency(cpa, 2) : '—'}
                              breached={health.breaches.cpa}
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
                          <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground lg:table-cell">
                            {formatCurrency(spend)}
                          </TableCell>
                          <TableCell className="pr-0 text-right font-mono tabular-nums text-muted-foreground">
                            {formatCurrency(revenue)}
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

        <Section title="Alert feed" fill>
          {alerts.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">No alerts yet.</p>
          ) : (
            <AlertFeed alerts={alerts} />
          )}
        </Section>
      </PageBody>
    </Page>
  );
}
