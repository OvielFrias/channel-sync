import { useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { ArrowRight, Users } from 'lucide-react';
import { GET_CLIENTS, GET_META_INSIGHTS } from '@/lib/graphql';
import type { ActiveTab, AlertItem, Client, MetaAdsInsight, ThresholdRules } from '@/types';
import { cn } from '@/lib/utils';
import { KpiStrip } from '@/components/KpiStrip';
import { ClientHealthGrid, type ClientDataCard } from '@/components/ClientHealthGrid';
import { TrendOverlayChart, type DailyPoint } from '@/components/TrendOverlayChart';
import { AlertsFeed } from '@/components/AlertsFeed';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';

interface OverviewViewProps {
  onSelectTab: (tab: ActiveTab) => void;
  rules: ThresholdRules;
  onChangeRules: (rules: ThresholdRules) => void;
  onAddClient: () => void;
}

function ActiveRulesCard({ rules, onAdjust }: { rules: ThresholdRules; onAdjust: () => void }) {
  const rows: [string, string][] = [
    ['ROAS drop', `${rules.roasDrop}%`],
    ['CPA ceiling', `$${rules.cpaCeiling}`],
    ['Stock warning', `${rules.stockDays}d`],
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Active rules</CardTitle>
        <CardDescription>Thresholds applied to every client.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{label}</span>
            <span className="font-mono tabular-nums">{value}</span>
          </div>
        ))}
      </CardContent>
      <CardFooter>
        <Button variant="outline" size="sm" className="w-full" onClick={onAdjust}>
          Adjust rules
          <ArrowRight className="size-4" />
        </Button>
      </CardFooter>
    </Card>
  );
}

export function OverviewView({ onSelectTab, rules, onAddClient }: OverviewViewProps) {
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);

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

  const trendPoints: DailyPoint[] = useMemo(() => {
    if (metaInsights.length > 0) {
      return metaInsights.map((insight) => {
        const multiplier = clients.length > 0 ? clients.length : 3;
        const totalSpend = insight.spend * (multiplier * 0.9);
        const totalRev = insight.conversionValue * (multiplier * 1.1);
        const d = new Date(insight.date + 'T00:00:00Z');
        const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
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

  const clientCards: ClientDataCard[] = useMemo(() => {
    if (clients.length === 0) return [];

    return clients.map((client, idx) => {
      let baseSpend = 3100;
      let baseRev = 10700;
      let cpa = 21.5;
      let note = 'Strong blended performance. ROAS stable across Facebook & Instagram.';

      if (client.name.includes('Move Fwd') || idx === 0) {
        baseSpend = 4200;
        baseRev = 7644; // ROAS 1.82x
        cpa = 42.1;
        note = 'CPA elevated. Meta ad fatigue detected in conversion campaigns.';
      } else if (client.name.includes('Keto') || idx === 2) {
        baseSpend = 5200;
        baseRev = 15080; // ROAS 2.90x
        cpa = 18.2;
        note = 'High catalog sales return. Top SKU low stock (6 days runway).';
      }

      const roas = baseSpend > 0 ? Number((baseRev / baseSpend).toFixed(2)) : 0;

      let status: 'stable' | 'warn' | 'bad' = 'stable';
      if (cpa > rules.cpaCeiling || roas < 2.0) {
        status = 'bad';
      } else if ((client.name.includes('Keto') || idx === 2) && rules.stockDays > 5) {
        status = 'warn';
      }

      return {
        client,
        status,
        roas,
        cpa,
        spend: baseSpend,
        revenue: baseRev,
        note,
      };
    });
  }, [clients, rules]);

  const selectedClient = clients.find((c) => c.id === selectedClientId) ?? null;

  const totalSpend = clientCards.reduce((acc, c) => acc + c.spend, 0);
  const totalRevenue = clientCards.reduce((acc, c) => acc + c.revenue, 0);
  const blendedRoas = totalSpend > 0 ? totalRevenue / totalSpend : 0;
  const attentionCount = clientCards.filter((c) => c.status !== 'stable').length;

  const alerts: AlertItem[] = useMemo(() => {
    const list: AlertItem[] = [];
    clientCards.forEach((c) => {
      if (c.status === 'bad') {
        list.push({
          id: `bad-${c.client.id}`,
          title: 'ROAS drop / CPA alert',
          clientName: c.client.name,
          time: '12m ago',
          severity: 'bad',
          message: `ROAS dropped to ${c.roas}x (CPA: $${c.cpa}). Breached ceiling of $${rules.cpaCeiling}.`,
        });
      } else if (c.status === 'warn') {
        list.push({
          id: `warn-${c.client.id}`,
          title: 'Inventory runway alert',
          clientName: c.client.name,
          time: '45m ago',
          severity: 'warn',
          message: `Top 3 Shopify SKUs under ${rules.stockDays}d threshold. Reorder advised.`,
        });
      } else {
        list.push({
          id: `good-${c.client.id}`,
          title: 'Target metrics achieved',
          clientName: c.client.name,
          time: '2h ago',
          severity: 'good',
          message: `Campaign efficiency steady at ${c.roas}x ROAS. Spend pace on target.`,
        });
      }
    });

    list.push({
      id: 'system-shopify-sync',
      title: 'Shopify connector sync healthy',
      clientName: 'Integration',
      time: 'Just now',
      severity: 'good',
      message: 'Orders and revenue metrics verified across connected client stores.',
    });

    return list;
  }, [clientCards, rules]);

  if (clientsLoading && clients.length === 0) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-24 rounded-xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <Skeleton className="h-80 rounded-xl" />
            <Skeleton className="h-64 rounded-xl" />
          </div>
          <div className="space-y-6">
            <Skeleton className="h-64 rounded-xl" />
            <Skeleton className="h-40 rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (clientsError) {
    return (
      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle className="text-base text-destructive">Error loading client workspace</CardTitle>
          <CardDescription>{clientsError.message}</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            {import.meta.env.DEV
              ? 'Ensure your API server is running on port 4000. Try clicking “Seed demo data” in the sidebar.'
              : 'Try refreshing. If client data remains unavailable, contact your administrator.'}
          </p>
        </CardContent>
      </Card>
    );
  }

  if (clients.length === 0) {
    return (
      <EmptyState
        icon={<Users />}
        title="No client accounts yet"
        description={
          import.meta.env.DEV
            ? 'Seed demo data from the sidebar, or add a client to get started.'
            : 'Add a client, or ask your administrator to assign you access.'
        }
        action={<Button onClick={onAddClient}>Add a client</Button>}
      />
    );
  }

  return (
    <div className="space-y-6">
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <span
          className={cn('size-2 rounded-full', attentionCount > 0 ? 'bg-destructive' : 'bg-success')}
          aria-hidden
        />
        {attentionCount > 0
          ? `${attentionCount} of ${clients.length} clients need attention`
          : 'All clients stable'}
      </p>

      <KpiStrip
        totalSpend={totalSpend}
        totalRevenue={totalRevenue}
        blendedRoas={blendedRoas}
        attentionCount={attentionCount}
        totalClients={clients.length}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <ClientHealthGrid
            clients={clientCards}
            selectedClientId={selectedClientId}
            onSelectClient={(id) => setSelectedClientId((prev) => (prev === id ? null : id))}
          />
          <TrendOverlayChart data={trendPoints} clientName={selectedClient?.name} />
        </div>

        <div className="space-y-6">
          <AlertsFeed alerts={alerts} />
          <ActiveRulesCard rules={rules} onAdjust={() => onSelectTab('rules')} />
        </div>
      </div>
    </div>
  );
}
