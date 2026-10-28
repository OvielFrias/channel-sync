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

export function platformLabel(platform: string) {
  if (platform === 'shopify') return 'Shopify';
  if (platform === 'meta_ads') return 'Meta';
  if (platform === 'klaviyo') return 'Klaviyo';
  if (platform === 'omnisend') return 'Omnisend';
  return platform.replace('_', ' ');
}

/** Tab label, e.g. `Shopify · my-brand.myshopify.com` or `Meta · 1234567890`. */
export function channelLabel(integration: Integration) {
  return `${platformLabel(integration.platform)} · ${integration.sourceAccountId}`;
}

/**
 * Compact account label for selectors and tables:
 * - Shopify: strip `.myshopify.com` (e.g. `move-fwd-brand-a`)
 * - Meta: `act_` + `…` + last 4 digits (e.g. `act_…7465`)
 * - Falls back to raw id if short (e.g. `act_123`, `act_7465`)
 */
export function shortAccountLabel(integration: Integration): string {
  const raw = integration.sourceAccountId ?? '';
  if (integration.platform === 'shopify') {
    return raw.replace(/\.myshopify\.com$/i, '') || raw;
  }
  if (integration.platform === 'meta_ads') {
    const digits = raw.replace(/^act_/, '');
    if (/^\d+$/.test(digits)) {
      if (digits.length <= 4) {
        return raw;
      }
      return `act_\u2026${digits.slice(-4)}`;
    }
    const match = raw.match(/^(?:act_)?(.+)(\d{4})$/);
    if (match && match[1].length > 0) {
      return `act_\u2026${match[2]}`;
    }
    return raw;
  }
  return raw;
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
