import { useState } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { Check, Download } from 'lucide-react';
import { GET_NOTIFICATIONS, MARK_SHOPIFY_DATA_REQUEST_SENT, OPEN_SHOPIFY_DATA_REQUESTS, SHOPIFY_DATA_REQUEST_EXPORT, SHOPIFY_DATA_REQUEST_REVIEW } from '@/lib/graphql';

/** The metricType of a Shopify customer data request alert. Its subjectKey identifies the store and request. */
export const DATA_REQUEST_METRIC_TYPE = 'privacy';

type State = 'idle' | 'loading' | 'marking' | 'forbidden' | 'not-downloaded' | 'error';

const errorCodes = (error: unknown) =>
  ((error as { errors?: { extensions?: { code?: unknown } }[] }).errors ?? []).map(each => each.extensions?.code);

/**
 * Downloads what ChannelSync stores for one Shopify customer data request, for a manager to send to
 * the store owner, and marks it sent, which resolves the alert. Downloading alone leaves the request
 * open. Marking sent names the revision of the file downloaded here, and the server refuses it unless
 * that is the latest download, so a file another manager replaced (for example after a redaction)
 * cannot be the one marked sent. It also refuses anyone who does not manage the client.
 */
export function DataRequestDownload({ clientId, requestKey }: { clientId: string; requestKey: string }) {
  const client = useApolloClient();
  const [state, setState] = useState<State>('idle');
  // Kept apart from the download's progress, so downloading again keeps the confirmation.
  const [sent, setSent] = useState(false);
  // The revision of the file downloaded on this page; none after a reload, so download again first.
  const [revision, setRevision] = useState<string | null>(null);
  // Requested orders to check with the store owner, shown here and never put in the file.
  const [review, setReview] = useState<string[]>([]);
  const variables = { clientId, requestKey };

  async function download() {
    setState('loading');
    try {
      const { data } = await client.query<{ shopifyDataRequestExport: string }>({
        // no-cache: customer data goes straight to the file and is never kept in Apollo's cache.
        query: SHOPIFY_DATA_REQUEST_EXPORT, variables, fetchPolicy: 'no-cache',
      });
      if (!data?.shopifyDataRequestExport) throw new Error('empty export');
      const exportRevision = (JSON.parse(data.shopifyDataRequestExport) as { exportRevision?: unknown }).exportRevision;
      if (typeof exportRevision !== 'string') throw new Error('export without a revision');
      const reviewed = await client.query<{ shopifyDataRequestReview: string[] }>({ query: SHOPIFY_DATA_REQUEST_REVIEW, variables, fetchPolicy: 'no-cache' });
      if (!reviewed.data) throw new Error('no review list');
      if (!Array.isArray(reviewed.data.shopifyDataRequestReview)) throw new Error('no review list');
      setReview(reviewed.data.shopifyDataRequestReview);
      const url = URL.createObjectURL(new Blob([data.shopifyDataRequestExport], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `shopify-data-request-${requestKey.split(':').pop()}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setRevision(exportRevision);
      setState('idle');
    } catch (error) {
      setState(errorCodes(error).includes('FORBIDDEN') ? 'forbidden' : 'error');
    }
  }

  async function markSent() {
    if (!revision) {
      setState('not-downloaded');
      return;
    }
    setState('marking');
    try {
      const { data } = await client.mutate<{ markShopifyDataRequestSent: boolean }>({
        mutation: MARK_SHOPIFY_DATA_REQUEST_SENT, variables: { ...variables, exportRevision: revision }, refetchQueries: [GET_NOTIFICATIONS, OPEN_SHOPIFY_DATA_REQUESTS],
      });
      // false: the request is gone, e.g. removed by a shop redaction since the alert was listed.
      if (data?.markShopifyDataRequestSent !== true) throw new Error('request not marked');
      setSent(true);
      setState('idle');
    } catch (error) {
      const codes = errorCodes(error);
      setState(codes.includes('FORBIDDEN') ? 'forbidden' : codes.includes('BAD_USER_INPUT') ? 'not-downloaded' : 'error');
    }
  }

  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2.5 pl-8 text-xs">
      <button
        type="button"
        onClick={() => void download()}
        disabled={state === 'loading' || state === 'marking'}
        className="inline-flex items-center gap-1 text-accent-blue underline-offset-4 hover:underline disabled:opacity-50"
      >
        <Download className="size-3" aria-hidden />
        {state === 'loading' ? 'Preparing…' : 'Download customer data'}
      </button>
      {!sent && (
        <button
          type="button"
          onClick={() => void markSent()}
          disabled={state === 'marking' || state === 'loading'}
          className="inline-flex items-center gap-1 text-accent-blue underline-offset-4 hover:underline disabled:opacity-50"
        >
          <Check className="size-3" aria-hidden />
          {state === 'marking' ? 'Saving…' : 'Mark as sent to store owner'}
        </button>
      )}
      {sent && <span className="text-muted-foreground">Marked as sent.</span>}
      {review.length > 0 && (
        <span className="basis-full text-muted-foreground">
          Not in the file: ChannelSync holds totals for requested {review.length === 1 ? 'order' : 'orders'}{' '}
          {review.map(id => id.split('/').pop()).join(', ')} but cannot confirm {review.length === 1 ? 'it belongs' : 'they belong'} to this customer. Check with the store owner.
        </span>
      )}
      {state === 'forbidden' && <span role="alert" className="text-destructive">Only client managers can do this.</span>}
      {state === 'not-downloaded' && <span role="alert" className="text-destructive">Download the latest export, send that file, then mark it sent.</span>}
      {state === 'error' && <span role="alert" className="text-destructive">That did not work. Try again.</span>}
    </span>
  );
}
