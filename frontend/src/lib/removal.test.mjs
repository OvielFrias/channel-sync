// Run with: npm test (node --experimental-strip-types --test)
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { clientRemovalNotes, confirmNameMatches, integrationRemovalNotes, managesOrganization } = await import('./removal.ts');

test('only organization owners and admins see delete actions', () => {
  const organizations = [{ id: 'org-a', myRole: 'OWNER' }, { id: 'org-b', myRole: 'ADMIN' }, { id: 'org-c', myRole: 'ANALYST' }];
  assert.equal(managesOrganization(organizations, 'org-a'), true);
  assert.equal(managesOrganization(organizations, 'org-b'), true);
  assert.equal(managesOrganization(organizations, 'org-c'), false);
  assert.equal(managesOrganization(organizations, 'org-x'), false);
  assert.equal(managesOrganization(undefined, 'org-a'), false);
  assert.equal(managesOrganization(organizations, undefined), false);
});

test('the client name must be typed exactly', () => {
  assert.equal(confirmNameMatches('Acme Apparel', 'Acme Apparel'), true);
  for (const typed of ['acme apparel', 'Acme Apparel ', 'Acme', '']) assert.equal(confirmNameMatches(typed, 'Acme Apparel'), false);
});

test('removal notes say what goes, that it is permanent, and how to uninstall the Shopify app', () => {
  const shopify = integrationRemovalNotes('shopify').join(' ');
  assert.match(shopify, /cannot be undone/);
  assert.match(shopify, /stored/);
  assert.match(shopify, /uninstall it in the Shopify admin/);
  assert.match(integrationRemovalNotes('shopify', false).join(' '), /start the setup again/);
  const meta = integrationRemovalNotes('meta_ads').join(' ');
  assert.match(meta, /agency Meta connection stays/);
  assert.doesNotMatch(meta, /Shopify/);
  assert.match(clientRemovalNotes(1, false).join(' '), /1 connected account,/);
  assert.match(clientRemovalNotes(3, true).join(' '), /3 connected accounts.*uninstall it in the Shopify admin/);
  assert.doesNotMatch(clientRemovalNotes(2, false).join(' '), /Shopify/);
});
