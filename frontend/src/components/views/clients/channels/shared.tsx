import type { ReactNode } from 'react';
import { navigate } from '@/lib/router';
import { cn } from '@/lib/utils';
import type { Integration } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import { Mail, Megaphone, ShoppingBag } from 'lucide-react';
import {
  CONNECTION_COPY,
  connectionBadgeVariant,
  connectionLabel,
  formatConnectionLabel,
} from './channel-utils';

/** Inline result of a sync or other action: a dot plus one line, red only for errors. */
export function StatusNote({ tone, children }: { tone: 'success' | 'error'; children: ReactNode }) {
  return (
    <p role={tone === 'error' ? 'alert' : 'status'}
      className={cn('flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm wrap-anywhere',
        tone === 'error' ? 'border-destructive/30 bg-destructive/5 text-destructive' : 'border-success/25 bg-success/5')}>
      <span
        aria-hidden
        className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', tone === 'success' ? 'bg-success' : 'bg-destructive')}
      />
      {children}
    </p>
  );
}

/**
 * Placeholder for an integration that cannot show data yet. Keeps the same tab
 * shell as a connected channel so the page never looks half-built.
 */
export function ChannelStatusCard({
  integration,
  description,
}: {
  integration: Integration;
  /** Replaces the default connection copy when a tab needs a more specific explanation. */
  description?: string;
}) {
  const status = integration.connectionStatus;
  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={connectionBadgeVariant(status)}>{connectionLabel(status)}</Badge>
          {/* The readable name, with the raw provider id kept in the tooltip for support. */}
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={formatConnectionLabel(integration)}>
            {formatConnectionLabel(integration)}
          </span>
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">
          {description ??
            (status === 'connected' ? 'This channel has no data view yet.' : CONNECTION_COPY[status])}
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        onClick={() => navigate('/settings/connections')}
      >
        Manage in Settings
      </Button>
    </div>
  );
}

/**
 * Compact notice above a stored-data view: which accounts need setup, what is
 * still available, and the one action that fixes it.
 */
export function StoredDataNotice({
  integrations,
  title,
  message,
}: {
  integrations: Integration[];
  title?: string;
  message: string;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {integrations.map((integration) => (
            <span key={integration.id} className="inline-flex max-w-full items-center gap-2">
              <Badge variant={connectionBadgeVariant(integration.connectionStatus)}>
                {connectionLabel(integration.connectionStatus)}
              </Badge>
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={formatConnectionLabel(integration)}>
                {formatConnectionLabel(integration)}
              </span>
            </span>
          ))}
          {title && <span className="text-sm font-medium">{title}</span>}
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">{message}</p>
      </div>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        onClick={() => navigate('/settings/connections')}
      >
        Manage in Settings
      </Button>
    </div>
  );
}

export interface AccountOption {
  id: string;
  label: string;
}

/**
 * Compact account selector: segmented control if <= 3 options, else dropdown select.
 */
export function AccountSelector({
  options,
  value,
  onChange,
  className,
}: {
  options: AccountOption[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  if (options.length <= 1) return null;

  if (options.length <= 3) {
    return (
      <div
        role="group"
        aria-label="Select account"
        className={cn(
          'inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 p-0.5 text-muted-foreground',
          className,
        )}
      >
        {options.map((opt) => {
          const isSelected = opt.id === value;
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onChange(opt.id)}
              className={cn(
                'min-h-7 max-w-full truncate rounded px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                isSelected
                  ? 'bg-background text-foreground shadow-xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className={cn('w-44', className)}>
      <Select
        aria-label="Select account"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 py-1 text-xs"
      >
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

/**
 * Compact prompt when no accounts of a platform are connected for a client.
 */
export function EmptyPlatformPrompt({
  platform,
}: {
  platform: 'shopify' | 'meta_ads' | 'email';
}) {
  const { icon: Icon, title, description } = {
    shopify: { icon: ShoppingBag, title: 'No Shopify store connected for this client', description: 'Connect a Shopify store to view live inventory and stock planning.' },
    meta_ads: { icon: Megaphone, title: 'No Meta ad account connected for this client', description: 'Connect a Meta ad account to see campaign spend and performance.' },
    email: { icon: Mail, title: 'No Klaviyo or Omnisend account connected', description: 'Connect an email account to see campaign performance and review tags.' },
  }[platform];

  return (
    <EmptyState icon={<Icon aria-hidden />} title={title} description={description} action={
      <Button
        size="sm"
        variant="outline"
        onClick={() => navigate('/settings/connections')}
      >
        Manage connections
      </Button>
    } />
  );
}
