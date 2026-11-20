import { useState } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { Download } from 'lucide-react';
import { SHOPIFY_DATA_REQUEST_EXPORT } from '@/lib/graphql';

/** The metricType of a Shopify customer data request alert. Its subjectKey identifies the store and request. */
export const DATA_REQUEST_METRIC_TYPE = 'privacy';

/**
 * Downloads what ChannelSync stores for one Shopify customer data request, for a manager to send to
 * the store owner. The server refuses anyone who does not manage the client.
 */
export function DataRequestDownload({ clientId, requestKey }: { clientId: string; requestKey: string }) {
  const client = useApolloClient();
  const [state, setState] = useState<'idle' | 'loading' | 'forbidden' | 'error'>('idle');

  async function download() {
    setState('loading');
    try {
      const { data } = await client.query<{ shopifyDataRequestExport: string }>({
        // no-cache: customer data goes straight to the file and is never kept in Apollo's cache.
        query: SHOPIFY_DATA_REQUEST_EXPORT, variables: { clientId, requestKey }, fetchPolicy: 'no-cache',
      });
      if (!data?.shopifyDataRequestExport) throw new Error('empty export');
      const url = URL.createObjectURL(new Blob([data.shopifyDataRequestExport], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `shopify-data-request-${requestKey.split(':').pop()}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setState('idle');
    } catch (error) {
      const codes = (error as { errors?: { extensions?: { code?: unknown } }[] }).errors?.map(each => each.extensions?.code) ?? [];
      setState(codes.includes('FORBIDDEN') ? 'forbidden' : 'error');
    }
  }

  return (
    <span className="flex items-center gap-2 px-3 pb-2.5 pl-8 text-xs">
      <button
        type="button"
        onClick={() => void download()}
        disabled={state === 'loading'}
        className="inline-flex items-center gap-1 text-accent-blue underline-offset-4 hover:underline disabled:opacity-50"
      >
        <Download className="size-3" aria-hidden />
        {state === 'loading' ? 'Preparing…' : 'Download customer data'}
      </button>
      {state === 'forbidden' && <span role="alert" className="text-destructive">Only client managers can download this.</span>}
      {state === 'error' && <span role="alert" className="text-destructive">The download failed. Try again.</span>}
    </span>
  );
}
