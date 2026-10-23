import { AlertCircle, AlertTriangle, CheckCircle, ExternalLink } from 'lucide-react';
import { Page } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { navigate } from '@/lib/router';
import { ROUTES } from '@/lib/routes';

interface CfoMetric {
  label: string;
  value: string;
  source: string;
  shopify: 'synced' | 'input' | 'none';
  status: 'stable' | 'at-risk';
}

const METRICS: CfoMetric[] = [
  { label: 'Gross Merchandise Value', value: '$1,240,000', source: 'Shopify', shopify: 'synced', status: 'stable' },
  { label: 'Net Revenue', value: '$984,000', source: 'Shopify', shopify: 'synced', status: 'stable' },
  { label: 'Refund Rate', value: '4.2%', source: 'Shopify', shopify: 'input', status: 'at-risk' },
  { label: 'Chargeback Rate', value: '0.6%', source: 'Stripe', shopify: 'none', status: 'stable' },
  { label: 'Fulfillment Cost per Order', value: '$6.40', source: 'Shopify', shopify: 'input', status: 'at-risk' },
  { label: 'Return Rate', value: '8.1%', source: 'Shopify', shopify: 'input', status: 'at-risk' },
  { label: 'Payment Processing Fees', value: '2.9% + $0.30', source: 'Stripe', shopify: 'none', status: 'stable' },
  { label: 'Inventory Carrying Cost', value: '14%', source: '\u2014', shopify: 'input', status: 'at-risk' },
  { label: 'Customer Acquisition Cost', value: '$42', source: 'Meta Ads', shopify: 'none', status: 'stable' },
  { label: 'Gross Margin', value: '58%', source: 'Calculated', shopify: 'none', status: 'stable' },
];

function ShopifyCell({ shopify }: { shopify: CfoMetric['shopify'] }) {
  if (shopify === 'synced') return <Badge variant="success" className="text-xs">Synced</Badge>;
  if (shopify === 'input') return <Badge variant="warning" className="text-xs">Enter in Shopify</Badge>;
  return <span className="text-xs text-muted-foreground">\u2014</span>;
}

function StatusCell({ status }: { status: CfoMetric['status'] }) {
  if (status === 'stable') {
    return (
      <Badge variant="success" className="text-xs">
        <CheckCircle className="mr-1 size-3.5" /> Stable
      </Badge>
    );
  }
  return (
    <Badge variant="warning" className="text-xs">
      <AlertCircle className="mr-1 size-3.5" /> Input needed
    </Badge>
  );
}

export function CFOView() {
  return (
    <Page>
      <PageHeader
        title="CFO"
        description="Financial oversight and margin guardrails."
        actions={
          <Button size="sm" onClick={() => navigate(ROUTES.connections)}>
            Open Shopify UI <ExternalLink className="ml-1 size-3.5" />
          </Button>
        }
      />
      <div className="rounded-md border border-destructive/20 bg-destructive/50 p-3">
        <div className="flex items-start gap-2">
          <AlertTriangle className="size-4 shrink-0 text-destructive mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-destructive">
              Enter costs in Shopify to keep dashboard metrics accurate
            </p>
            <p className="text-xs text-destructive/80 mt-0.5">
              Fulfillment costs, refund rates, and inventory carrying costs must be entered in the
              Shopify UI. Until they are, dashboard financials will be incomplete and may understate
              your true margins.
            </p>
          </div>
        </div>
      </div>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Metric</TableHead>
              <TableHead className="text-right">Value</TableHead>
              <TableHead>Source</TableHead>
              <TableHead className="text-center">Shopify input</TableHead>
              <TableHead className="text-center">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {METRICS.map((m) => (
              <TableRow key={m.label}>
                <TableCell className="font-medium">{m.label}</TableCell>
                <TableCell className="text-right font-mono text-xs">{m.value}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{m.source}</TableCell>
                <TableCell className="text-center"><ShopifyCell shopify={m.shopify} /></TableCell>
                <TableCell className="text-center"><StatusCell status={m.status} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-[10px] text-muted-foreground">
        Wizard-of-Oz mock-up: all figures are simulated. Connect real Shopify data via the Connections
        page to populate live values.
      </p>
    </Page>
  );
}
