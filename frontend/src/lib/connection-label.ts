// One place that turns a stored integration into something a person can read.
// Provider ids are long and opaque (Shopify shop GIDs, Meta ad account numbers,
// Klaviyo ULIDs), so only a label built here is safe to show in client-facing UI.
// The raw id stays available to callers for a title tooltip or a support screen.

const ELLIPSIS = '\u2026';

/** The integration fields a label needs; an Integration or a client overview channel both fit. */
export interface ConnectionIdentity {
  platform: string;
  sourceAccountId: string;
  /** Stored display name, currently the Klaviyo or Omnisend account name. */
  accountName?: string | null;
}

export function platformLabel(platform: string): string {
  if (platform === 'shopify') return 'Shopify';
  if (platform === 'meta_ads') return 'Meta';
  if (platform === 'klaviyo') return 'Klaviyo';
  if (platform === 'omnisend') return 'Omnisend';
  return platform.replace('_', ' ');
}

/**
 * Last few characters of a long id, e.g. `gid://shopify/Shop/12345678` → `…5678`.
 * An id of 8 characters or fewer (like `act_7465`) is kept whole: shortening it
 * would hide more than it saves.
 */
export function shortId(id: string, tail = 4): string {
  const value = (id ?? '').trim();
  if (!value) return '';
  return value.length <= 8 ? value : `${ELLIPSIS}${value.slice(-tail)}`;
}

/** `my-brand.myshopify.com` (or a store handle) → `my-brand`; a shop GID falls back to its digits. */
function shopifyLabel(raw: string): string {
  // A Shopify GID is opaque whatever its length, so it always loses its head.
  const shopGid = /^gid:\/\/shopify\/shop\/(.+)$/i.exec(raw);
  if (shopGid?.[1]) return `${platformLabel('shopify')} \u00b7 ${ELLIPSIS}${shopGid[1].slice(-4)}`;

  const handle = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]!
    .replace(/\.myshopify\.com$/, '');

  // A long number is a store id someone pasted in, not a handle worth showing.
  if (/^\d{5,}$/.test(handle)) return `${platformLabel('shopify')} \u00b7 ${shortId(handle)}`;
  return handle;
}

/** `act_1092837465` → `act_…7465`, keeping ids that are already short. */
function metaAdsLabel(raw: string): string {
  const digits = raw.replace(/^act_/i, '');
  if (!/^\d+$/.test(digits)) return shortId(raw);
  if (digits.length <= 4) return raw;
  return `act_${ELLIPSIS}${digits.slice(-4)}`;
}

/**
 * Human-friendly name for a connected account:
 * 1. the stored display name (Klaviyo or Omnisend account name);
 * 2. the Shopify store handle (`my-store.myshopify.com` → `my-store`) or Meta `act_…1234`;
 * 3. otherwise the platform plus the shortened id, e.g. `Klaviyo · …c5e1`.
 */
export function formatConnectionLabel(connection: ConnectionIdentity): string {
  const name = connection.accountName?.trim();
  if (name) return name;

  const raw = (connection.sourceAccountId ?? '').trim();
  if (!raw) return `${platformLabel(connection.platform)} account`;
  if (connection.platform === 'shopify') return shopifyLabel(raw);
  if (connection.platform === 'meta_ads') return metaAdsLabel(raw);
  return `${platformLabel(connection.platform)} \u00b7 ${shortId(raw)}`;
}

/** Platform-qualified label for places that show accounts of mixed platforms, e.g. `Shopify · my-store`. */
export function channelLabel(connection: ConnectionIdentity): string {
  const platform = platformLabel(connection.platform);
  const label = formatConnectionLabel(connection);
  return label.startsWith(`${platform} \u00b7 `) ? label : `${platform} \u00b7 ${label}`;
}
