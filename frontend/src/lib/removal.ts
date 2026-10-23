// Pure helpers for removing integrations and clients, kept free of React so they can be tested on their own.

import type { OrganizationRole } from '@/types';

/** Mirrors the backend: only an organization's OWNERs and ADMINs manage its clients. Platform admin alone is not enough. */
export function managesOrganization(organizations: { id: string; myRole: OrganizationRole | null }[] | undefined, organizationId: string | undefined): boolean {
  const role = organizations?.find(organization => organization.id === organizationId)?.myRole;
  return role === 'OWNER' || role === 'ADMIN';
}

/** The backend compares the typed name exactly, so the button only enables on an exact match. */
export function confirmNameMatches(typed: string, clientName: string): boolean {
  return typed === clientName;
}

const SHOPIFY_UNINSTALL = 'ChannelSync asks Shopify to cancel its access. To take the app off the store as well, '
  + 'uninstall it in the Shopify admin under Settings > Apps and sales channels.';

/** What the confirmation dialog says before an integration is removed. */
export function integrationRemovalNotes(platform: string, setupFinished = true): string[] {
  if (platform === 'klaviyo' || platform === 'omnisend') {
    const name = platform === 'klaviyo' ? 'Klaviyo' : 'Omnisend';
    return [
      'The account link and the API key ChannelSync stored are deleted.',
      'This cannot be undone.',
      `ChannelSync cannot revoke the key itself. Delete it in ${name} as well.`,
    ];
  }
  const notes = [
    setupFinished
      ? 'All data ChannelSync has stored for this account is deleted: daily totals, orders and refunds.'
      : platform === 'shopify'
        ? 'The store and the app credentials you entered are deleted, so you can start the setup again.'
        : 'Nothing has been synced for this account yet.',
    'This cannot be undone.',
  ];
  if (platform === 'shopify') notes.push(SHOPIFY_UNINSTALL);
  if (platform === 'meta_ads') notes.push('The agency Meta connection stays in place. Only this ad account is unlinked from the client, and it can be linked again later.');
  return notes;
}

/** What the confirmation dialog says before a client is deleted. */
export function clientRemovalNotes(integrationCount: number, hasShopify: boolean): string[] {
  const accounts = integrationCount === 1 ? '1 connected account' : `${integrationCount} connected accounts`;
  return [
    `The client, its ${accounts}, every stored metric, its notes, and its analyst assignments are deleted.`,
    'This cannot be undone.',
    ...(hasShopify ? [SHOPIFY_UNINSTALL] : []),
  ];
}
