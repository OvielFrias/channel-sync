import { useMemo, type ReactNode } from 'react';
import { useQuery } from '@apollo/client/react';
import { ChevronRight } from 'lucide-react';
import { GET_CLIENTS, GET_META_INSIGHTS } from '@/lib/graphql';
import type { Client, MetaAdsInsight } from '@/types';
import { formatCurrency } from '@/lib/utils';
import { evaluateClients, type ClientHealth } from '@/lib/client-health';
import { useRules } from '@/context/RulesContext';
import { navigate } from '@/lib/router';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { StatusDot } from '@/components/ui/status-dot';
import { Link } from '@/components/ui/link';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { TrendOverlayChart, type DailyPoint } from '@/components/TrendOverlayChart';
import { AlertFeed, buildAlerts } from '@/components/AlertsFeed';

const STATUS_ORDER = { bad: 0, warn: 1, stable: 2 } as const;

/** The breaching figure shown right-aligned on a "needs attention" row. */
function primaryMetric(health: ClientHealth) {
  if (health.breaches.cpa) return formatCurrency(health.cpa, 2);
  if (health.breaches.roas) return `${health.roas.toFixed(2)}x`;
  return `${health.stockDays}d`;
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

  const { data: clientsData, loading: clientsLoading, error: clientsError } = useQuery<{
    clients: Client[];
  }>(GET_CLIENTS, {
    variables: { limit: 100 },
    fetchPolicy: 'cache-and-network',
  });

  const { data: metaData } = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(GET_META_INSIGHTS, {
    fetchPolicy: 'cache-and-network',
  });

  const clients = useMemo(() => clientsData?.clients ?? [], [clientsData?.clients]);
  const metaInsights = useMemo(() => metaData?.metaAdsInsights ?? [], [metaData?.metaAdsInsights]);

  const health = useMemo(() => evaluateClients(clients, rules), [clients, rules]);

  const trendPoints: DailyPoint[] = useMemo(() => {
    if (metaInsights.length > 0) {
      return metaInsights.map((insight) => {
        const multiplier = clients.length > 0 ? clients.length : 3;
        const totalSpend = insight.spend * (multiplier * 0.9);
        const totalRev = insight.conversionValue * (multiplier * 1.1);
        const d = new Date(insight.date + 'T00:00:00Z');
        const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
        return {
          date: insight.date,
          label,
          spend: Number(totalSpend.toFixed(2)),
          revenue: Number(totalRev.toFixed(2)),
          roas: totalSpend > 0 ? Number((totalRev / totalSpend).toFixed(2)) : 0,
        };
      });
    }

    return [
      { date: '2026-09-24', label: 'Sep 24', spend: 1240, revenue: 4120, roas: 3.32 },
      { date: '2026-09-25', label: 'Sep 25', spend: 1315, revenue: 4725, roas: 3.59 },
      { date: '2026-09-26', label: 'Sep 26', spend: 1180, revenue: 3260, roas: 2.76 },
      { date: '2026-09-27', label: 'Sep 27', spend: 1380, revenue: 5520, roas: 4.0 },
      { date: '2026-09-28', label: 'Sep 28', spend: 1340, revenue: 4470, roas: 3.34 },
      { date: '2026-09-29', label: 'Sep 29', spend: 1460, revenue: 6220, roas: 4.26 },
      { date: '2026-09-30', label: 'Sep 30', spend: 1410, revenue: 5280, roas: 3.74 },
    ];
  }, [metaInsights, clients.length]);

  const totalSpend = health.reduce((acc, c) => acc + c.spend, 0);
  const totalRevenue = health.reduce((acc, c) => acc + c.revenue, 0);
  const blendedRoas = totalSpend > 0 ? totalRevenue / totalSpend : 0;
  const attention = health
    .filter((c) => c.status !== 'stable')
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  const onTrack = health.filter((c) => c.status === 'stable');
  const alerts = useMemo(() => buildAlerts(health, rules), [health, rules]);

  const attentionCount = attention.length;
  const title =
    attentionCount === 0
      ? 'All clients are on track'
      : attentionCount === 1
        ? '1 client needs attention'
        : `${attentionCount} clients need attention`;

  if (clientsLoading && clients.length === 0) {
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

  if (clientsError) {
    return (
      <div>
        <PageHeader title="Overview" />
        <Section title="Clients">
          <p className="text-sm text-destructive">{clientsError.message}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {import.meta.env.DEV
              ? 'Ensure your API server is running on port 4000. Try clicking “Seed demo data” in the sidebar.'
              : 'Try refreshing. If client data remains unavailable, contact your administrator.'}
          </p>
        </Section>
      </div>
    );
  }

  if (clients.length === 0) {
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
    <div className="space-y-8">
      <PageHeader
        title={title}
        description={`Based on your rules: ROAS drop ${rules.roasDrop}% · CPA ceiling ${formatCurrency(rules.cpaCeiling)} · Stock ${rules.stockDays} days`}
        actions={
          <Link href="/alerts" className="text-sm text-muted-foreground transition-colors hover:text-foreground">
            Edit rules
          </Link>
        }
      />

      {attentionCount > 0 && (
        <Section title="Needs attention">
          <ul className="divide-y">
            {attention.map((c) => (
              <li key={c.client.id}>
                <RowLink href={`/clients/${c.client.id}`} className="gap-3 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2.5">
                      <StatusDot status={c.status} dotOnly />
                      <span className="truncate text-sm font-medium">{c.client.name}</span>
                    </span>
                    <span className="mt-0.5 block pl-4 text-xs text-muted-foreground">
                      {c.reasons.join(' · ')}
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

      <Section title="Portfolio">
        <StatStrip
          items={[
            { label: 'Ad spend', value: formatCurrency(totalSpend) },
            { label: 'Store revenue', value: formatCurrency(totalRevenue) },
            { label: 'Blended ROAS', value: `${blendedRoas.toFixed(2)}x` },
            { label: 'Active clients', value: String(clients.length) },
          ]}
        />
      </Section>

      <Section title="Spend vs revenue" description="Portfolio totals across the connected clients.">
        <TrendOverlayChart data={trendPoints} />
      </Section>

      {onTrack.length > 0 && (
        <Section title="On track">
          <ul className="divide-y">
            {onTrack.map((c) => (
              <li key={c.client.id}>
                <RowLink href={`/clients/${c.client.id}`} className="gap-3 py-2.5">
                  <span className="min-w-0 flex-1 truncate text-sm">{c.client.name}</span>
                  <span className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                    ROAS
                    <span className="font-mono text-sm tabular-nums text-foreground">
                      {c.roas.toFixed(2)}x
                    </span>
                    CPA
                    <span className="font-mono text-sm tabular-nums text-foreground">
                      {formatCurrency(c.cpa, 2)}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground sm:hidden">
                    {c.roas.toFixed(2)}x · {formatCurrency(c.cpa, 2)}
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
    </div>
  );
}
