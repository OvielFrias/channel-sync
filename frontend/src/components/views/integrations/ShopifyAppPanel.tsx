import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { Check, Copy } from 'lucide-react';
import { GET_SHOPIFY_SETUP } from '@/lib/graphql';
import type { ShopifySetup } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = useCallback(async () => {
    setError(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(true);
    }
  }, [value]);

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void copy()}
        aria-label={`Copy ${label}`}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
      {error && <span role="status" className="text-xs text-destructive">Copy failed</span>}
    </div>
  );
}

const URL_FIELDS: { key: keyof Pick<ShopifySetup, 'appUrl' | 'redirectUrl' | 'webhookUrl'>; label: string }[] = [
  { key: 'appUrl', label: 'App URL' },
  { key: 'redirectUrl', label: 'Allowed redirect URL' },
  { key: 'webhookUrl', label: 'Webhook URL' },
];

/**
 * Admin-only Shopify app status for Settings → Connections. Everything is
 * configured in the Shopify Dev Dashboard; this panel only reports what the
 * server can build and lets an admin copy the URLs into that dashboard.
 */
export function ShopifyAppPanel() {
  const { data, loading, error } = useQuery<{ shopifySetup: ShopifySetup }>(GET_SHOPIFY_SETUP, {
    fetchPolicy: 'cache-and-network',
  });
  const setup = data?.shopifySetup;

  if (loading && !setup) {
    return (
      <div className="space-y-2" data-testid="shopify-setup-loading">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }

  if (error && !setup) {
    return (
      <div className="space-y-1">
        <p className="text-sm text-destructive">Could not load the Shopify app status: {error.message}</p>
        <p className="text-sm text-muted-foreground">
          You can still connect a store with its own custom app client ID and secret.
        </p>
      </div>
    );
  }

  const configured = setup?.platformAppConfigured ?? false;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {configured ? (
          <Badge variant="success">Platform app configured</Badge>
        ) : (
          <Badge variant="outline">Per-store custom apps</Badge>
        )}
      </div>

      {configured ? (
        <p className="text-sm text-muted-foreground">
          The agency platform app handles installs. Use each store&apos;s own custom app only when a
          merchant requires it.
        </p>
      ) : (
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            Each store can use its own custom-distribution app: enter that store&apos;s client ID and
            secret when you connect it.
          </p>
          <p>
            Setting <code className="font-mono text-xs">SHOPIFY_APP_CLIENT_ID</code> and{' '}
            <code className="font-mono text-xs">SHOPIFY_APP_CLIENT_SECRET</code> on the server
            enables one-click installs for every store.
          </p>
        </div>
      )}

      {!setup?.oauthPublicUrl && (
        <p className="rounded-md border border-warning/40 bg-warning/10 p-2.5 text-sm text-warning">
          <code className="font-mono text-xs">SHOPIFY_OAUTH_PUBLIC_URL</code> must be set on the
          server before any install link will work.
        </p>
      )}

      <div className="space-y-1.5">
        <p className="text-xs text-muted-foreground">
          Paste these into the app&apos;s configuration in the Shopify Dev Dashboard.
        </p>
        <div className="divide-y rounded-md border">
          {URL_FIELDS.map(({ key, label }) => {
            const value = setup?.[key] ?? null;
            return (
              <div key={key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="text-xs font-medium">{label}</p>
                  <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {value ?? 'Not set'}
                  </p>
                </div>
                {value && <CopyButton value={value} label={label} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
