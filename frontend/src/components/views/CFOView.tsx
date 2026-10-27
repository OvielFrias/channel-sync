import { useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { formatCurrency } from '@/lib/utils';
import { computeDateRange, type DateRangePreset } from '@/lib/date-range';
import {
  GET_CLIENTS,
  GET_AD_SPEND,
  GET_BREAK_EVEN_ROAS,
  GET_CLIENT_CURRENCY,
  GET_COST_COVERAGE,
  GET_FIXED_COSTS,
  GET_MAX_AFFORDABLE_CAC,
  GET_PAYMENT_FEES,
  GET_PROFIT_PER_ORDER,
  GET_STOCK_RUNWAY,
} from '@/lib/graphql';
import type { Client } from '@/types';
import { Page, PageBody } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { StatStrip } from '@/components/ui/stat-strip';

const DEFAULT_RANGE: DateRangePreset = '30d';

interface StockRunwayData {
  computeStockRunway: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    daysOfStock: number | null;
    dailyVelocity: number | null;
    reorderLeadDays: number | null;
    reorderDate: string | null;
  };
}

interface ProfitPerOrderData {
  computeProfitPerOrder: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    grossRevenue: number | null;
    refunds: number | null;
    netRevenue: number | null;
    cogs: number | null;
    profit: number | null;
    orderCount: number | null;
    profitPerOrder: number | null;
    contributionMargin: number | null;
  };
}

interface FixedCostsData {
  computeFixedCosts: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    fixedCosts: number | null;
    days: number | null;
    monthlyFixedCosts: number | null;
    prorated: number | null;
  };
}

interface AdSpendData {
  computeAdSpend: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    totalAdSpend: number | null;
  };
}

interface BreakEvenRoASData {
  computeBreakEvenRoAS: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    grossRevenue: number | null;
    cogs: number | null;
    adSpend: number | null;
    contributionMargin: number | null;
    breakEvenRoAS: number | null;
    orderCount: number | null;
  };
}

interface MaxAffordableCACData {
  computeMaxAffordableCAC: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    grossProfit: number | null;
    contributionMargin: number | null;
    orderCount: number | null;
    newCustomerCount: number | null;
    paybackDays: number | null;
    minCohortSize: number | null;
    maxAffordableCAC: number | null;
  };
}

interface CostCoverageData {
  computeCostCoverage: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    netSales: number | null;
    cogsWithKnownCost: number | null;
    coveragePercentage: number | null;
    isEstimate: boolean | null;
    salesDays: number | null;
  };
}

interface PaymentFeesData {
  computePaymentFees: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    grossRevenue: number | null;
    orderCount: number | null;
    feeRate: number | null;
    perOrderFee: number | null;
    totalFees: number | null;
  };
}

interface ClientCurrencyData {
  getClientCurrency: {
    clientId: string;
    status: string;
    detail: string;
    error: string | null;
    currency: string | null;
  };
}

function statusBadge(status: string | null | undefined) {
  if (status === 'ok') return <Badge variant="success" size="sm">OK</Badge>;
  if (status === 'at-risk') return <Badge variant="warning" size="sm">At risk</Badge>;
  if (status === 'forbidden') return <Badge variant="destructive" size="sm">Forbidden</Badge>;
  if (status === 'no_data') return <Badge variant="secondary" size="sm">No data</Badge>;
  return <Badge variant="outline" size="sm">—</Badge>;
}

export function CFOView() {
  const [selectedClientId, setSelectedClientId] = useState<string>('');
  const [rangePreset, setRangePreset] = useState<DateRangePreset>(DEFAULT_RANGE);
  const { from, to } = computeDateRange(rangePreset);

  const { data: clientsData, loading: clientsLoading, error: clientsError } = useQuery<{ clients: Client[] }>(
    GET_CLIENTS,
    { variables: { limit: 500 } },
  );

  const clients = useMemo(() => clientsData?.clients ?? [], [clientsData?.clients]);
  const hasClient = selectedClientId !== '';

  const {
    data: runwayData,
    loading: runwayLoading,
    error: runwayError,
  } = useQuery<StockRunwayData>(GET_STOCK_RUNWAY, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: profitData,
    loading: profitLoading,
    error: profitError,
  } = useQuery<ProfitPerOrderData>(GET_PROFIT_PER_ORDER, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: fixedCostsData,
    loading: fixedCostsLoading,
    error: fixedCostsError,
  } = useQuery<FixedCostsData>(GET_FIXED_COSTS, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: adSpendData,
    loading: adSpendLoading,
    error: adSpendError,
  } = useQuery<AdSpendData>(GET_AD_SPEND, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: breakEvenData,
    loading: breakEvenLoading,
    error: breakEvenError,
  } = useQuery<BreakEvenRoASData>(GET_BREAK_EVEN_ROAS, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: cacData,
    loading: cacLoading,
    error: cacError,
  } = useQuery<MaxAffordableCACData>(GET_MAX_AFFORDABLE_CAC, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: costCoverageData,
    loading: costCoverageLoading,
    error: costCoverageError,
  } = useQuery<CostCoverageData>(GET_COST_COVERAGE, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: paymentFeesData,
    loading: paymentFeesLoading,
    error: paymentFeesError,
  } = useQuery<PaymentFeesData>(GET_PAYMENT_FEES, {
    variables: { clientId: selectedClientId, from, to },
    skip: !hasClient,
  });

  const {
    data: currencyData,
    loading: currencyLoading,
    error: currencyError,
  } = useQuery<ClientCurrencyData>(GET_CLIENT_CURRENCY, {
    variables: { clientId: selectedClientId },
    skip: !hasClient,
  });

  const loading =
    clientsLoading ||
    runwayLoading ||
    profitLoading ||
    fixedCostsLoading ||
    adSpendLoading ||
    breakEvenLoading ||
    cacLoading ||
    costCoverageLoading ||
    paymentFeesLoading ||
    currencyLoading;

  const error = clientsError || runwayError || profitError || fixedCostsError || adSpendError || breakEvenError || cacError || costCoverageError || paymentFeesError || currencyError;

  const runway = runwayData?.computeStockRunway;
  const profit = profitData?.computeProfitPerOrder;
  const fixedCosts = fixedCostsData?.computeFixedCosts;
  const adSpend = adSpendData?.computeAdSpend;
  const breakEven = breakEvenData?.computeBreakEvenRoAS;
  const cac = cacData?.computeMaxAffordableCAC;
  const costCoverage = costCoverageData?.computeCostCoverage;
  const paymentFees = paymentFeesData?.computePaymentFees;
  const clientCurrency = currencyData?.getClientCurrency;

  const selectedClient = useMemo(() => clients.find((c) => c.id === selectedClientId), [clients, selectedClientId]);

  return (
    <Page>
      <PageHeader
        title="CFO"
        description="Financial oversight and margin guardrails."
        actions={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="text-xs text-muted-foreground">Client</span>
            <Select
              id="cfo-client"
              aria-label="Client"
              className="h-8 w-56 truncate py-0 leading-5"
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
            >
              <option value="">All clients</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
            <span className="text-xs text-muted-foreground">Range</span>
            <select
              value={rangePreset}
              onChange={(e) => setRangePreset(e.target.value as DateRangePreset)}
              className="h-8 text-xs border rounded-md px-2 bg-background"
            >
              <option value="7d">7D</option>
              <option value="30d">30D</option>
              <option value="90d">90D</option>
            </select>
            <span className="text-xs text-muted-foreground">
              {from} to {to}
            </span>
          </div>
        }
      />
      {error && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {error.message}
        </div>
      )}
      {!hasClient && (
        <div className="rounded-md border border-dashed p-8 text-center text-muted-foreground">
          Select a client from the dropdown to view CFO metrics.
        </div>
      )}
      {hasClient && (
        <>
          <StatStrip
            items={[
              { label: 'Client', value: selectedClient?.name ?? selectedClientId },
              { label: 'Currency', value: clientCurrency?.currency ?? '—' },
              { label: 'Ad Spend', value: formatCurrency(adSpend?.totalAdSpend ?? 0) },
              { label: 'Net Revenue', value: formatCurrency(profit?.netRevenue ?? 0) },
              { label: 'Profit/Order', value: formatCurrency(profit?.profitPerOrder ?? 0) },
              { label: 'Break-Even ROAS', value: breakEven?.breakEvenRoAS != null ? breakEven.breakEvenRoAS.toFixed(2) : '—' },
            ]}
          />
          <PageBody
            aside={
              <Section title="Stock Runway">
                {loading && (
                  <div className="space-y-2 py-2">
                    <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                    <div className="h-4 w-3/4 animate-pulse rounded-full bg-secondary" />
                  </div>
                )}
                <Table size="sm">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Metric</TableHead>
                      <TableHead className="text-right">Value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell className="font-medium">Days of stock</TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        {runway?.daysOfStock != null ? runway.daysOfStock.toFixed(1) : '—'}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="font-medium">Daily velocity</TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        {runway?.dailyVelocity != null ? runway.dailyVelocity.toFixed(2) : '—'}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="font-medium">Reorder lead (days)</TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        {runway?.reorderLeadDays != null ? runway.reorderLeadDays : '—'}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="font-medium">Reorder date</TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        {runway?.reorderDate ?? '—'}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="font-medium">Status</TableCell>
                      <TableCell className="text-right">{statusBadge(runway?.status)}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
                {runway?.detail && <p className="text-xs text-muted-foreground mt-1">{runway.detail}</p>}
              </Section>
            }
          >
            <Section title="Profit Per Order">
              {loading && (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                  <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
                </div>
              )}
              <Table size="sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Gross revenue</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.grossRevenue != null ? formatCurrency(profit.grossRevenue) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Refunds</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.refunds != null ? formatCurrency(profit.refunds) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Net revenue</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.netRevenue != null ? formatCurrency(profit.netRevenue) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">COGS</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.cogs != null ? formatCurrency(profit.cogs) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Profit</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.profit != null ? formatCurrency(profit.profit) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Orders</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.orderCount ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Profit per order</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.profitPerOrder != null ? formatCurrency(profit.profitPerOrder) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Contribution margin</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {profit?.contributionMargin != null ? (profit.contributionMargin * 100).toFixed(1) + '%' : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Status</TableCell>
                    <TableCell className="text-right">{statusBadge(profit?.status)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              {profit?.detail && <p className="text-xs text-muted-foreground mt-1">{profit.detail}</p>}
            </Section>

            <Section title="Fixed Costs">
              {loading && (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                  <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
                </div>
              )}
              <Table size="sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Fixed costs (period)</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {fixedCosts?.fixedCosts != null ? formatCurrency(fixedCosts.fixedCosts) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Days</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {fixedCosts?.days ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Monthly fixed costs</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {fixedCosts?.monthlyFixedCosts != null ? formatCurrency(fixedCosts.monthlyFixedCosts) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Prorated</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {fixedCosts?.prorated != null ? formatCurrency(fixedCosts.prorated) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Status</TableCell>
                    <TableCell className="text-right">{statusBadge(fixedCosts?.status)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              {fixedCosts?.detail && <p className="text-xs text-muted-foreground mt-1">{fixedCosts.detail}</p>}
            </Section>

            <Section title="Break-Even ROAS">
              {loading && (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                  <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
                </div>
              )}
              <Table size="sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Gross revenue</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {breakEven?.grossRevenue != null ? formatCurrency(breakEven.grossRevenue) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">COGS</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {breakEven?.cogs != null ? formatCurrency(breakEven.cogs) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Ad spend</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {breakEven?.adSpend != null ? formatCurrency(breakEven.adSpend) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Contribution margin</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {breakEven?.contributionMargin != null ? (breakEven.contributionMargin * 100).toFixed(1) + '%' : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Break-even ROAS</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {breakEven?.breakEvenRoAS != null ? breakEven.breakEvenRoAS.toFixed(2) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Orders</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {breakEven?.orderCount ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Status</TableCell>
                    <TableCell className="text-right">{statusBadge(breakEven?.status)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              {breakEven?.detail && <p className="text-xs text-muted-foreground mt-1">{breakEven.detail}</p>}
            </Section>

            <Section title="Max Affordable CAC">
              {loading && (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                  <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
                </div>
              )}
              <Table size="sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Gross profit</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {cac?.grossProfit != null ? formatCurrency(cac.grossProfit) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Contribution margin</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {cac?.contributionMargin != null ? (cac.contributionMargin * 100).toFixed(1) + '%' : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Orders</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {cac?.orderCount ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Min cohort size</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {cac?.minCohortSize ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Payback days</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {cac?.paybackDays ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Max affordable CAC</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {cac?.maxAffordableCAC != null ? formatCurrency(cac.maxAffordableCAC) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Status</TableCell>
                    <TableCell className="text-right">{statusBadge(cac?.status)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              {cac?.detail && <p className="text-xs text-muted-foreground mt-1">{cac.detail}</p>}
            </Section>

            <Section title="Cost Coverage">
              {loading && (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                  <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
                </div>
              )}
              <Table size="sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Net sales</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {costCoverage?.netSales != null ? formatCurrency(costCoverage.netSales) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">COGS with known cost</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {costCoverage?.cogsWithKnownCost != null ? formatCurrency(costCoverage.cogsWithKnownCost) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Coverage percentage</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {costCoverage?.coveragePercentage != null ? costCoverage.coveragePercentage.toFixed(1) + '%' : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Sales days</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {costCoverage?.salesDays ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Estimate</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {costCoverage?.isEstimate === true ? 'Yes (< 60%)' : 'No'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Status</TableCell>
                    <TableCell className="text-right">{statusBadge(costCoverage?.status)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              {costCoverage?.detail && <p className="text-xs text-muted-foreground mt-1">{costCoverage.detail}</p>}
            </Section>

            <Section title="Payment Fees">
              {loading && (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                  <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
                </div>
              )}
              <Table size="sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Gross revenue</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {paymentFees?.grossRevenue != null ? formatCurrency(paymentFees.grossRevenue) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Orders</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {paymentFees?.orderCount ?? '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Fee rate</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {paymentFees?.feeRate != null ? (paymentFees.feeRate * 100).toFixed(2) + '%' : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Per-order fee</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {paymentFees?.perOrderFee != null ? `$${paymentFees.perOrderFee.toFixed(2)}` : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Total fees</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {paymentFees?.totalFees != null ? formatCurrency(paymentFees.totalFees) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Status</TableCell>
                    <TableCell className="text-right">{statusBadge(paymentFees?.status)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              {paymentFees?.detail && <p className="text-xs text-muted-foreground mt-1">{paymentFees.detail}</p>}
            </Section>

            <Section title="Ad Spend">
              {loading && (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-full animate-pulse rounded-full bg-secondary" />
                  <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
                </div>
              )}
              <Table size="sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Total ad spend</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {adSpend?.totalAdSpend != null ? formatCurrency(adSpend.totalAdSpend) : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Status</TableCell>
                    <TableCell className="text-right">{statusBadge(adSpend?.status)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              {adSpend?.detail && <p className="text-xs text-muted-foreground mt-1">{adSpend.detail}</p>}
            </Section>
          </PageBody>
        </>
      )}
    </Page>
  );
}
