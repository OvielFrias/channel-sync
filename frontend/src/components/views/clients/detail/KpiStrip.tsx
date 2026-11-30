import { DropdownMenu } from 'radix-ui';
import { AlertCircle, Check, ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import { formatConversions, formatCurrency } from '@/lib/utils';
import type { ClientOverview } from '@/types';
import { Badge } from '@/components/ui/badge';
import { StatStrip, type StatStripItem } from '@/components/ui/stat-strip';
import { Delta, calcDelta } from '@/components/ui/delta';
import type { InvestigationFocus } from '@/lib/investigations';
import { useStoredState } from '@/lib/stored-state';
import { Button } from '@/components/ui/button';

const TILES = ['Revenue', 'Ad spend', 'MER', 'Blended CPA', 'Orders', 'AOV', 'Email revenue', 'Email orders'] as const;

/** The saved tile choice: known labels only, in strip order, never empty. */
function parseTiles(stored: unknown): string[] {
  const picked = Array.isArray(stored) ? TILES.filter((tile) => stored.includes(tile)) : [];
  return picked.length > 0 ? picked : [...TILES];
}

export interface KpiStripProps {
  overview: ClientOverview;
  onConnectPlatform?: () => void;
  investigationFocus?: InvestigationFocus | null;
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

export function KpiStrip({ overview, onConnectPlatform, investigationFocus }: KpiStripProps) {
  const { totals, previousTotals, hasShopify, hasMeta, isMock, mixedCurrency } = overview;
  const [collapsed, setCollapsed] = useStoredState('channelsync:kpi-collapsed', (stored) => stored === true);
  const [tiles, setTiles] = useStoredState('channelsync:kpi-tiles', parseTiles);

  // Deltas
  const revDelta = calcDelta(totals.revenue, previousTotals?.revenue);
  const spendDelta = calcDelta(totals.spend, previousTotals?.spend);
  const merDelta = calcDelta(totals.mer, previousTotals?.mer);
  const cpaDelta = calcDelta(totals.blendedCpa, previousTotals?.blendedCpa);
  const ordersDelta = calcDelta(totals.orders, previousTotals?.orders);
  const aovDelta = calcDelta(totals.aov, previousTotals?.aov);
  const emailRevenueDelta = calcDelta(totals.emailRevenue, previousTotals?.emailRevenue);
  const emailOrdersDelta = calcDelta(totals.emailOrders, previousTotals?.emailOrders);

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
      highlighted: investigationFocus === 'mer' || investigationFocus === 'merDrop',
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
          {hasMeta && totals.metaRoas != null && (
            <span className="text-[11px] text-muted-foreground">
              Meta-reported ROAS {totals.metaRoas.toFixed(1)}x
            </span>
          )}
          {hasMeta && totals.metaConversions > 0 && (
            <span className="text-[11px] text-muted-foreground">
              {formatConversions(totals.metaConversions)} Meta conversions
            </span>
          )}
        </span>
      ),
    },
    {
      // Blended CPA needs spend and orders, so name whichever side is missing.
      label: 'Blended CPA',
      highlighted: investigationFocus === 'cpa',
      value: !hasMeta ? (
        <ConnectHint label="Connect Meta" onConnect={onConnectPlatform} />
      ) : !hasShopify ? (
        <ConnectHint label="Connect Shopify" onConnect={onConnectPlatform} />
      ) : totals.blendedCpa != null ? (
        formatCurrency(totals.blendedCpa, 2)
      ) : (
        '—'
      ),
      hint:
        hasMeta && hasShopify && cpaDelta != null ? (
          <Delta delta={cpaDelta} type="inverse" />
        ) : undefined,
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
    // Email tiles exist only for clients with an email account; days the provider has not reported stay "—".
    ...(overview.hasEmail ? [
      {
        label: 'Email revenue',
        value: totals.emailRevenue != null ? formatCurrency(totals.emailRevenue) : '—',
        hint: emailRevenueDelta != null ? <Delta delta={emailRevenueDelta} type="normal" /> : undefined,
      },
      {
        label: 'Email orders',
        value: totals.emailOrders != null ? Math.round(totals.emailOrders).toLocaleString() : '—',
        hint: emailOrdersDelta != null ? <Delta delta={emailOrdersDelta} type="normal" /> : undefined,
      },
    ] : []),
  ];

  // An investigation keeps its highlighted tile on screen, whatever was hidden.
  const shown = items.filter((item) => tiles.includes(item.label) || item.highlighted);
  const isCollapsed = collapsed && !investigationFocus;
  const toggleTile = (tile: string, on: boolean) => {
    const next = on ? [...tiles, tile] : tiles.filter((t) => t !== tile);
    if (next.length > 0) setTiles(parseTiles(next));
  };

  const controls = (
    <div className="flex shrink-0 items-center gap-1">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Choose summary metrics" title="Choose summary metrics">
            <SlidersHorizontal className="size-4" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-44 rounded-md border bg-background p-1 shadow-md">
            <DropdownMenu.Label className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Show in summary</DropdownMenu.Label>
            {items.map(({ label: tile }) => (
              <DropdownMenu.CheckboxItem
                key={tile}
                checked={tiles.includes(tile)}
                // The last visible tile can't be turned off.
                disabled={tiles.length === 1 && tiles.includes(tile)}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(on) => toggleTile(tile, on === true)}
                className="relative flex cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-xs outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent"
              >
                <span aria-hidden className="flex size-3.5 items-center justify-center rounded-sm border">
                  <DropdownMenu.ItemIndicator><Check className="size-3" /></DropdownMenu.ItemIndicator>
                </span>
                {tile}
              </DropdownMenu.CheckboxItem>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {!investigationFocus && (
        <Button variant="ghost" size="icon-sm" aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? 'Show summary' : 'Collapse summary'} title={isCollapsed ? 'Show summary' : 'Collapse summary'}
          onClick={() => setCollapsed(!isCollapsed)}>
          {isCollapsed ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
        </Button>
      )}
    </div>
  );

  return (
    <div className="flex shrink-0 flex-col gap-2">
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

      {isCollapsed ? (
        <div role="group" aria-label="Summary" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas px-4 py-2 sm:flex-nowrap sm:px-5">
          <dl className="flex min-w-0 flex-1 flex-wrap gap-x-5 gap-y-1 text-sm">
            {shown.map((item) => (
              <div key={item.label} className="flex items-baseline gap-1.5">
                <dt className="text-xs text-muted-foreground">{item.label}</dt>
                <dd className="font-semibold tabular-nums">{item.value}</dd>
              </div>
            ))}
          </dl>
          {controls}
        </div>
      ) : (
        <div className="relative rounded-xl bg-canvas">
          <div className="flex items-center justify-between px-4 pt-2 sm:absolute sm:right-2 sm:top-2 sm:p-0">
            <span className="text-xs font-medium text-muted-foreground sm:hidden">Summary</span>
            {controls}
          </div>
          <StatStrip items={shown} wrap className="pt-2 sm:pr-16 sm:pt-4" />
        </div>
      )}
    </div>
  );
}
