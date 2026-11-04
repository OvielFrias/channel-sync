import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guessStyle, productHandles } from './email-style.js';

test('product handles come from /products/ links only, once each', () => {
  const html = `<a href="https://shop.com/products/Blue-Mug?variant=1">Mug</a>
    <a href='https://shop.com/collections/all/products/blue-mug'>again</a>
    <a href="https://shop.com/products/tea-set#reviews">Tea</a>
    <a href="https://shop.com/pages/about">About</a>`;
  assert.deepEqual(productHandles(html), ['blue-mug', 'tea-set']);
});

test('style guess reads image count and wording', () => {
  assert.deepEqual(guessStyle('<p>Hey, a quick note from me. Here are three tips for brewing.</p><img src="logo.png">'),
    { format: 'plain-text', intent: 'educational' });
  assert.deepEqual(guessStyle('<img src="a"><img src="b"><p>Introducing our new mug. 20% off this week!</p>'),
    { format: 'designed', intent: 'offer' });
  // Wording inside <style> is not read as copy.
  assert.equal(guessStyle('<style>.sale { color: red }</style><p>Our story so far.</p>').intent, 'story');
});
