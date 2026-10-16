// Pure helpers for the Shopify setup guide, kept free of React so they can be tested on their own.
// normalizeShopDomain mirrors the backend (backend/src/services/shopify-oauth.ts), which has the final say.

export type ShopifySetupStatus = 'awaiting_credentials' | 'awaiting_install' | 'connected' | 'missing_scopes';

export const WIZARD_STEPS = ['Store', 'Create the app', 'Credentials', 'Install', 'Connected'] as const;

/** "my-store", "https://my-store.myshopify.com/" or "admin.shopify.com/store/my-store" -> "my-store.myshopify.com". */
export function normalizeShopDomain(input: string): string | null {
  const text = input.trim().toLowerCase().replace(/^https?:\/\//, '');
  const adminPath = /^admin\.shopify\.com\/store\/([^/?#]+)/.exec(text);
  const host = adminPath ? adminPath[1] : text.replace(/[/?#].*$/, '');
  const shop = host.endsWith('.myshopify.com') ? host : host + '.myshopify.com';
  return shop.length <= 100 && /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop) ? shop : null;
}

/** The step (1-5) to open the guide at for a store's current status; step 1 when there is no store yet. */
export function stepForStatus(status: ShopifySetupStatus | null | undefined): number {
  switch (status) {
    case 'awaiting_credentials': return 2;
    case 'awaiting_install': return 4;
    case 'connected':
    case 'missing_scopes': return 5;
    default: return 1;
  }
}

/** Required scopes the store did not grant. A write scope covers its read scope. */
export function missingScopes(granted: string | null, required: string): string[] {
  const have = new Set((granted ?? '').split(',').map(scope => scope.trim()));
  return required.split(',').filter(scope => !have.has(scope) && !have.has(scope.replace('read_', 'write_')));
}

export const STATUS_LABELS: Record<ShopifySetupStatus, string> = {
  awaiting_credentials: 'Needs app credentials',
  awaiting_install: 'Waiting for install',
  missing_scopes: 'Missing permissions',
  connected: 'Connected',
};

export function suggestedAppName(clientName: string): string {
  return `ChannelSync – ${clientName.trim()}`;
}

const CALLBACK_ERRORS: Record<string, string> = {
  state: 'The install link expired or was opened in a different browser. Open the install link again from the setup guide.',
  missing_scopes: 'The store was installed without every permission ChannelSync needs. Open the setup guide on the client to fix it.',
  not_registered: "This store isn't registered yet. Finish step 3 of the setup guide, then open the install link again.",
  install: 'Shopify rejected the install. Check that the Client ID and Client secret match the app, then open the install link again.',
};

/** /shopify/callback sends the browser to /?shopify=connected&shop=... or ?shopify=error&reason=...&shop=... */
export function readShopifyFlag(search: string): { ok: boolean; message: string; shop: string | null } | null {
  const params = new URLSearchParams(search);
  const flag = params.get('shopify');
  const shop = params.get('shop') ? normalizeShopDomain(params.get('shop') ?? '') : null;
  if (flag === 'connected') return { ok: true, shop, message: shop ? `Shopify store ${shop} connected.` : 'Shopify store connected.' };
  if (flag === 'error') return { ok: false, shop, message: CALLBACK_ERRORS[params.get('reason') ?? ''] ?? CALLBACK_ERRORS.install };
  return null;
}
