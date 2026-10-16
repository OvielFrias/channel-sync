// Run with: npm test (node --experimental-strip-types --test)
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { missingScopes, normalizeShopDomain, readShopifyFlag, stepForStatus, suggestedAppName } = await import('./shopifySetup.ts');

test('store addresses normalize to the myshopify.com domain', () => {
  const cases = [
    ['my-store', 'my-store.myshopify.com'],
    ['my-store.myshopify.com', 'my-store.myshopify.com'],
    ['https://my-store.myshopify.com/', 'my-store.myshopify.com'],
    [' HTTPS://My-Store.MyShopify.com/admin/orders?x=1 ', 'my-store.myshopify.com'],
    ['admin.shopify.com/store/my-store', 'my-store.myshopify.com'],
    ['https://admin.shopify.com/store/my-store/products', 'my-store.myshopify.com'],
    ['mystore.com', null],
    ['', null],
    ['-bad', null],
    ['my store', null],
    ['evil.com/x.myshopify.com', null],
  ];
  for (const [input, expected] of cases) assert.equal(normalizeShopDomain(input), expected, input);
});

test('the guide resumes at the step that matches the store status', () => {
  assert.equal(stepForStatus(null), 1);
  assert.equal(stepForStatus(undefined), 1);
  assert.equal(stepForStatus('awaiting_credentials'), 2);
  assert.equal(stepForStatus('awaiting_install'), 4);
  assert.equal(stepForStatus('missing_scopes'), 5);
  assert.equal(stepForStatus('connected'), 5);
});

test('missing scopes accept a write scope in place of its read scope', () => {
  const required = 'read_orders,read_products,read_inventory,read_reports';
  assert.deepEqual(missingScopes('read_orders,write_products', required), ['read_inventory', 'read_reports']);
  assert.deepEqual(missingScopes(required, required), []);
  assert.deepEqual(missingScopes(null, 'read_orders'), ['read_orders']);
});

test('the suggested app name carries the client name', () => {
  assert.equal(suggestedAppName(' Acme Apparel '), 'ChannelSync – Acme Apparel');
});

test('callback flags become a message and the shop', () => {
  assert.equal(readShopifyFlag(''), null);
  assert.equal(readShopifyFlag('?meta=connected'), null);
  assert.deepEqual(readShopifyFlag('?shopify=connected&shop=acme.myshopify.com'),
    { ok: true, shop: 'acme.myshopify.com', message: 'Shopify store acme.myshopify.com connected.' });
  const missing = readShopifyFlag('?shopify=error&reason=missing_scopes&shop=acme.myshopify.com');
  assert.equal(missing.ok, false);
  assert.match(missing.message, /without every permission/);
  // Unknown reasons and junk shops fall back safely.
  const unknown = readShopifyFlag('?shopify=error&reason=<script>&shop=<b>x</b>');
  assert.equal(unknown.shop, null);
  assert.match(unknown.message, /Shopify rejected the install/);
});
