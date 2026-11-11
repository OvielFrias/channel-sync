// Product links and a rough style guess read from an email's HTML. Both are suggestions:
// a user approves or changes them, and only approved tags count in the analytics.

export const EMAIL_FORMATS = ['plain-text', 'designed'] as const;
export const EMAIL_INTENTS = ['offer', 'launch', 'educational', 'story', 'social-proof'] as const;
export type EmailFormat = typeof EMAIL_FORMATS[number];
export type EmailIntent = typeof EMAIL_INTENTS[number];

/** Shopify product handles the email links to (`/products/<handle>`), lowercased, without repeats. */
export function productHandles(html: string): string[] {
  const handles = new Set<string>();
  for (const [, href] of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const match = /\/products\/([^/?#&\s]+)/i.exec(href);
    if (match) handles.add(match[1].toLowerCase());
  }
  return [...handles];
}

// First match wins, so an email with a discount code is an offer even if it also launches something.
const INTENT_RULES: [EmailIntent, RegExp][] = [
  ['offer', /\d+\s?% off|\bsale\b|\bdiscount|\b(use|promo) code\b|\bfree shipping\b|\bbogo\b/],
  ['launch', /\bnew arrivals?\b|\bjust (dropped|launched|landed)\b|\bintroducing\b|\bnow available\b|\bback in stock\b/],
  ['social-proof', /\breviews?\b|★|\bcustomers (say|love)\b|\btestimonials?\b/],
  ['educational', /\bhow to\b|\btips?\b|\bguide\b|\bstep[- ]by[- ]step\b|\bdid you know\b/],
];

// A letter with a hero image and a couple more still reads as plain text; past this it is built from images.
const PLAIN_TEXT_MAX_IMAGES = 3;
// Below this much copy, any image carries the email (footers alone run to about 40 words).
const PLAIN_TEXT_MIN_WORDS = 60;

/**
 * Plain-text when it is mostly written copy: no images, or a few images around real copy.
 * Intent from the first matching wording rule, else story.
 */
export function guessStyle(html: string): { format: EmailFormat; intent: EmailIntent } {
  const images = html.match(/<img\b/gi)?.length ?? 0;
  const text = html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replaceAll('&nbsp;', ' ').toLowerCase();
  const words = text.split(/\s+/).filter(word => /[a-z]/.test(word)).length;
  const plain = images === 0 || (images <= PLAIN_TEXT_MAX_IMAGES && words >= PLAIN_TEXT_MIN_WORDS);
  return {
    format: plain ? 'plain-text' : 'designed',
    intent: INTENT_RULES.find(([, rule]) => rule.test(text))?.[0] ?? 'story',
  };
}
