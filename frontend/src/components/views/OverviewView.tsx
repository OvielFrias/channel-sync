import { useMemo, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { useClientsHealth } from '@/lib/use-clients-health';
import type { ClientHealthItem } from '@/lib/client-health';
import { useRules } from '@/context/RulesContext';
import { navigate } from '@/lib/router';
import { PageHeader } from '@/components/ui/page-header';
import { Page, PageBody } from '@/components/ui/page-layout';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { StatusDot } from '@/components/ui/status-dot';
import { Link } from '@/components/ui/link';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TrendOverlayChart, type DailyPoint } from '@/components/TrendOverlayChart';
import { AlertFeed, buildAlerts } from '@/components/AlertsFeed';
import { PortfolioMix } from '@/components/PortfolioMix';

const STATUS_ORDER = { bad: 0, warn: 1, stable: 2 } as const;

/** The breaching figure shown right-aligned on a "needs attention" row. */
function primaryMetric(item: ClientHealthItem) {
  if (item.health.breaches.cpa && item.summary.totals.blendedCpa != null) {
    return formatCurrency(item.summary.totals.blendedCpa, 2);
  }
  if (item.summary.totals.mer != null) {
    return `${item.summary.totals.mer.toFixed(2)}x`;
  }
  return '—';
}

/** Mono metric, tinted when it breaches a rule. */
function Metric({
  value,
  breached,
  tone = 'destructive',
}: {
  value: string;
  breached: boolean;
  tone?: 'destructive' | 'warning';
}) {
  return (
    <span
      className={
        'font-mono tabular-nums' +
        (breached ? (tone === 'warning' ? ' text-warning' : ' text-destructive') : '')
      }
    >
      {value}
    </span>
  );
}

function RowLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={
        '-mx-2 flex items-center gap-3 rounded-md px-2 transition-colors hover:bg-muted/50 ' +
        (className ?? '')
      }
    >
      {children}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

export function OverviewView() {
  const { rules } = useRules();
  const { items, loading, error } = useClientsHealth('30d');

  const totalSpend = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.totals.spend, 0),
    [items],
  );
  const totalRevenue = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.totals.revenue, 0),
    [items],
  );
  const totalOrders = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.totals.orders, 0),
    [items],
  );
  const portfolioMer = totalSpend > 0 ? totalRevenue / totalSpend : 0;

  const prevTotalSpend = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.previousTotals.spend, 0),
    [items],
  );
  const prevTotalRevenue = useMemo(
    () => items.reduce((acc, c) => acc + c.summary.previousTotals.revenue, 0),
    [items],
  );
  const prevPortfolioMer = prevTotalSpend > 0 ? prevTotalRevenue / prevTotalSpend : 0;

  const trendPoints: DailyPoint[] = useMemo(() => {
    return [
      {
        date: 'Previous 30d',
        label: 'Previous 30d',
        spend: Number(prevTotalSpend.toFixed(2)),
        revenue: Number(prevTotalRevenue.toFixed(2)),
        roas: Number(prevPortfolioMer.toFixed(2)),
      },
      {
        date: 'Last 30d',
        label: 'Last 30d',
        spend: Number(totalSpend.toFixed(2)),
        revenue: Number(totalRevenue.toFixed(2)),
        roas: Number(portfolioMer.toFixed(2)),
      },
    ];
  }, [prevTotalSpend, prevTotalRevenue, prevPortfolioMer, totalSpend, totalRevenue, portfolioMer]);

  const attention = useMemo(
    () =>
      items
        .filter((c) => c.health.status !== 'stable')
        .sort((a, b) => STATUS_ORDER[a.health.status] - STATUS_ORDER[b.health.status]),
    [items],
  );
  const onTrack = useMemo(() => items.filter((c) => c.health.status === 'stable'), [items]);
  const alerts = useMemo(() => buildAlerts(items, rules), [items, rules]);

  const attentionCount = attention.length;
  const title =
    attentionCount === 0
      ? 'All clients are on track'
      : attentionCount === 1
        ? '1 client needs attention'
        : `${attentionCount} clients need attention`;

  if (loading && items.length === 0) {
    return (
      <div aria-busy className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-8 w-full max-w-md" />
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <Page>
        <PageHeader title="Overview" />
        <Section title="Clients">
          <p className="text-sm text-destructive">{error.message}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {import.meta.env.DEV
              ? 'Ensure your API server is running on port 4000. Try clicking “Seed demo data” in the sidebar.'
              : 'Try refreshing. If client data remains unavailable, contact your administrator.'}
          </p>
        </Section>
      </Page>
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title="No client accounts yet"
        description={
          import.meta.env.DEV
            ? 'Seed demo data from the sidebar to explore a full workspace, or add your first client.'
            : 'Add a client, or ask your administrator to assign you access.'
        }
        action={
          <Button onClick={() => navigate('/clients')}>Add a client</Button>
        }
      />
    );
  }

  return (
    <Page>
      <PageHeader
        title={title}
        description={`Based on your rules: MER drop ${rules.roasDrop}% · CPA ceiling ${formatCurrency(rules.cpaCeiling)}`}
      />

      <StatStrip
        items={[
          { label: 'Ad spend', value: formatCurrency(totalSpend) },
          { label: 'Store revenue', value: formatCurrency(totalRevenue) },
          { label: 'Orders', value: totalOrders.toLocaleString() },
          { label: 'MER (blended ROAS)', value: `${portfolioMer.toFixed(2)}x` },
          { label: 'Active clients', value: String(items.length) },
        ]}
      />

      <PageBody
        aside={
          <>
            {onTrack.length > 0 && (
              <Section title="On track">
                <ul className="divide-y">
                  {onTrack.map((c) => (
                    <li key={c.client.id}>
                      <RowLink href={`/clients/${c.client.id}`} className="gap-3 py-2">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{c.client.name}</span>
                          <span className="block font-mono text-xs tabular-nums text-muted-foreground">
                            MER {c.summary.totals.mer != null ? `${c.summary.totals.mer.toFixed(2)}x` : '—'} · CPA{' '}
                            {c.summary.totals.blendedCpa != null ? formatCurrency(c.summary.totals.blendedCpa, 2) : '—'}
                          </span>
                        </span>
                      </RowLink>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            <Section
              title="Recent alerts"
              action={
                <Link href="/alerts" className="text-sm text-muted-foreground transition-colors hover:text-foreground">
                  View all
                </Link>
              }
            >
              <AlertFeed alerts={alerts.slice(0, 3)} />
            </Section>

            <div className="hidden fhd:contents">
              <Section title="Portfolio mix">
                <PortfolioMix items={items} />
              </Section>
            </div>
          </>
        }
      >
        {attentionCount > 0 && (
          <Section
            title="Needs attention"
            contentClassName="lg:max-h-44 lg:overflow-y-auto [scrollbar-width:thin]"
          >
            <ul className="divide-y">
              {attention.map((c) => (
                <li key={c.client.id}>
                  <RowLink href={`/clients/${c.client.id}`} className="gap-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2.5">
                        <StatusDot status={c.health.status} dotOnly />
                        <span className="truncate text-sm font-medium">{c.client.name}</span>
                      </span>
                      <span className="mt-0.5 line-clamp-2 block pl-4 text-xs text-muted-foreground">
                        {c.health.reasons.join(' · ')}
                      </span>
                    </span>
                    <span className="hidden w-16 shrink-0 text-right font-mono text-sm tabular-nums sm:block">
                      {primaryMetric(c)}
                    </span>
                  </RowLink>
                </li>
              ))}
            </ul>
          </Section>
        )}

        <Section title="Spend vs revenue" description="Portfolio totals across connected clients comparing previous to current period.">
          <TrendOverlayChart data={trendPoints} roasLabel="MER (blended ROAS)" />
        </Section>

        <div className="hidden fhd:contents">
          <Section
            title="Clients"
            fill
            action={
              <Link href="/clients" className="text-sm text-muted-foreground transition-colors hover:text-foreground">
                View all
              </Link>
            }
          >
            <Table className="text-xs [&_td]:px-2 [&_td]:py-1.5 [&_th]:h-8 [&_th]:px-2">
              <TableHeader className="sticky top-0 bg-background">
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead className="text-right">MER</TableHead>
                  <TableHead className="text-right">CPA</TableHead>
                  <TableHead className="text-right">Spend</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((c) => (
                  <TableRow
                    key={c.client.id}
                    className="cursor-pointer"
                    onClick={() => navigate(`/clients/${c.client.id}`)}
                  >
                    <TableCell className="max-w-[12rem]">
                      <span className="flex items-center gap-2">
                        <StatusDot status={c.health.status} dotOnly className="shrink-0" />
                        <span className="min-w-0 truncate">{c.client.name}</span>
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <Metric
                        value={c.summary.totals.mer != null ? `${c.summary.totals.mer.toFixed(2)}x` : '—'}
                        breached={c.health.breaches.mer || c.health.breaches.merDrop}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <Metric
                        value={c.summary.totals.blendedCpa != null ? formatCurrency(c.summary.totals.blendedCpa, 2) : '—'}
                        breached={c.health.breaches.cpa}
                      />
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                      {formatCurrency(c.summary.totals.spend)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                      {formatCurrency(c.summary.totals.revenue)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>
        </div>
      </PageBody>
    </Page>
  );
}
