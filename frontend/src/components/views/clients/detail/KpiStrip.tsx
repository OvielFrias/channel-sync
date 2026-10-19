import { AlertCircle } from 'lucide-react';
import { cn, formatCurrency } from '@/lib/utils';
import type { ClientOverview } from '@/types';
import { Badge } from '@/components/ui/badge';
import { StatStrip, type StatStripItem } from '@/components/ui/stat-strip';

export interface KpiStripProps {
  overview: ClientOverview;
  onConnectPlatform?: () => void;
}

function calcDelta(curr: number | null | undefined, prev: number | null | undefined): number | null {
  if (curr == null || prev == null || prev === 0) return null;
  return ((curr - prev) / prev) * 100;
}

function Delta({
  delta,
  type = 'normal',
}: {
  delta: number | null;
  type?: 'normal' | 'inverse' | 'neutral';
}) {
  if (delta == null || !Number.isFinite(delta)) return null;
  const isUp = delta > 0;
  const isDown = delta < 0;
  if (!isUp && !isDown) {
    return <span className="font-mono text-[11px] text-muted-foreground">0%</span>;
  }

  let color = 'text-muted-foreground';
  if (type === 'normal') {
    color = isUp ? 'text-success' : 'text-destructive';
  } else if (type === 'inverse') {
    color = isUp ? 'text-destructive' : 'text-success';
  }

  return (
    <span className={cn('inline-flex items-center gap-0.5 font-mono text-[11px]', color)}>
      <span>{isUp ? '↑' : '↓'}</span>
      <span>{Math.abs(delta).toFixed(1)}%</span>
    </span>
  );
}

function ConnectHint({ label, onConnect }: { label: string; onConnect?: () => void }) {
  if (onConnect) {
    return (
      <button
        type="button"
        onClick={onConnect}
        className="text-xs font-normal text-accent-blue underline-offset-4 hover:underline"
      >
        {label}
      </button>
    );
  }
  return <span className="text-xs font-normal text-muted-foreground">{label}</span>;
}

export function KpiStrip({ overview, onConnectPlatform }: KpiStripProps) {
  const { totals, previousTotals, hasShopify, hasMeta, isMock, mixedCurrency } = overview;

  // Deltas
  const revDelta = calcDelta(totals.revenue, previousTotals?.revenue);
  const spendDelta = calcDelta(totals.spend, previousTotals?.spend);
  const merDelta = calcDelta(totals.mer, previousTotals?.mer);
  const cpaDelta = calcDelta(totals.blendedCpa, previousTotals?.blendedCpa);
  const ordersDelta = calcDelta(totals.orders, previousTotals?.orders);
  const aovDelta = calcDelta(totals.aov, previousTotals?.aov);

  const items: StatStripItem[] = [
    {
      label: 'Revenue',
      value: !hasShopify ? (
        <ConnectHint label="Connect Shopify" onConnect={onConnectPlatform} />
      ) : (
        formatCurrency(totals.revenue)
      ),
      hint: hasShopify && revDelta != null ? <Delta delta={revDelta} type="normal" /> : undefined,
    },
    {
      label: 'Ad spend',
      value: !hasMeta ? (
        <ConnectHint label="Connect Meta" onConnect={onConnectPlatform} />
      ) : (
        formatCurrency(totals.spend)
      ),
      hint: hasMeta && spendDelta != null ? <Delta delta={spendDelta} type="neutral" /> : undefined,
    },
    {
      label: 'MER',
      value: !hasShopify ? (
        <ConnectHint label="Connect Shopify" onConnect={onConnectPlatform} />
      ) : !hasMeta ? (
        <ConnectHint label="Connect Meta" onConnect={onConnectPlatform} />
      ) : totals.mer != null ? (
        `${totals.mer.toFixed(2)}x`
      ) : (
        '—'
      ),
      hint: (
        <span className="flex flex-col gap-0.5">
          {hasShopify && hasMeta && merDelta != null && <Delta delta={merDelta} type="normal" />}
          {totals.metaRoas != null && (
            <span className="text-[11px] text-muted-foreground">
              Meta-reported ROAS {totals.metaRoas.toFixed(1)}x
            </span>
          )}
        </span>
      ),
    },
    {
      label: 'Blended CPA',
      value: !hasMeta ? (
        <ConnectHint label="Connect Meta" onConnect={onConnectPlatform} />
      ) : totals.blendedCpa != null ? (
        formatCurrency(totals.blendedCpa, 2)
      ) : (
        '—'
      ),
      hint: hasMeta && cpaDelta != null ? <Delta delta={cpaDelta} type="inverse" /> : undefined,
    },
    {
      label: 'Orders',
      value: !hasShopify ? (
        <ConnectHint label="Connect Shopify" onConnect={onConnectPlatform} />
      ) : (
        totals.orders.toLocaleString()
      ),
      hint: hasShopify && ordersDelta != null ? <Delta delta={ordersDelta} type="normal" /> : undefined,
    },
    {
      label: 'AOV',
      value: !hasShopify ? (
        <ConnectHint label="Connect Shopify" onConnect={onConnectPlatform} />
      ) : totals.aov != null ? (
        formatCurrency(totals.aov, 2)
      ) : (
        '—'
      ),
      hint: hasShopify && aovDelta != null ? <Delta delta={aovDelta} type="normal" /> : undefined,
    },
  ];

  return (
    <div className="flex flex-col gap-2">
      {(isMock || mixedCurrency) && (
        <div className="flex flex-wrap items-center gap-2">
          {isMock && <Badge variant="warning">Sample data</Badge>}
          {mixedCurrency && (
            <div
              role="alert"
              className="flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1 text-xs text-warning"
            >
              <AlertCircle className="size-3.5 shrink-0" />
              <span>
                Multiple currencies detected ({overview.currency ?? 'USD'}). Figures are aggregated without currency conversion.
              </span>
            </div>
          )}
        </div>
      )}

      <StatStrip items={items} />
    </div>
  );
}
