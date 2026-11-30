import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { variantName, type ClientBusinessHealth, type MarginStatus } from '@/lib/business-health';
import { formatMoney } from '../channels/channel-utils';
import { formatStockDate, reorderDeadline } from '../channels/inventory-table';

const marginHints: Record<Exclude<MarginStatus, 'READY'>, string> = {
  NO_SHOPIFY: 'Connect Shopify to calculate break-even ROAS.',
  HISTORY_UNAVAILABLE: 'Shopify order access does not cover the full range. Try a shorter range.',
  MIXED_CURRENCY: 'Break-even ROAS needs one store and expense currency.',
  UNAVAILABLE: 'Shopify sales or costs could not be loaded.',
};

const number = (value: number | null) => value == null ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const ratio = (value: string | null) => value == null ? '—' : `${number(Number(value))}×`;
const summaryUnavailable: Record<MarginStatus, string> = {
  NO_SHOPIFY: 'Connect Shopify to see these figures.',
  HISTORY_UNAVAILABLE: 'Shopify order access does not cover the full range. Try a shorter range.',
  MIXED_CURRENCY: 'Shopify sales and expenses need to use one currency.',
  UNAVAILABLE: 'Shopify sales or costs could not be loaded.',
  READY: 'These figures are unavailable for this date range.',
};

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
  const { profitPerOrder, cac } = health;
  const money = (amount: string | null) => amount == null ? '—'
    : health.currency ? formatMoney(amount, health.currency) : number(Number(amount));
  // A missing spend record can yield an API zero. A complete Meta report or a nonzero
  // spend-based result confirms spend without requiring ROAS for either card.
  const spendUnconfirmed = !health.metaRoasAvailable && !Number(profitPerOrder?.perOrder.adSpend) && !Number(cac?.actualNewCustomerCac);
  const spendIssue = !health.hasMeta ? 'Connect Meta to include ad spend.'
    : health.metaCurrencyMismatch ? 'Meta spend and Shopify sales use different currencies.'
    : spendUnconfirmed ? 'Synced Meta spend could not be confirmed for this date range.' : null;
  const actualCacIssue = !health.hasMeta ? 'Connect Meta to see actual CAC.'
    : cac?.newCustomers === 0 ? 'No new customers in this date range.' : spendIssue;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-lg border bg-muted/25 px-4 py-3 text-sm">
        <div>
          <p className="font-medium">{coverage == null ? 'Cost coverage unavailable' : `${coverage}% of net sales have a known unit cost`}</p>
          {health.isEstimate && (
            <p className="mt-1 text-muted-foreground">Missing unit costs can make the break-even estimate too low.</p>
          )}
        </div>
        <Button variant="outline" size="sm" onClick={() => openSettings(health.isEstimate)}>
          {health.isEstimate ? 'Review missing costs' : 'Expenses & product settings'}
        </Button>
      </div>

      {health.computedAt && (
        <p className="text-xs text-muted-foreground">
          Last calculated <time dateTime={health.computedAt}>{new Date(health.computedAt).toLocaleString()}</time>
        </p>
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

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Profit per order" className="first:border-t first:pt-4"
          action={!!profitPerOrder?.orderCount && health.isEstimate ? <Badge variant="outline">Estimate</Badge> : undefined}>
          {!profitPerOrder ? <p className="text-sm text-muted-foreground">{summaryUnavailable[health.marginStatus]}</p>
            : profitPerOrder.orderCount === 0 ? <p className="text-sm text-muted-foreground">No Shopify orders in this date range.</p>
            : <StatStrip items={[
              {
                label: 'Before ads',
                value: money(profitPerOrder.perOrder.contributionBeforeAds),
                hint: 'Average contribution after product costs and per-order expenses. Fixed costs are calculated for the whole period.',
              },
              {
                label: 'After ads',
                value: money(spendIssue ? null : profitPerOrder.perOrder.contributionAfterAds),
                hint: spendIssue ?? (profitPerOrder.perOrder.contributionAfterAds == null
                  ? 'After-ads contribution is unavailable.' : 'Average contribution after synced Meta spend.'),
              },
            ]} />}
        </Section>

        <Section title="Customer acquisition cost" className="first:border-t first:pt-4">
          {!cac ? <p className="text-sm text-muted-foreground">{summaryUnavailable[health.marginStatus]}</p>
            : cac.reason === 'history_unavailable' ? <p className="text-sm text-muted-foreground">CAC needs complete Shopify order history.</p>
            : <StatStrip items={[
              {
                label: 'Actual CAC',
                value: money(actualCacIssue ? null : cac.actualNewCustomerCac),
                hint: actualCacIssue ?? (cac.actualNewCustomerCac == null
                  ? 'Actual CAC is unavailable.' : 'Synced Meta spend per new customer in this date range.'),
              },
              {
                label: 'Max affordable CAC',
                value: <>{money(cac.maxAffordableCac)} {cac.maxAffordableCac != null && cac.isFirstOrderFloor && (
                  <Badge variant="outline">First-order floor</Badge>
                )}</>,
                hint: cac.cohortSize === 0 ? 'No eligible customers for the payback estimate.'
                  : cac.maxAffordableCac == null ? 'Max affordable CAC is unavailable.'
                  : cac.isFirstOrderFloor ? 'Uses first-order contribution when too few customers have 90 days of history.'
                  : 'Average contribution before ads over a customer’s first 90 days.',
              },
            ]} />}
        </Section>
      </div>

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
              <TableHeader className="bg-muted/35"><TableRow>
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
