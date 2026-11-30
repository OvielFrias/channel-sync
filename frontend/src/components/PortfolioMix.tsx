import type { ClientHealthItem } from '@/lib/client-health';
import { ROUTES } from '@/lib/routes';
import { formatCurrency } from '@/lib/utils';
import { BarList, type BarListItem } from '@/components/ui/bar-list';
import { Link } from '@/components/ui/link';

const share = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

function clientLink(id: string, name: string) {
  return (
    <Link href={ROUTES.clientDetail(id)} className="transition-colors hover:text-accent-blue hover:underline" title={name}>
      {name}
    </Link>
  );
}

export interface PortfolioMixProps {
  items?: ClientHealthItem[];
  // Fallback prop name for compatibility
  health?: ClientHealthItem[];
}

/** One ranked row per client: revenue bar, with its share of revenue and spend and its MER. */
export function PortfolioMix({ items, health }: PortfolioMixProps) {
  const healthItems = items ?? health ?? [];
  if (healthItems.every(({ summary }) => summary.totals.revenue === 0 && summary.totals.spend === 0)) {
    return <p className="text-sm text-muted-foreground">No revenue or ad spend in this date range.</p>;
  }
  const totalRevenue = healthItems.reduce((acc, c) => acc + c.summary.totals.revenue, 0);
  const totalSpend = healthItems.reduce((acc, c) => acc + c.summary.totals.spend, 0);

  const barItems: BarListItem[] = [...healthItems]
    .sort((a, b) => b.summary.totals.revenue - a.summary.totals.revenue)
    .map((c) => {
      const revenue = c.summary.totals.revenue;
      const spend = c.summary.totals.spend;
      const mer = c.summary.totals.mer;
      const merDisplay = mer != null ? `${mer.toFixed(2)}x` : '—';

      return {
        key: c.client.id,
        label: clientLink(c.client.id, c.client.name),
        value: revenue,
        display: c.health.noData ? '—' : formatCurrency(revenue),
        hint: c.health.noData
          ? 'No data in this period'
          : `${share(revenue, totalRevenue)}% of revenue · ${share(spend, totalSpend)}% of spend · MER ${merDisplay}`,
      };
    });

  return <BarList items={barItems} />;
}
