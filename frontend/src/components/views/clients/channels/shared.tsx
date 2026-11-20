import type { ReactNode } from 'react';
import { navigate } from '@/lib/router';
import { cn } from '@/lib/utils';
import type { Integration } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import {
  CONNECTION_COPY,
  connectionBadgeVariant,
  connectionLabel,
  formatConnectionLabel,
} from './channel-utils';

/** Inline result of a sync or other action: a dot plus one line, red only for errors. */
export function StatusNote({ tone, children }: { tone: 'success' | 'error'; children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 rounded-md border p-3 text-sm">
      <span
        aria-hidden
        className={cn('size-1.5 shrink-0 rounded-full', tone === 'success' ? 'bg-success' : 'bg-destructive')}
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
          <span className="truncate font-mono text-xs text-muted-foreground" title={integration.sourceAccountId}>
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
            <span key={integration.id} className="inline-flex items-center gap-2">
              <Badge variant={connectionBadgeVariant(integration.connectionStatus)}>
                {connectionLabel(integration.connectionStatus)}
              </Badge>
              <span className="truncate font-mono text-xs text-muted-foreground" title={integration.sourceAccountId}>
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
        role="tablist"
        aria-label="Select account"
        className={cn(
          'inline-flex h-8 items-center rounded-md border bg-muted/60 p-0.5 text-muted-foreground',
          className,
        )}
      >
        {options.map((opt) => {
          const isSelected = opt.id === value;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => onChange(opt.id)}
              className={cn(
                'inline-flex items-center justify-center whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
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
  platform: 'shopify' | 'meta_ads';
}) {
  const prompt =
    platform === 'shopify'
      ? 'No Shopify store connected for this client'
      : 'No Meta ad account connected for this client';

  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-card/40 p-8 text-center sm:p-12">
      <p className="text-sm font-medium text-foreground">{prompt}</p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => navigate('/settings/connections')}
      >
        Manage connections
      </Button>
    </div>
  );
}
