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
  const letter = '<p>Hey, a quick note from me. Here are three tips for brewing.</p>' + '<p>We roast every bean by hand in small batches.</p>'.repeat(7);
  assert.deepEqual(guessStyle('<p>Hey, a quick note from me. Here are three tips for brewing.</p>'),
    { format: 'plain-text', intent: 'educational' });
  // A letter with a hero image and two more is still plain text.
  assert.equal(guessStyle('<img src="hero"><img src="a"><img src="b">' + letter).format, 'plain-text');
  assert.equal(guessStyle('<img src="a"><img src="b"><img src="c"><img src="d">' + letter).format, 'designed');
  // Images carrying the email with little copy.
  assert.deepEqual(guessStyle('<img src="a"><p>Introducing our new mug. 20% off this week!</p>'),
    { format: 'designed', intent: 'offer' });
  // Wording inside <style> is not read as copy.
  assert.equal(guessStyle('<style>.sale { color: red }</style><p>Our story so far.</p>').intent, 'story');
});
