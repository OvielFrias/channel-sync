import type { ClientHealth } from '@/lib/client-health';
import { formatCurrency } from '@/lib/utils';
import { BarList, type BarListItem } from '@/components/ui/bar-list';
import { Link } from '@/components/ui/link';

const share = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

function clientLink(id: string, name: string) {
  return (
    <Link href={`/clients/${id}`} className="transition-colors hover:text-foreground">
      {name}
    </Link>
  );
}

/** One ranked row per client: revenue bar, with its share of revenue and spend and its ROAS. */
export function PortfolioMix({ health }: { health: ClientHealth[] }) {
  const totalRevenue = health.reduce((acc, c) => acc + c.revenue, 0);
  const totalSpend = health.reduce((acc, c) => acc + c.spend, 0);

  const items: BarListItem[] = [...health]
    .sort((a, b) => b.revenue - a.revenue)
    .map((c) => ({
      key: c.client.id,
      label: clientLink(c.client.id, c.client.name),
      value: c.revenue,
      display: formatCurrency(c.revenue),
      hint: `${share(c.revenue, totalRevenue)}% of revenue · ${share(c.spend, totalSpend)}% of spend · ROAS ${c.roas.toFixed(2)}x`,
    }));

  return <BarList items={items} />;
}
