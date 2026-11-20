import { describe, expect, it } from 'vitest';
import { channelLabel, formatConnectionLabel, platformLabel, shortId } from './connection-label';

describe('shortId', () => {
  it('keeps an id that is already short', () => {
    expect(shortId('act_7465')).toBe('act_7465');
    expect(shortId('NwB7kQ')).toBe('NwB7kQ');
    expect(shortId('')).toBe('');
  });

  it('keeps only the last characters of a long id', () => {
    expect(shortId('gid://shopify/Shop/12345678')).toBe('…5678');
    expect(shortId('64f1c2a9e83b7d0012a4c5e1')).toBe('…c5e1');
    expect(shortId('1234567890')).toBe('…7890');
  });
});

describe('formatConnectionLabel', () => {
  it('uses a stored account name when there is one', () => {
    expect(
      formatConnectionLabel({
        platform: 'klaviyo',
        sourceAccountId: 'NwB7kQ',
        accountName: '  Brand A Email  ',
      }),
    ).toBe('Brand A Email');
  });

  it('turns a myshopify domain into the store handle', () => {
    expect(
      formatConnectionLabel({ platform: 'shopify', sourceAccountId: 'my-store.myshopify.com' }),
    ).toBe('my-store');
    expect(
      formatConnectionLabel({ platform: 'shopify', sourceAccountId: 'https://My-Store.myshopify.com/admin' }),
    ).toBe('my-store');
  });

  it('never shows a long Shopify shop GID or numeric store id in full', () => {
    expect(
      formatConnectionLabel({ platform: 'shopify', sourceAccountId: 'gid://shopify/Shop/12345678' }),
    ).toBe('Shopify · …5678');
    expect(formatConnectionLabel({ platform: 'shopify', sourceAccountId: '1234567890' })).toBe(
      'Shopify · …7890',
    );
  });

  it('shortens a Shopify shop GID even when its number part is brief', () => {
    expect(
      formatConnectionLabel({ platform: 'shopify', sourceAccountId: 'gid://shopify/Shop/1234' }),
    ).toBe('Shopify · …1234');
  });

  it('shortens Meta ad account numbers but keeps the act_ prefix', () => {
    expect(formatConnectionLabel({ platform: 'meta_ads', sourceAccountId: 'act_1092837465' })).toBe(
      'act_…7465',
    );
    expect(formatConnectionLabel({ platform: 'meta_ads', sourceAccountId: '9928172635' })).toBe(
      'act_…2635',
    );
  });

  it('keeps a Meta account id that is already short', () => {
    expect(formatConnectionLabel({ platform: 'meta_ads', sourceAccountId: 'act_123' })).toBe('act_123');
  });

  it('names an unnamed email account by platform and short id', () => {
    expect(
      formatConnectionLabel({ platform: 'omnisend', sourceAccountId: '64f1c2a9e83b7d0012a4c5e1' }),
    ).toBe('Omnisend · …c5e1');
  });

  it('falls back to the platform account when no id is stored', () => {
    expect(formatConnectionLabel({ platform: 'klaviyo', sourceAccountId: '   ' })).toBe(
      'Klaviyo account',
    );
  });

  it('does not repeat the platform when the label already carries it', () => {
    expect(
      channelLabel({ platform: 'shopify', sourceAccountId: 'gid://shopify/Shop/12345678' }),
    ).toBe('Shopify · …5678');
    expect(channelLabel({ platform: 'shopify', sourceAccountId: 'my-store.myshopify.com' })).toBe(
      'Shopify · my-store',
    );
    expect(channelLabel({ platform: 'meta_ads', sourceAccountId: 'act_1092837465' })).toBe(
      'Meta · act_…7465',
    );
  });
});

describe('platformLabel', () => {
  it('names the known platforms and de-snake-cases the rest', () => {
    expect(platformLabel('meta_ads')).toBe('Meta');
    expect(platformLabel('tiktok_ads')).toBe('tiktok ads');
  });
});
