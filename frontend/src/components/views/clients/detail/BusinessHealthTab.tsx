import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { variantName, type ClientBusinessHealth, type MarginStatus } from '@/lib/business-health';
import { formatStockDate, reorderDeadline } from '../channels/inventory-table';

const marginHints: Record<Exclude<MarginStatus, 'READY'>, string> = {
  NO_SHOPIFY: 'Connect Shopify to calculate break-even ROAS.',
  HISTORY_UNAVAILABLE: 'Shopify order access does not cover the full range. Try a shorter range.',
  MIXED_CURRENCY: 'Break-even ROAS needs one store and expense currency.',
  UNAVAILABLE: 'Shopify sales or costs could not be loaded.',
};

const number = (value: number | null) => value == null ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const ratio = (value: string | null) => value == null ? '—' : `${number(Number(value))}×`;

export function BusinessHealthTab({ health, today, openInventory, openSettings }: {
  health: ClientBusinessHealth;
  today: string;
  openInventory: () => void;
  openSettings: (missingCost: boolean) => void;
}) {
  const coverage = health.costCoverage == null ? null : number(Number(health.costCoverage));
  const plans = health.runwayAvailable ? health.stockRunway.map((row) => ({ row, plan: reorderDeadline(row, today) })) : [];
  const atRisk = plans.filter(({ plan }) => plan.needsReorder).length;
  const urgent = plans.filter(({ plan }) => plan.reorderNow || plan.reorderBy !== null)
    .sort((a, b) => (a.plan.reorderBy ?? today).localeCompare(b.plan.reorderBy ?? today))
    .slice(0, 5);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-4 py-3 text-sm">
        <div>
          <p className="font-medium">{coverage == null ? 'Cost coverage unavailable' : `${coverage}% of net sales have a known unit cost`}</p>
          {health.isEstimate && (
            <p className="text-muted-foreground">Missing unit costs can make the break-even estimate too low.</p>
          )}
        </div>
        <Button variant="outline" size="sm" onClick={() => openSettings(health.isEstimate)}>
          {health.isEstimate ? 'Review missing costs' : 'Expenses & product settings'}
        </Button>
      </div>

      {health.computedAt && (
        <p className="text-xs text-muted-foreground">Last calculated {new Date(health.computedAt).toLocaleString()}.</p>
      )}
      <Section title="Break-even ROAS" description={`Closed reporting days from ${health.from} through ${health.to}.`}>
        <StatStrip items={[
          {
            label: 'Break-even ROAS',
            value: <>{health.notReachable ? 'Not reachable' : ratio(health.breakEvenRoas)} {health.isEstimate && <Badge variant="outline">Estimate</Badge>}</>,
            hint: health.marginStatus !== 'READY' ? marginHints[health.marginStatus]
              : health.notReachable ? 'Positive sales and contribution before ads are needed to break even.'
              : 'How much revenue your ads need to return per unit of ad spend.',
          },
          {
            label: 'Actual Meta ROAS',
            value: health.metaRoasAvailable
              ? <>{ratio(health.actualMetaRoas)} {health.comparisonAvailable && health.belowBreakEven && <Badge variant="outline" className="text-warning">Below break-even</Badge>}</>
              : 'Unavailable',
            hint: !health.hasMeta ? 'Connect Meta to see actual ROAS.'
              : !health.metaRoasAvailable ? 'Actual ROAS needs complete Meta reporting days in one currency.'
              : health.actualMetaRoas == null ? 'No Meta spend reported in this range.'
              : health.metaCurrencyMismatch ? 'Currency differences prevent a break-even comparison.'
              : 'Meta-attributed purchase revenue per unit of ad spend.',
          },
        ]} />
      </Section>

      <Section title="Stock runway" action={health.hasShopify && (
        <Button variant="outline" size="sm" onClick={openInventory}>Open in Inventory</Button>
      )}>
        {!health.hasShopify ? <p className="text-sm text-muted-foreground">Connect Shopify to see stock runway.</p>
          : !health.inventoryAvailable ? <p role="status" className="text-sm">Shopify inventory could not be loaded.</p>
          : !health.runwayAvailable ? <p role="status" className="text-sm text-muted-foreground">Sales forecast unavailable.</p>
          : health.stockRunway.length === 0 ? <p className="text-sm text-muted-foreground">No product variants found.</p>
          : <>
            <p className="text-sm font-medium">{atRisk} {atRisk === 1 ? 'variant' : 'variants'} at risk</p>
            {urgent.length > 0 && <Table className="mt-2 [&_td]:py-2">
              <TableHeader><TableRow>
                <TableHead>Variant</TableHead><TableHead>Reorder by</TableHead><TableHead>Stock-out date</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {urgent.map(({ row, plan }) => (
                  <TableRow key={row.variantId}>
                    <TableCell className="font-medium">{variantName(row)}</TableCell>
                    <TableCell className={plan.reorderNow ? 'font-semibold text-destructive' : undefined}>
                      {plan.reorderNow ? 'Now' : formatStockDate(plan.reorderBy)}
                    </TableCell>
                    <TableCell>{formatStockDate(row.stockOutDate)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>}
          </>}
      </Section>
    </div>
  );
}
