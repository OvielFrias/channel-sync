import { productHandles } from './email-style.js';

// An email's stored HTML as plain text for reading, so Claude does not wade through markup.
// Nothing in the content is run or followed. The parser reads tags and common inline hiding styles,
// without evaluating stylesheets. Malformed markup can lose text (a literal "<b" in copy followed by an odd
// quote hides the rest of the email). GetEmailHtml is the fallback when the text looks truncated.

const MAX_TEXT = 20_000;
const MAX_LINKS = 100;
const MAX_HREF = 2_000;
// A tag with quoted attribute values, which may contain ">". Anything left unterminated (tag, quote, closer)
// runs to the end of the input, so each start position matches once and stored content cannot make matching slow.
const TAG = /<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>]|$)((?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*)(?:>|$)/gi;
// head, style and script with their content, comments, and declarations such as DOCTYPE, <![if !mso]> and <?xml ?>.
// An unclosed head ends at <body, as browsers do.
const HIDDEN = /<head\b[\s\S]*?(?:<\/head[^>]*(?:>|$)|(?=<body\b)|$)|<(style|script)\b[\s\S]*?(?:<\/\1[^>]*(?:>|$)|$)|<!--[\s\S]*?(?:-->|$)|<[!?][^>]*(?:>|$)/gi;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const ATTRIBUTES = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const HIDING_STYLE = /^(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|font-size\s*:\s*[+-]?(?:0+(?:\.0+)?|\.0+)(?:[a-z]+|%)?)\s*(?:!\s*important)?$/i;
const BLOCKS = new Set(['p', 'div', 'br', 'tr', 'td', 'th', 'table', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'blockquote', 'section', 'article', 'header', 'footer', 'center']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '\u2013', mdash: '\u2014',
  hellip: '\u2026', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', bull: '\u2022', copy: '\u00a9', reg: '\u00ae', trade: '\u2122',
  shy: '\u00ad', zerowidthspace: '\u200b', negativemediumspace: '\u200b', negativethickspace: '\u200b',
  negativethinspace: '\u200b', negativeverythinspace: '\u200b', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
  nobreak: '\u2060', af: '\u2061', applyfunction: '\u2061', it: '\u2062', invisibletimes: '\u2062', ic: '\u2063', invisiblecomma: '\u2063' };

function decode(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (whole, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

// Invisible padding, control characters (tab, line feed and carriage return stay: they are whitespace), bidi controls,
// word joiners and the Unicode Tags block, which can carry text a reader cannot see. U+200D goes too, so joined
// emoji (family, flags with a skin tone) fall apart into their parts.
const INVISIBLE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
/** The text without invisible and control code points. Applied to every piece of third-party text Claude reads. */
export const stripInvisible = (text: string): string => text.replace(INVISIBLE, '');

function hidesContent(attributes: string): boolean {
  for (const [, name, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(ATTRIBUTES)) {
    switch (name.toLowerCase()) {
      case 'hidden': return true;
      case 'style': {
        const style = decode(doubleQuoted ?? singleQuoted ?? unquoted ?? '').replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
        if (style.split(';').some(declaration => HIDING_STYLE.test(declaration.trim()))) return true;
        break;
      }
    }
  }
  return false;
}

function dropHiddenElements(html: string): string {
  const visible: string[] = [];
  let from = 0;
  let hiddenTag = '';
  let depth = 0;
  for (const match of html.matchAll(TAG)) {
    const [markup, closing, name, attributes] = match;
    const tag = name.toLowerCase();
    // matchAll always supplies the offset. A matching descendant tag must end before the hidden root can end.
    const start = match.index;
    const end = start + markup.length;
    if (depth) {
      if (tag === hiddenTag) {
        depth += closing ? -1 : 1;
        if (!depth) from = end;
      }
    } else if (!closing && hidesContent(attributes)) {
      visible.push(html.slice(from, start), ' ');
      from = end;
      if (!VOID.has(tag)) {
        hiddenTag = tag;
        depth = 1;
      }
    }
  }
  if (!depth) visible.push(html.slice(from));
  return visible.join('');
}

const attribute = (attributes: string, name: string) => {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attributes);
  // Stripped before whitespace is collapsed, so an entity for U+FEFF (which counts as whitespace) is dropped, not turned into a space.
  return match ? stripInvisible(decode(match[1] ?? match[2])).replace(/\s+/g, ' ').trim() : '';
};

/** Readable text, the distinct http and https links, and the Shopify product handles linked from an email's HTML. */
export function emailText(html: string): { text: string; links: string[]; productHandles: string[] } {
  // Line breaks in the source are only whitespace; block tags add the real ones.
  const visible = dropHiddenElements(html.replace(HIDDEN, ' ')).replace(/[\t\n\f\r ]+/g, ' ');
  const links = new Set<string>();
  const marked = visible.replace(TAG, (_, closing: string, name: string, attributes: string) => {
    const tag = name.toLowerCase();
    if (tag === 'img' && !closing) {
      const alt = attribute(attributes, 'alt');
      // The whole string is decoded once more below, so escape the already decoded alt.
      return alt ? `[image: ${alt.replace(/&/g, '&amp;')}]` : '[image]';
    }
    if (tag === 'a' && !closing) {
      const href = attribute(attributes, 'href');
      if (/^https?:\/\//i.test(href) && href.length <= MAX_HREF && links.size < MAX_LINKS) links.add(href);
    }
    return BLOCKS.has(tag) ? '\n' : '';
  });
  const text = stripInvisible(decode(marked))
    .split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  return {
    // A cut must not leave half of a surrogate pair, which strict JSON parsers reject.
    text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT).replace(/[\ud800-\udbff]$/, '').trimEnd() + '\n[text cut]' : text,
    links: [...links], productHandles: productHandles(stripInvisible(visible)).slice(0, MAX_LINKS),
  };
}
