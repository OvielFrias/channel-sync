import type { CSSProperties } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS } from '@/lib/graphql';
import type { Client, ThresholdRules } from '@/types';
import { formatCurrency } from '@/lib/utils';
import { evaluateClients, type ClientHealth } from '@/lib/client-health';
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
    label: 'ROAS drop',
    min: 10,
    max: 50,
    step: 5,
    format: (value) => `${value}%`,
    help: 'Triggers action if 7-day blended ROAS falls by more than this.',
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
    help: 'Flags a client when its top SKU runs out in fewer than this many days.',
  },
];

/** Blended ROAS floor used by the health simulation (see `lib/client-health.ts`). */
const ROAS_FLOOR = 2;

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return { '--range-pct': `${pct}%` } as CSSProperties;
}

/** Value cell: accent colour when breached (destructive for money metrics, warning for stock). */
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
  const { data, loading } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    fetchPolicy: 'cache-and-network',
  });
  const health = evaluateClients(data?.clients ?? [], rules);
  const alerts = buildAlerts(health, rules);

  const badCount = health.filter((c) => c.status === 'bad').length;
  const warnCount = health.filter((c) => c.status === 'warn').length;
  const stableCount = health.filter((c) => c.status === 'stable').length;

  const impactRules: { key: keyof ClientHealth['breaches']; label: string }[] = [
    { key: 'roas', label: 'ROAS floor' },
    { key: 'cpa', label: 'CPA ceiling' },
    { key: 'stock', label: 'Stock warning' },
  ];
  const impact = impactRules.map(({ key, label }) => {
    const names = health.filter((c) => c.breaches[key]).map((c) => c.client.name);
    return {
      key,
      label,
      value: names.length,
      display: `${names.length} of ${health.length}`,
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
          { label: 'Stock warning', value: String(warnCount) },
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
                  const value = rules[rule.key];
                  return (
                    <div key={rule.key} className="py-3 first:pt-0 last:pb-0">
                      <Label htmlFor={`rule-${rule.key}`}>{rule.label}</Label>
                      <p className="mt-0.5 text-xs text-muted-foreground">{rule.help}</p>
                      <div className="mt-2 flex items-center gap-3">
                        <input
                          id={`rule-${rule.key}`}
                          type="range"
                          min={rule.min}
                          max={rule.max}
                          step={rule.step}
                          value={value}
                          onChange={(event) =>
                            setRules({ ...rules, [rule.key]: Number(event.target.value) })
                          }
                          style={rangeStyle(value, rule.min, rule.max)}
                          className="threshold-range w-full"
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
          {loading && health.length === 0 ? (
            <div aria-busy className="space-y-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : health.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">No connected clients to evaluate yet.</p>
          ) : (
            <>
              <ul className="divide-y sm:hidden">
                {health.map(({ client, status, roas, cpa, stockDays, breaches }) => (
                  <li key={client.id} className="py-2 first:pt-0">
                    <div className="truncate text-sm font-medium text-foreground">{client.name}</div>
                    <StatusDot status={status} className="mt-1" />
                    <p className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                      ROAS{' '}
                      <DangerValue
                        className="text-xs"
                        value={`${roas.toFixed(2)}x`}
                        breached={breaches.roas}
                      />
                      {' · '}
                      CPA{' '}
                      <DangerValue
                        className="text-xs"
                        value={formatCurrency(cpa, 2)}
                        breached={breaches.cpa}
                      />
                      {' · '}
                      Stock{' '}
                      <DangerValue
                        className="text-xs"
                        value={`${stockDays}d`}
                        breached={breaches.stock}
                        tone="warning"
                      />
                    </p>
                  </li>
                ))}
              </ul>
              <div className="hidden sm:block">
                <Table>
                  <TableHeader>
                    <TableRow className="[&_th]:h-8 [&_th]:px-2 sm:[&_th]:px-3">
                      <TableHead className="pl-0">Client</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">ROAS</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">CPA</TableHead>
                      <TableHead className="hidden text-right lg:table-cell">Spend</TableHead>
                      <TableHead className="hidden text-right lg:table-cell">Revenue</TableHead>
                      <TableHead className="pr-0 text-right">
                        <span className="sm:hidden">Stock</span>
                        <span className="hidden sm:inline">Stock runway</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {health.map(({ client, status, roas, cpa, spend, revenue, stockDays, breaches }) => (
                      <TableRow key={client.id} className="[&_td]:px-2 [&_td]:py-2 sm:[&_td]:px-3">
                        <TableCell className="max-w-36 truncate pl-0 font-medium">
                          {client.name}
                        </TableCell>
                        <TableCell>
                          <StatusDot status={status} />
                        </TableCell>
                        <TableCell className="text-right">
                          <DangerValue value={`${roas.toFixed(2)}x`} breached={breaches.roas} />
                          <Headroom text={signed(roas - ROAS_FLOOR)} breached={breaches.roas} />
                        </TableCell>
                        <TableCell className="hidden text-right sm:table-cell">
                          <DangerValue value={formatCurrency(cpa, 2)} breached={breaches.cpa} />
                          <Headroom
                            text={
                              cpa > rules.cpaCeiling
                                ? `+${formatCurrency(cpa - rules.cpaCeiling, 2)} over`
                                : `${formatCurrency(rules.cpaCeiling - cpa, 2)} under`
                            }
                            breached={breaches.cpa}
                          />
                        </TableCell>
                        <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground lg:table-cell">
                          {formatCurrency(spend)}
                        </TableCell>
                        <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground lg:table-cell">
                          {formatCurrency(revenue)}
                        </TableCell>
                        <TableCell className="pr-0 text-right">
                          <DangerValue
                            value={`${stockDays}d`}
                            breached={breaches.stock}
                            tone="warning"
                          />
                          <Headroom
                            text={`${signed(stockDays - rules.stockDays, 0)}d`}
                            breached={breaches.stock}
                            tone="warning"
                          />
                        </TableCell>
                      </TableRow>
                    ))}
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
