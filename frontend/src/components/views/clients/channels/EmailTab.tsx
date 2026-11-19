import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { GET_CLIENT_EMAIL_PERFORMANCE, GET_CLIENT_SHOPIFY_PRODUCTS } from '@/lib/graphql';
import { formatConversions } from '@/lib/utils';
import type { EmailActivityStats, EmailPerformance, ShopifyProduct } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { StatStrip } from '@/components/ui/stat-strip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMoney, platformLabel } from './channel-utils';
import { StatusNote } from './shared';
import { EmailInsights } from './EmailInsights';
import { EmailTagEditor, EmailTags } from './EmailTagEditor';
import { EMAIL_FORMATS, EMAIL_INTENTS } from './email-insights';
import {
  filterEmails, NO_FILTERS, revenuePerRecipient, sortEmails, taggedProducts,
  type EmailFilters, type EmailSort, type EmailSortKey,
} from './email-table';

function shortDate(day: string) {
  return new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function formatPerRecipient(value: number | null, currency: string) {
  if (value == null) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 3 }).format(value);
}

function SortHead({ label, sortKey, sort, onSort, align }: {
  label: string; sortKey: EmailSortKey; sort: EmailSort; onSort: (sort: EmailSort) => void; align?: 'right';
}) {
  const active = sort.key === sortKey;
  // Text columns start A to Z; numbers and dates start highest or newest first.
  const firstDir = sortKey === 'name' ? 'asc' : 'desc';
  const next = active ? (sort.dir === 'asc' ? 'desc' : 'asc') : firstDir;
  const Icon = !active ? ChevronsUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <TableHead className={align === 'right' ? 'text-right' : undefined}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort({ key: sortKey, dir: next })}
        className={`inline-flex items-center gap-1 hover:text-foreground ${active ? 'text-foreground' : ''}`}>
        {label}
        <Icon className="size-3" aria-hidden />
      </button>
    </TableHead>
  );
}

function EmailFilterBar({ filters, onChange, products, shown, total }: {
  filters: EmailFilters; onChange: (filters: EmailFilters) => void; products: ShopifyProduct[]; shown: number; total: number;
}) {
  const set = (patch: Partial<EmailFilters>) => onChange({ ...filters, ...patch });
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Search emails" placeholder="Search by name" value={filters.search}
        onChange={(event) => set({ search: event.target.value })} className="w-56" />
      <Select aria-label="Filter by review status" value={filters.status} className="w-44"
        onChange={(event) => set({ status: event.target.value as EmailFilters['status'] })}>
        <option value="all">All emails</option>
        <option value="needs-review">Needs review</option>
        <option value="claude">Suggested by Claude</option>
        <option value="approved">Approved</option>
      </Select>
      <Select aria-label="Filter by format" value={filters.format} className="w-36" onChange={(event) => set({ format: event.target.value })}>
        <option value="any">Any format</option>
        {Object.entries(EMAIL_FORMATS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        <option value="none">No format</option>
      </Select>
      <Select aria-label="Filter by intent" value={filters.intent} className="w-36" onChange={(event) => set({ intent: event.target.value })}>
        <option value="any">Any intent</option>
        {Object.entries(EMAIL_INTENTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        <option value="none">No intent</option>
      </Select>
      <Select aria-label="Filter by product" value={filters.productId} className="w-52" onChange={(event) => set({ productId: event.target.value })}>
        <option value="any">Any product</option>
        {products.map((product) => <option key={product.id} value={product.id}>{product.title}</option>)}
        <option value="none">No product</option>
      </Select>
      <span className="text-xs text-muted-foreground">
        {shown === total ? `${total} emails` : `${shown} of ${total} emails`}
      </span>
      {filtered && <Button variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>Clear filters</Button>}
    </div>
  );
}

function ActivityTable({ title, rows, currency, empty, products }: {
  title: string; rows: EmailActivityStats[]; currency: string; empty: string; products: ShopifyProduct[];
}) {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [sort, setSort] = useState<EmailSort>({ key: 'revenue', dir: 'desc' });
  const shown = sortEmails(filterEmails(rows, filters, products), sort);
  const head = { sort, onSort: setSort };
  return (
    <Section title={title} description="Window totals. Click a column to sort; tag filters use approved tags, or the suggestions before review.">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <EmailFilterBar filters={filters} onChange={setFilters} products={taggedProducts(rows, products)}
            shown={shown.length} total={rows.length} />
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">No emails match these filters.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <SortHead label="Name" sortKey="name" {...head} />
                  <SortHead label="Sent" sortKey="sentAt" {...head} />
                  <TableHead>Segments</TableHead>
                  <TableHead>Tags</TableHead>
                  <SortHead label="Revenue" sortKey="revenue" align="right" {...head} />
                  <SortHead label="Orders" sortKey="orders" align="right" {...head} />
                  <SortHead label="Rev / recipient" sortKey="revenuePerRecipient" align="right" {...head} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="max-w-[28rem] truncate" title={row.name ?? row.id}>
                      <EmailTagEditor row={row} products={products} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{row.sentAt ? shortDate(row.sentAt.slice(0, 10)) : ''}</TableCell>
                    <TableCell className="max-w-[12rem] truncate" title={row.audiences.join(', ')}>{row.audiences.join(', ')}</TableCell>
                    <TableCell><EmailTags row={row} products={products} /></TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(row.revenue, currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatConversions(Number(row.orders))}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatPerRecipient(revenuePerRecipient(row), currency)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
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
