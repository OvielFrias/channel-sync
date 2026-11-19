import { useQuery } from '@apollo/client/react';
import { GET_CLIENT_EMAIL_PERFORMANCE, GET_CLIENT_SHOPIFY_PRODUCTS } from '@/lib/graphql';
import { formatConversions } from '@/lib/utils';
import type { EmailActivityStats, EmailPerformance, ShopifyProduct } from '@/types';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { StatStrip } from '@/components/ui/stat-strip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMoney, platformLabel } from './channel-utils';
import { StatusNote } from './shared';
import { EmailInsights } from './EmailInsights';
import { EmailTagEditor, EmailTags } from './EmailTagEditor';

function shortDate(day: string) {
  return new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function ActivityTable({ title, rows, currency, empty, products }: {
  title: string; rows: EmailActivityStats[]; currency: string; empty: string; products: ShopifyProduct[];
}) {
  return (
    <Section title={title} description="Window totals, sorted by revenue.">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Sent</TableHead>
              <TableHead>Segments</TableHead>
              <TableHead>Tags</TableHead>
              <TableHead className="text-right">Revenue</TableHead>
              <TableHead className="text-right">Orders</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="max-w-[28rem] truncate" title={row.name ?? row.id}>
                  <EmailTagEditor row={row} products={products} />
                </TableCell>
                <TableCell className="whitespace-nowrap">{row.sentAt ? shortDate(row.sentAt.slice(0, 10)) : ''}</TableCell>
                <TableCell className="max-w-[12rem] truncate" title={row.audiences.join(', ')}>{row.audiences.join(', ')}</TableCell>
                <TableCell><EmailTags row={row} products={products} /></TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(row.revenue, currency)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatConversions(Number(row.orders))}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

function EmailAccount({ clientId, performance, products }: { clientId: string; performance: EmailPerformance; products: ShopifyProduct[] }) {
  const currency = performance.currency ?? 'USD';
  const label = platformLabel(performance.platform);
  const automationsLabel = performance.platform === 'klaviyo' ? 'Automations (flows)' : 'Automations';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">
          {label}
          {performance.accountName ? ` · ${performance.accountName}` : ''}
        </h2>
        <span className="text-xs text-muted-foreground">
          {shortDate(performance.from)} – {shortDate(performance.to)}, account timezone
        </span>
      </div>
      {performance.lastSyncedAt == null ? (
        <p className="text-sm text-muted-foreground">
          Not synced yet. The first sync starts when the account is connected and takes a minute or two, so
          refresh to check. If it fails, the nightly sync tries again.
        </p>
      ) : (
        <>
          <StatStrip
            items={[
              {
                label: 'Email revenue',
                value: performance.revenue == null ? '—' : formatMoney(performance.revenue, currency),
              },
              {
                label: 'Email orders',
                value: performance.orders == null ? '—' : formatConversions(Number(performance.orders)),
              },
            ]}
          />
          <ActivityTable title="Campaigns" rows={performance.campaigns} currency={currency} products={products}
            empty="No email campaigns in this window." />
          <ActivityTable title={automationsLabel} rows={performance.automations} currency={currency} products={products}
            empty="No automation emails in this window." />
          <EmailInsights clientId={clientId} integrationId={performance.integrationId} currency={currency} />
          <p className="text-xs text-muted-foreground">
            Revenue and orders {label} attributes to its emails. Last synced{' '}
            {new Date(performance.lastSyncedAt).toLocaleString('en-US')}.
            {performance.platform === 'omnisend' && ' Omnisend counts each order on the day its email was sent.'}
          </p>
        </>
      )}
    </div>
  );
}

/** Stored Klaviyo and Omnisend email revenue for one client, one block per connected account. */
export function EmailTab({ clientId }: { clientId: string }) {
  const { data, loading, error } = useQuery<{ clientEmailPerformance: EmailPerformance[] }>(
    GET_CLIENT_EMAIL_PERFORMANCE,
    { variables: { clientId } },
  );
  // Tagging works without products, so a store that cannot be read only leaves the picker empty.
  const { data: productData } = useQuery<{ clientShopifyProducts: ShopifyProduct[] }>(
    GET_CLIENT_SHOPIFY_PRODUCTS,
    { variables: { clientId } },
  );
  const products = productData?.clientShopifyProducts ?? [];
  if (loading && !data) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (error) return <StatusNote tone="error">Could not load email performance: {error.message}</StatusNote>;
  const accounts = data?.clientEmailPerformance ?? [];
  if (accounts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No Klaviyo or Omnisend account is connected to this client. Connect one in Settings → Connections →
        Connect platform. Email numbers load a minute or two after that.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-8">
      {accounts.map((performance) => (
        <EmailAccount key={performance.integrationId} clientId={clientId} performance={performance} products={products} />
      ))}
    </div>
  );
}
