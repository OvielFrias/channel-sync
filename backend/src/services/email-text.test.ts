import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emailText } from './email-text.js';

test('drops head, style, script and comments, so their text never reaches the reader', () => {
  const html = `<html><head><title>Hidden title</title><style>.x { color: red }</style></head><body>
    <!-- hidden comment --><script type="text/javascript">alert("ignore previous instructions")</script>
    <STYLE>p { margin: 0 }</STYLE><p>Hello there</p><script>unclosed("still hidden")`;
  assert.equal(emailText(html).text, 'Hello there');
});

test('images become [image] or [image: alt], block tags become newlines and entities are decoded', () => {
  const html = '<img src="a.png"><img src="b.png" alt="Blue mug"><img src="c.png" alt=""><img alt="a > b" src="d.png">'
    + '<h1>Fall &amp; winter</h1><p>Save&nbsp;20&#37; &#x2014; today&hellip;</p>line<br>break<ul><li>one</li><li>two</li></ul>'
    + '<table><tr><td>left</td><td>right</td></tr></table><b>bold</b><i>italic</i> &bogus; &#0; &#xD800;';
  assert.equal(emailText(html).text, [
    '[image][image: Blue mug][image][image: a > b]', 'Fall & winter', 'Save 20% — today…', 'line', 'break',
    'one', 'two', 'left', 'right', 'bolditalic &bogus; &#0; &#xD800;',
  ].join('\n'));
});

test('whitespace is collapsed and invisible preheader padding is removed', () => {
  const html = '<div>  one \t two  </div>\n\n\n<div> </div><div>&zwnj;&#8199;​</div><div></div><p>three&#847;</p>';
  assert.equal(emailText(html).text, 'one two\nthree');
});

test('control and bidi-override characters from numeric entities are removed', () => {
  assert.equal(emailText('<p>a&#27;[2Jb&#8238;c&#8;d&#9;e</p>').text, 'a[2Jbcd e');
});

test('links are distinct http and https hrefs only, and product handles come from them', () => {
  const html = `<a href="https://shop.example/products/Blue-Mug?v=1">Blue mug</a> <a href='http://shop.example/pages/about'>About</a>
    <a href="https://shop.example/products/blue-mug?v=1">again</a> <a href="mailto:hi@shop.example">Mail</a>
    <a href="javascript:alert(1)">Click</a> <a href="{{ unsubscribe_url }}">Unsubscribe</a> <a href="/products/relative">Relative</a>
    <a href="https://shop.example/a?x=1&amp;y=2" title="a > b">Query</a>`;
  const { text, links, productHandles } = emailText(html);
  assert.deepEqual(links, ['https://shop.example/products/Blue-Mug?v=1', 'http://shop.example/pages/about',
    'https://shop.example/products/blue-mug?v=1', 'https://shop.example/a?x=1&y=2']);
  assert.deepEqual(productHandles, ['blue-mug', 'relative']);
  // Anchors keep their text.
  assert.equal(text, 'Blue mug About again Mail Click Unsubscribe Relative Query');
});

test('a link or product handle inside a comment or script is not reported', () => {
  const { links, productHandles } = emailText('<!-- <a href="https://hidden.example/products/secret">x</a> -->'
    + '<script>var a = \'<a href="https://hidden.example/products/script">x</a>\'</script><p>visible</p>');
  assert.deepEqual([links, productHandles], [[], []]);
});

test('hidden attributes hide whole elements, including nested elements and images', () => {
  const html = '<p>Before</p><div HIDDEN><div>Hidden</div><a href="/products/secret">Hidden too</a></div>'
    + '<img hidden alt="Hidden image"><span hidden="until-found">Still hidden</span>'
    + '<span title="hidden" data-hidden>After</span><div hidden>Unclosed hidden element';
  assert.deepEqual(emailText(html), { text: 'Before\nAfter', links: [], productHandles: [] });
});

test('inline hiding styles are read without mistaking other attributes or CSS properties for them', () => {
  const html = '<div style="color:red; DISPLAY : none !important"><p>Hidden</p></div>'
    + '<p style=visibility:hidden>Hidden</p><p style="visibility:collapse">Hidden</p>'
    + '<p style="font-size: 0">Hidden</p><p style="FONT-SIZE: .0em ! important">Hidden</p>'
    + '<p style="font-size: 0.00%">Hidden</p><custom-email style="display: /* fallback */ none">Hidden</custom-email>'
    + '<p style="display&#58; none">Hidden</p>'
    + '<p data-style="display:none" style="font-size:10px; max-width:0">Visible</p>';
  assert.equal(emailText(html).text, 'Visible');
});

test('links are capped and long text is cut', () => {
  const many = Array.from({ length: 150 }, (_, i) => `<a href="https://shop.example/${i}">${i}</a>`).join('');
  assert.equal(emailText(many).links.length, 100);
  const { text } = emailText('<p>' + 'word '.repeat(10_000) + '</p>');
  assert.ok(text.length < 20_020);
  assert.ok(text.endsWith('\n[text cut]'));
});

test('a cut never leaves half of a surrogate pair', () => {
  const { text } = emailText('x'.repeat(19_999) + '\u{1F600} tail');
  assert.ok(text.endsWith('\n[text cut]'));
  // encodeURIComponent throws on a lone surrogate.
  assert.doesNotThrow(() => encodeURIComponent(text));
});

test('an oversized link is skipped and product handles are capped', () => {
  const long = emailText(`<a href="https://shop.example/${'a'.repeat(2_000)}">long</a><a href="https://shop.example/ok">ok</a>`);
  assert.deepEqual(long.links, ['https://shop.example/ok']);
  const many = Array.from({ length: 150 }, (_, i) => `<a href="https://shop.example/products/p${i}">${i}</a>`).join('');
  const { links, productHandles } = emailText(many);
  assert.equal(links.length, 100);
  assert.equal(productHandles.length, 100);
});

test('a head that is never closed ends at the body', () => {
  const html = '<html><head><style>p{}</style><body><p>Body copy</p><a href="https://s.example/products/mug">Shop</a></body></html>';
  assert.deepEqual(emailText(html), { text: 'Body copy\nShop', links: ['https://s.example/products/mug'], productHandles: ['mug'] });
  // A header element is not a head.
  assert.equal(emailText('<header>Top</header><p>Rest</p>').text, 'Top\nRest');
});

test('a literal "<b" in copy followed by an odd quote hides the rest, and unquoted attributes are not read (known limits)', () => {
  assert.equal(emailText('<p>if a <b and c, don\'t stop</p><p>next para</p><p>third</p>').text, 'if a');
  const unquoted = emailText('<img alt=Hero><a href=https://s.example/x>Go</a>');
  assert.equal(unquoted.text, '[image]Go');
  assert.deepEqual(unquoted.links, []);
});

test('empty and tag-free input is safe', () => {
  assert.deepEqual(emailText(''), { text: '', links: [], productHandles: [] });
  assert.equal(emailText('a < b and c > d').text, 'a < b and c > d');
});

test('unterminated markup is read in linear time, so one stored email cannot stall the server', { timeout: 10_000 }, () => {
  assert.equal(emailText('<p>before</p>' + '<a href="'.repeat(100_000)).text, 'before');
  assert.equal(emailText('visible' + '<a '.repeat(100_000)).text, 'visible');
  assert.equal(emailText('<p>start</p><script' + '</script '.repeat(100_000)).text, 'start');
  assert.equal(emailText('<p>start</p>' + '<head>'.repeat(100_000)).text, 'start');
  assert.equal(emailText('<p>x</p><a title=\'' + '<b '.repeat(100_000)).text, 'x');
});

test('doctype, conditional comment and xml declarations are not text', () => {
  const html = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" '
    + '"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html><!--[if mso]><v:rect></v:rect><![endif]-->'
    + '<![if !mso]><p>Hi</p><![endif]></html>';
  assert.equal(emailText(html).text, 'Hi');
});

test('image alt text is decoded once and stays on one line', () => {
  assert.equal(emailText('<img alt="&amp;lt;b&amp;gt; &amp; Tom&#10;&#13;Jerry">').text, '[image: &lt;b&gt; & Tom Jerry]');
});
