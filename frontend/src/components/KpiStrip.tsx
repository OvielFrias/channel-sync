import { CircleAlert, ShoppingBag, TrendingUp, Wallet } from 'lucide-react';
import { Stat } from '@/components/ui/stat';

interface KpiStripProps {
  totalSpend: number;
  totalRevenue: number;
  blendedRoas: number;
  attentionCount: number;
  totalClients: number;
}

function formatCurrency(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n);
}

export function KpiStrip({
  totalSpend,
  totalRevenue,
  blendedRoas,
  attentionCount,
  totalClients,
}: KpiStripProps) {
  const roasHealthy = blendedRoas >= 2.5;

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Stat
        label="Ad spend"
        value={formatCurrency(totalSpend)}
        delta="+8.4%"
        trend="up"
        hint="Across all active channels"
        icon={<Wallet />}
      />
      <Stat
        label="Store revenue"
        value={formatCurrency(totalRevenue)}
        delta="+15.1%"
        trend="up"
        hint="Shopify gross volume"
        icon={<ShoppingBag />}
      />
      <Stat
        label="Blended ROAS"
        value={`${blendedRoas.toFixed(2)}x`}
        delta={roasHealthy ? 'Strong' : 'Moderate'}
        trend={roasHealthy ? 'up' : 'flat'}
        hint="Target baseline 2.50x"
        icon={<TrendingUp />}
      />
      <Stat
        label="Needs attention"
        value={`${attentionCount} / ${totalClients}`}
        delta={attentionCount > 0 ? 'Action needed' : 'All healthy'}
        trend={attentionCount > 0 ? 'down' : 'up'}
        hint="Rules-based alerts"
        icon={<CircleAlert />}
      />
    </div>
  );
}
