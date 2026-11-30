import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useQuery } from '@apollo/client/react';
import { useOrganization } from '@/context/OrganizationContext';
import { useDemoMode } from '@/context/DemoModeContext';
import { OPEN_SHOPIFY_DATA_REQUESTS } from '@/lib/graphql';
import { Section } from '@/components/ui/section';
import { DataRequestDownload } from '@/components/DataRequestDownload';

export type OpenDataRequest = {
  requestKey: string;
  clientId: string;
  clientName: string;
  receivedAt: string;
  dueAt: string;
  exportedAt: string | null;
  customerUnidentified: boolean;
};

// Oldest first, so the requests due soonest are on the first page.
const PAGE_SIZE = 50;

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/**
 * Every Shopify customer data request still waiting to be sent to its store owner, for managers. It does
 * not depend on notifications, so a request stays here until it is marked sent, however many newer
 * alerts arrive. Shows nothing when there are none.
 */
export function OpenDataRequests() {
  const { manages, organizationId } = useOrganization();
  const { on: presenting } = useDemoMode();
  // Read once when the list mounts; overdue is a date-level label, so it need not tick.
  const [now] = useState(() => Date.now());
  const [offset, setOffset] = useState(0);
  // Another organization starts on its first page.
  const [pagedOrganization, setPagedOrganization] = useState(organizationId);
  if (pagedOrganization !== organizationId) {
    setPagedOrganization(organizationId);
    setOffset(0);
  }
  const { data, error, refetch } = useQuery<{ openShopifyDataRequests: { total: number; items: OpenDataRequest[] } }>(OPEN_SHOPIFY_DATA_REQUESTS, {
    variables: { organizationId, offset, limit: PAGE_SIZE }, skip: !manages || presenting, fetchPolicy: 'cache-and-network',
  });
  // Marking the last request of the last page sent shrinks the list: step back to the last page that exists.
  const loadedTotal = data?.openShopifyDataRequests.total;
  if (loadedTotal !== undefined && offset > 0 && offset >= loadedTotal) {
    setOffset(Math.max(0, Math.floor((loadedTotal - 1) / PAGE_SIZE) * PAGE_SIZE));
  }
  // Apollo keeps the last result when a query is skipped, so the guard is explicit.
  if (!manages || presenting) return null;
  if (error && !data) {
    // A failed load must not look like an empty list: requests may have aged out of notifications.
    return (
      <Section title="Shopify data requests">
        <p role="alert" className="text-sm text-destructive">
          Could not load open Shopify data requests.{' '}
          <button type="button" onClick={() => void refetch()} className="underline underline-offset-4">Try again</button>
        </p>
      </Section>
    );
  }
  const requests = data?.openShopifyDataRequests.items ?? [];
  const total = data?.openShopifyDataRequests.total ?? 0;
  if (!total) return null;
  return (
    <Section
      title="Shopify data requests"
      description="Customers asked their store for the data ChannelSync holds. Send each store owner the export within 30 days, then mark it sent."
    >
      <ul className="divide-y rounded-lg border bg-card">
        {requests.map((request) => {
          const overdue = Date.parse(request.dueAt) < now;
          return (
            <li key={request.requestKey} className="pt-3">
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 text-sm">
                <span className="min-w-0 break-words font-medium">{request.clientName}</span>
                <span className={overdue ? 'text-xs font-medium text-destructive' : 'text-xs text-muted-foreground'}>
                  Received {day(request.receivedAt)} · due {day(request.dueAt)}{overdue ? ' (overdue)' : ''}
                </span>
              </div>
              {request.customerUnidentified && (
                <p className="px-3 text-xs text-muted-foreground">No customer ID from Shopify: verify the request with the store owner.</p>
              )}
              <DataRequestDownload clientId={request.clientId} requestKey={request.requestKey} />
            </li>
          );
        })}
      </ul>
      {total > PAGE_SIZE && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total} open requests</span>
          <span className="flex gap-2">
            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
            <Button size="sm" variant="outline" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
          </span>
        </div>
      )}
    </Section>
  );
}
