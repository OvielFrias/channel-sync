import { formatCurrency } from '@/lib/utils';
import type { Integration, IntegrationConnectionStatus, ShopifyInventoryItem } from '@/types';
import type { BadgeProps } from '@/components/ui/badge';

export const LOW_STOCK_THRESHOLD = 5;

/** Shopify amounts arrive as decimal strings; non-USD stores keep their own currency. */
export function formatMoney(amount: string, currency: string) {
  const num = Number(amount);
  if (isNaN(num)) return amount;
  if (currency === 'USD') return formatCurrency(num, 2);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(num);
}

// Account labels live in one place (lib/connection-label) so every screen names an
// account the same way. Re-exported here because the channel tabs import them together.
export { channelLabel, formatConnectionLabel, platformLabel, shortId } from '@/lib/connection-label';

export type ConnectablePlatform = 'shopify' | 'meta_ads' | 'klaviyo' | 'omnisend';

const EMAIL_PLATFORMS: readonly string[] = ['klaviyo', 'omnisend'];

/**
 * Platforms a client can still connect. A client has at most one Shopify store, one Meta ad account and one email
 * platform, so a connected Klaviyo hides Omnisend too until it is removed. Pending connections count as taken.
 */
export function connectablePlatforms(integrations: Pick<Integration, 'platform'>[]): ConnectablePlatform[] {
  const taken = new Set(integrations.map((integration) => integration.platform));
  const hasEmail = EMAIL_PLATFORMS.some((platform) => taken.has(platform));
  return (['shopify', 'meta_ads', 'klaviyo', 'omnisend'] as const).filter((platform) =>
    EMAIL_PLATFORMS.includes(platform) ? !hasEmail : !taken.has(platform),
  );
}

export function isLowStock(item: Pick<ShopifyInventoryItem, 'tracked' | 'quantity'>): boolean {
  return item.tracked && item.quantity !== null && item.quantity <= LOW_STOCK_THRESHOLD;
}

/** True when no account of this platform has a working connection, so its tab needs setup. */
export function needsConnectionSetup(integrations: Integration[]): boolean {
  return !integrations.some((integration) => integration.connectionStatus === 'connected');
}

export function connectionBadgeVariant(status: IntegrationConnectionStatus): BadgeProps['variant'] {
  if (status === 'connected') return 'success';
  if (status === 'awaiting_install') return 'warning';
  if (status === 'not_registered') return 'destructive';
  return 'default';
}

export function connectionLabel(status: IntegrationConnectionStatus) {
  if (status === 'connected') return 'Connected';
  if (status === 'awaiting_install') return 'Awaiting merchant install';
  if (status === 'not_registered') return 'Not registered';
  return 'Disabled';
}

/** Compact state for channel rows, e.g. "Install not finished" next to a last-update time. */
export function connectionStateLabel(status: IntegrationConnectionStatus) {
  if (status === 'connected') return 'Connected';
  if (status === 'awaiting_install') return 'Install not finished';
  if (status === 'not_registered') return 'Not registered';
  return 'Disabled';
}

export const CONNECTION_COPY: Record<Exclude<IntegrationConnectionStatus, 'connected'>, string> = {
  awaiting_install:
    'The merchant still has to finish the Shopify install before orders and inventory can load.',
  not_registered:
    'This account is not registered with the agency app yet, so ChannelSync has no credentials to read it.',
  disabled:
    'This channel is turned off for this client. Enable it to resume syncing and data views.',
};
