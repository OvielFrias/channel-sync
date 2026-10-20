import { describe, expect, it } from 'vitest';
import { clientRemovalNotes, confirmNameMatches, integrationRemovalNotes, managesOrganization } from './removal';

describe('removal helpers', () => {
  it('only organization owners and admins see delete actions', () => {
    const organizations = [
      { id: 'org-a', myRole: 'OWNER' as const },
      { id: 'org-b', myRole: 'ADMIN' as const },
      { id: 'org-c', myRole: 'ANALYST' as const },
    ];
    expect(managesOrganization(organizations, 'org-a')).toBe(true);
    expect(managesOrganization(organizations, 'org-b')).toBe(true);
    expect(managesOrganization(organizations, 'org-c')).toBe(false);
    expect(managesOrganization(organizations, 'org-x')).toBe(false);
    expect(managesOrganization(undefined, 'org-a')).toBe(false);
    expect(managesOrganization(organizations, undefined)).toBe(false);
  });

  it('requires the client name typed exactly', () => {
    expect(confirmNameMatches('Acme Apparel', 'Acme Apparel')).toBe(true);
    for (const typed of ['acme apparel', 'Acme Apparel ', 'Acme', '']) {
      expect(confirmNameMatches(typed, 'Acme Apparel')).toBe(false);
    }
  });

  it('says what goes, that it is permanent, and how to uninstall the Shopify app', () => {
    const shopify = integrationRemovalNotes('shopify').join(' ');
    expect(shopify).toMatch(/cannot be undone/);
    expect(shopify).toMatch(/stored/);
    expect(shopify).toMatch(/uninstall it in the Shopify admin/);
    expect(integrationRemovalNotes('shopify', false).join(' ')).toMatch(/start the setup again/);
    const meta = integrationRemovalNotes('meta_ads').join(' ');
    expect(meta).toMatch(/agency Meta connection stays/);
    expect(meta).not.toMatch(/Shopify/);
    // An unsynced Meta account has no store or app credentials to mention.
    expect(integrationRemovalNotes('meta_ads', false).join(' ')).not.toMatch(/store|credentials/);
    expect(clientRemovalNotes(1, false).join(' ')).toMatch(/1 connected account,/);
    expect(clientRemovalNotes(3, true).join(' ')).toMatch(/3 connected accounts.*uninstall it in the Shopify admin/);
    expect(clientRemovalNotes(2, false).join(' ')).not.toMatch(/Shopify/);
  });
});
