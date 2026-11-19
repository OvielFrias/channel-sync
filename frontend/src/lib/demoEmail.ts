// Presentation-mode email accounts: one Klaviyo or Omnisend account per demo brand, with a year of campaigns,
// always-on flows, daily email revenue and the stored HTML of each email. Every number is seeded by brand and
// calendar day, so the Email tab, its Insights and the Overview's email fields all read the same rows.

import type {
  EmailActivityStats, EmailInsightGrouping, EmailInsightMetric, EmailInsightRow, EmailInsights, EmailPerformance, ShopifyProduct,
} from '@/types';
import {
  BRANDS, CURRENCY, DAY_MS, addDays, blackFriday, brandFor, dayMs, demoDay, emailId, isoDay, productGid, seasonFactor,
  seededRandom, shopDomain, type Brand,
} from './demoBrands';

type Intent = 'offer' | 'launch' | 'educational' | 'story' | 'social-proof';
/** name, share of flow revenue, revenue per recipient, intent[/plain], product indexes, open rate, click rate */
type FlowPlan = [string, number, number, string, number[], number, number];

interface EmailPlan {
  platform: 'klaviyo' | 'omnisend';
  accountId: string;
  /** Subscribers on 2026-01-01 and the yearly growth factor. */
  list: number;
  growth: number;
  /** Flow revenue as a share of Shopify sales on 2026-01-01, and the change per year. */
  flowShare: [number, number];
  /** Campaign revenue-per-recipient multiplier for the brand. */
  rpr: number;
  /** Campaign response follows the store's season (swimwear). */
  seasonal: boolean;
  taggers: string[];
  flows: FlowPlan[];
  /** when|intent[/plain]|product indexes|audiences|name. when is MM-DD, or BF/MD/FD/MEM/LAB plus or minus days. */
  campaigns: string[];
}

const PLANS: Record<string, EmailPlan> = {
  'northwind-botanicals': {
    platform: 'klaviyo', accountId: 'NwB7kQ', list: 84_000, growth: 1.15, flowShare: [0.135, 0.01], rpr: 1, seasonal: false,
    taggers: ['analyst.one@example.com', 'presenter@example.com'],
    flows: [
      ['Welcome Series', 0.26, 1.7, 'offer', [9, 0], 0.55, 0.06],
      ['Abandoned Checkout', 0.3, 3.6, 'social-proof', [], 0.5, 0.075],
      ['Browse Abandonment', 0.12, 1.0, 'educational', [], 0.47, 0.045],
      ['Post-Purchase: How to Use', 0.07, 0.28, 'educational', [0, 1], 0.58, 0.035],
      ['Replenishment Reminder', 0.13, 1.25, 'offer', [0, 2], 0.52, 0.05],
      ['Win-back 120 Days', 0.08, 0.45, 'offer', [3], 0.38, 0.022],
      ['Review Request', 0.04, 0.14, 'social-proof', [], 0.49, 0.03],
    ],
    campaigns: [
      '01-03|offer|3,9|E90|New year reset: 15% off routines', '01-09|educational/plain|0|N|Why your skin feels tight in January',
      '01-16|social-proof|0,2|E180|"My skin finally drinks it in": Rosehip reviews', '01-23|educational|1,4|E90|The double cleanse, explained',
      '01-30|story/plain||N|A note from our founder on slow beauty',
      '02-05|launch|7|V+E30|Meet the Lavender Overnight Mask', '02-08|offer|3,6|E90|Valentine\'s gifts she\'ll actually use',
      '02-12|offer|3|N|Last day for Valentine\'s delivery', '02-20|educational|7,2|E90|Overnight masks vs. night serums',
      '02-26|social-proof|7|E180|The mask everyone is talking about',
      '03-05|launch|5|V+E30|New: Vitamin C Brightening Serum', '03-12|educational|5,8|E90|Vitamin C in the morning, SPF after',
      '03-19|story|4|N|Inside our rose harvest', '03-26|social-proof|5|E180|2,000 five-star reviews for Vitamin C',
      '04-02|offer|9|NP|Try the minis: free shipping this week', '04-09|educational|8|E90|Your spring SPF guide',
      '04-16|story/plain|0|N|Where our rosehip comes from', '04-23|launch|8|E90|Daily Mineral SPF 30 is back in stock',
      '04-29|social-proof|1|E180|The balm that converted our skeptics',
      'MD-6|offer|3,0|E90+V|Mother\'s Day gift sets are here', 'MD-3|offer|3|N|Mother\'s Day: order by Wednesday',
      '05-15|educational|4,8|E90|Your warm-weather routine', '05-22|social-proof|6|E180|Sea Buckthorn Eye Cream, reviewed',
      '05-29|offer|9,8|E90|Travel season: minis + SPF bundle',
      '06-05|educational|8|N|How much SPF is enough?', '06-12|story|1|N|Behind the balm: small batches, slow process',
      '06-19|offer|0,5|E90|Summer glow: 20% off oils and serums', '06-26|launch|4|V+E30|Rose Toner, now in a large size',
      '07-03|offer|8,9|N|4th of July: free gift over $60', '07-10|educational|7|E90|Sleep, skin and summer heat',
      '07-17|social-proof|4|E180|What customers say about our toner', '07-24|educational/plain|5|N|Can you use Vitamin C in summer?',
      '08-06|launch|2|V+E30|Night Repair Serum, new formula', '08-13|educational|2,0|E90|Layering serums and oils',
      '08-20|story/plain||N|We\'re moving to refillable glass', '08-27|offer|9|NP|Back to routine: $5 off the minis kit',
      'LAB-3|offer|0,1|N|Labor Day: 20% off sitewide', '09-10|educational|0,6|E90|Fall skin: what to swap and why',
      '09-17|social-proof|2|E180|Night Repair Serum, six weeks in', '09-24|story|0|N|Rosehip season: from field to bottle',
      '10-01|launch|3|V+E30|Holiday gift sets: first look', '10-08|educational|1,7|E90|A barrier-repair routine for colder months',
      '10-15|social-proof|0|E180|Why 40,000 customers reorder Rosehip', '10-22|offer|6|E90|Eye cream week: free mini with every order',
      '10-29|story/plain||N|What "clean" means to us',
      '11-05|launch|3,9|N|The holiday gift guide', '11-12|social-proof|3|E180|Best-selling gifts, ranked by reviews',
      'BF-4|offer|3,0,5|V|VIP early access: 25% off everything', 'BF+0|offer|3,0,2|N|Black Friday: 25% off sitewide',
      'BF+2|offer|3,9|E90|Black Friday weekend: last chance for gift sets', 'BF+3|offer|0,5,2|N|Cyber Monday: 25% off ends tonight',
      '12-04|offer|3,9|E90|Gifts under $50', '12-10|social-proof|3|E180|The gift set reviewers love',
      '12-15|offer|3|N|Last day for holiday shipping', '12-19|offer|9|NP|Still shopping? Minis ship in one day',
      '12-28|story/plain||N|Thank you for this year',
    ],
  },
  'copperleaf-coffee': {
    platform: 'klaviyo', accountId: 'CpL4rT', list: 30_000, growth: 1.7, flowShare: [0.13, 0.04], rpr: 0.85, seasonal: false,
    taggers: ['analyst.one@example.com'],
    flows: [
      ['Welcome Series', 0.22, 1.4, 'offer', [0, 9], 0.54, 0.055],
      ['Abandoned Checkout', 0.24, 3.0, 'social-proof', [], 0.49, 0.07],
      ['Added to Cart', 0.09, 1.5, 'offer', [], 0.46, 0.05],
      ['Browse Abandonment', 0.08, 0.8, 'educational', [], 0.45, 0.04],
      ['Post-Purchase Brew Guide', 0.06, 0.22, 'educational/plain', [3, 8], 0.6, 0.04],
      ['Coffee Replenishment', 0.19, 1.45, 'offer', [0, 1], 0.53, 0.055],
      ['Subscription Upsell', 0.07, 0.6, 'launch', [9], 0.48, 0.03],
      ['Win-back 90 Days', 0.05, 0.4, 'offer', [0], 0.36, 0.02],
    ],
    campaigns: [
      '01-06|offer|9|NP|Start the year with a subscription: first box 30% off', '01-13|educational|3,8|E90|Brew better at home: pour-over basics',
      '01-21|launch|6|V+E30|New single origin: Colombia Huila', '01-28|story/plain|6|N|Meet the growers behind Huila',
      '02-04|offer|10,0|E90|Coffee date gifts for Valentine\'s', '02-11|educational|5|E90|Dialing in espresso at home',
      '02-18|social-proof|0|E180|Why House Blend is our best seller', '02-25|educational/plain|4|N|How Swiss Water decaf works',
      '03-04|launch|1|V+S|Ethiopia is back: new harvest lots', '03-11|educational|1|E90|Tasting notes, explained',
      '03-18|offer|9|NP|Never run out: subscribe and save 15%', '03-25|story|1|N|Our roasting philosophy',
      '04-01|launch|2|V+E30|Cold brew season starts now', '04-08|educational|2|E90|Cold brew vs. iced coffee',
      '04-15|social-proof|3|E180|The kit that turned customers into home baristas', '04-22|story/plain||N|Earth Day: our compostable bags',
      '04-29|offer|2|E90|Cold Brew Pack: buy two, save 20%',
      'MD-5|offer|3,10|E90|Mother\'s Day: gifts for the coffee lover', '05-14|educational|5,8|E90|Five ways to use espresso this summer',
      '05-21|social-proof|2|E180|1,200 reviews for our cold brew', 'MEM-3|offer|2,0|N|Memorial Day: 20% off cold brew',
      'FD-7|offer|3,8,10|E90+V|Father\'s Day gift guide', 'FD-3|offer|3|N|Father\'s Day: order by Wednesday',
      '06-10|educational|2|E90|Cold brew concentrate ratios', '06-24|launch|9|S|Subscriber exclusive: summer reserve',
      '07-02|offer|2|N|4th of July: free shipping on cold brew', '07-15|educational|1,6|E90|Light roast, dark roast: what changes',
      '07-22|social-proof|9|E180|Why 3,000 people subscribe', '07-29|story/plain|6|N|A week at origin in Colombia',
      '08-05|launch|5|V+E30|Espresso Forte, now in a 2 lb bag', '08-12|educational|5|E90|Milk drinks at home without a machine',
      '08-19|offer|9|NP|Back to school: first subscription box 30% off', '08-26|social-proof|0|E180|House Blend, by the numbers',
      '09-09|launch|1|V+S|Fall lots from Ethiopia', '09-16|educational|4|E90|Late-afternoon coffee without the jitters',
      '09-23|story|0|N|Ten years of House Blend', '09-29|offer|10|E90|International Coffee Day: free mug over $50',
      '10-07|launch|7|V+E30|Holiday Spice Blend returns', '10-14|educational|7,3|E90|Brewing Holiday Spice four ways',
      '10-21|social-proof|7|E180|Holiday Spice is selling fast', '10-28|offer|9|NP|Gift a subscription this year',
      '11-04|launch|3,8,10|N|The coffee lover\'s gift guide', '11-11|social-proof|3|E180|Gifts reviewers recommend',
      'BF-4|offer|7,3|V+S|Subscriber early access: 25% off', 'BF+0|offer|3,7,0|N|Black Friday: 25% off sitewide',
      'BF+3|offer|9,3|N|Cyber Monday: subscriptions 30% off',
      '12-03|offer|7,10|E90|Stocking stuffers under $30', '12-09|educational|7|E90|Hosting? A holiday brewing guide',
      '12-14|offer|9,3|N|Last day for holiday shipping', '12-20|offer|9|NP|Last-minute gift: a digital subscription',
    ],
  },
  'tidewater-swim': {
    platform: 'omnisend', accountId: '64f1c2a9e83b7d0012a4c5e1', list: 40_000, growth: 1.06, flowShare: [0.14, 0], rpr: 1.1, seasonal: true,
    taggers: ['analyst.two@example.com', 'presenter@example.com'],
    flows: [
      ['Welcome Series', 0.27, 1.9, 'offer', [0, 1], 0.52, 0.06],
      ['Cart Abandonment', 0.33, 4.2, 'social-proof', [], 0.48, 0.08],
      ['Browse Abandonment', 0.13, 1.1, 'educational', [], 0.44, 0.045],
      ['Order Follow-up', 0.07, 0.3, 'educational', [3, 9], 0.57, 0.035],
      ['Customer Reactivation', 0.12, 0.6, 'offer', [0, 4], 0.35, 0.02],
      ['Product Review Request', 0.08, 0.16, 'social-proof', [], 0.47, 0.028],
    ],
    campaigns: [
      '01-08|offer|3,8|E90|Winter escape: 20% off resort wear', '01-22|educational|0,4|E90|Find your fit: a one-piece guide',
      '01-29|social-proof|3|E180|Cover-ups for every trip',
      '02-05|story/plain||N|A note from our studio in Santa Cruz', '02-19|offer|0,3|E90|Planning a getaway? Swim for warm-weather trips',
      '03-05|launch|4,5,6|V+E30|First look: the new collection', '03-12|launch|4,5,6|N|The new collection is here',
      '03-19|educational|1,2|E90|Mix and match: build your bikini', '03-26|social-proof|0|E180|Classic One-Piece: 3,000 five-star reviews',
      '04-02|educational|7|E90|Sun protection you can swim in', '04-09|launch|8,9|E30|Beach accessories just landed',
      '04-16|social-proof|4|E180|"The most flattering suit I own"', '04-23|story|3|N|Linen, sourced responsibly',
      '04-30|offer|0,1,2|NP|Your first suit: 15% off',
      '05-07|launch|5,6|V+E30|New colors: Triangle Top and Tie-Side', 'MD-6|offer|3,8|E90|Mother\'s Day: cover-ups and totes',
      '05-14|educational|0,4|E90|Swimwear for every body: a fit guide', 'MEM-4|offer|0,4,1|V|VIP early access: Memorial Day sale',
      'MEM-3|offer|0,4,1,2|N|Memorial Day sale: 25% off', '05-28|social-proof|1,2|E180|Bestsellers going fast',
      '06-04|launch|7|E30|Rash guards for the whole summer', '06-11|educational|1,2|E90|How to care for your swimwear',
      '06-18|social-proof|4|E180|Scoop-Back One-Piece, reviewed', '06-25|offer|3,9|E90|Summer weekend: free hat over $100',
      '07-01|offer|0,1,2|N|4th of July sale: 20% off swim', '07-09|educational|7,9|E90|Your beach day checklist',
      '07-16|launch|5|V+E30|Restocked: Triangle Top in every size', '07-23|story/plain||N|Why we make swim in small runs',
      '07-30|social-proof|0|E180|Customer photos: Classic One-Piece',
      '08-06|offer|1,2,5,6|N|Summer sale: up to 30% off', '08-13|educational|0|E90|One suitcase, four looks',
      '08-20|offer|1,2,5,6|E90|Summer sale: final markdowns', 'LAB-3|offer|0,3,8|N|Labor Day: last call for summer',
      '09-03|educational|1,2|E90|How to store your swimwear for winter', '09-17|story|3|N|End of summer, from our team',
      '09-24|offer|7|E90|Fall swim: rash guards 20% off',
      '10-08|educational|0|E90|Swimwear for winter travel', '10-22|social-proof|0,4|E180|Our most reviewed suits',
      '10-29|launch|8|E30|Woven Beach Tote, restocked',
      '11-05|launch|3,8,9|N|Gift guide for the beach lover', 'BF-4|offer|0,4,3|V|VIP early access: 30% off',
      'BF+0|offer|0,4,1,2|N|Black Friday: 30% off sitewide', 'BF+3|offer|3,8,9|N|Cyber Monday: final hours',
      '12-04|offer|8,9|E90|Gifts under $75', '12-12|offer|3,8|N|Last day for holiday shipping',
      '12-27|educational|0,4|E90|Winter trip? Pack your swim',
    ],
  },
};

/** Segment name, share of the list, typical unique open rate, revenue per recipient relative to the whole list. */
const AUDIENCES: Record<string, [string, number, number, number]> = {
  N: ['Newsletter', 1, 0.37, 0.85], E180: ['Engaged 180 days', 0.62, 0.42, 1], E90: ['Engaged 90 days', 0.45, 0.46, 1.15],
  E30: ['Engaged 30 days', 0.22, 0.51, 1.4], V: ['VIP customers', 0.06, 0.55, 2], S: ['Subscribers', 0.08, 0.53, 2],
  NP: ['Never purchased', 0.34, 0.35, 0.6],
};
/** Revenue per recipient and click rate by intent, before the audience and brand multipliers. */
const INTENT_RESPONSE: Record<Intent, [number, number]> = {
  offer: [0.24, 0.024], launch: [0.17, 0.021], educational: [0.065, 0.014], story: [0.055, 0.011], 'social-proof': [0.11, 0.017],
};
// Local send times by brand timezone, written in UTC (standard time).
const UTC_OFFSET: Record<string, number> = { 'America/Denver': 7, 'America/New_York': 5, 'America/Los_Angeles': 8 };

interface EmailRecord {
  kind: 'campaign' | 'automation';
  id: string;
  activityId: string;
  name: string;
  day: string | null;
  sentAt: string | null;
  audiences: string[];
  intent: Intent;
  format: 'designed' | 'plain-text';
  products: number[];
  revenueCents: number;
  orders: number;
  recipients: number;
  opens: number;
  clicks: number;
  /** Tag state: approved by a person, suggested by Claude, or the rule guess from the content. */
  tags: 'approved' | 'claude' | 'rules';
  taggedVia: 'app' | 'claude' | null;
  taggedBy: string | null;
}

export interface DemoEmailAccount {
  brand: Brand;
  plan: EmailPlan;
  windowFrom: string;
  windowTo: string;
  /** Email revenue (cents) and orders per day of the synced window, as the vendor's daily report stores them. */
  days: Map<string, { cents: number; orders: number }>;
  campaigns: EmailRecord[];
  automations: EmailRecord[];
}

const yearsSince2026 = (day: string) => (dayMs(day) - Date.UTC(2026, 0, 1)) / (365 * DAY_MS);

function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return isoDay(Date.UTC(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7));
}

/** The calendar day a campaign line falls on in a year. */
function campaignDay(year: number, when: string): string {
  const relative = /^(BF|MD|FD|MEM|LAB)([+-]\d+)$/.exec(when);
  if (!relative) return `${year}-${when}`;
  const lastMonday = isoDay(dayMs(nthWeekday(year, 5, 1, 1)) - 7 * DAY_MS);
  const anchor = { BF: blackFriday(year), MD: nthWeekday(year, 4, 0, 2), FD: nthWeekday(year, 5, 0, 3), MEM: lastMonday, LAB: nthWeekday(year, 8, 1, 1) }[relative[1]]!;
  return addDays(anchor, Number(relative[2]));
}

/** The latest day on or before today that a calendar line falls on, so notes can match the promotions. */
export function lastCalendarDay(when: string, now = Date.now()): string {
  const today = isoDay(now);
  const day = campaignDay(Number(today.slice(0, 4)), when);
  return day <= today ? day : campaignDay(Number(today.slice(0, 4)) - 1, when);
}

/** A provider-style id: a Klaviyo ULID or flow id, or an Omnisend hex id. */
function providerId(seed: string, platform: string, kind: string): string {
  const random = seededRandom(seed);
  const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[Math.floor(random() * chars.length)]).join('');
  if (platform === 'omnisend') return pick('0123456789abcdef', 24);
  return kind === 'campaign' ? '01J' + pick('0123456789ABCDEFGHJKMNPQRSTVWXYZ', 23) : pick('ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789', 6);
}

function tagState(random: () => number, plan: EmailPlan, state: EmailRecord['tags']) {
  if (state !== 'approved') return { tags: state, taggedVia: null, taggedBy: null };
  return {
    tags: state, taggedVia: random() < 0.3 ? 'claude' as const : 'app' as const,
    taggedBy: plan.taggers[Math.floor(random() * plan.taggers.length)],
  };
}

/** Splits a campaign's revenue and orders over its send day and the two days after, as attributed revenue trails off. */
const TRAIL = [0.6, 0.25, 0.15];
function split(total: number): number[] {
  const later = TRAIL.slice(1).map(share => Math.floor(total * share));
  return [total - later[0] - later[1], ...later];
}

function buildAccount(brand: Brand, now: number): DemoEmailAccount {
  const plan = PLANS[brand.slug];
  const windowTo = addDays(isoDay(now), -1);
  const windowFrom = addDays(windowTo, -364);
  const days = new Map<string, { cents: number; orders: number }>();
  const add = (day: string, cents: number, orders: number) => {
    const entry = days.get(day);
    if (entry) { entry.cents += cents; entry.orders += orders; }
  };
  let day = windowFrom;
  while (day <= windowTo) { days.set(day, { cents: 0, orders: 0 }); day = addDays(day, 1); }

  const listSize = (on: string) => plan.list * plan.growth ** yearsSince2026(on);
  const style = (tag: string) => ({ intent: tag.split('/')[0] as Intent, format: tag.endsWith('/plain') ? 'plain-text' as const : 'designed' as const });

  // Flows run every day: revenue tracks the store's sales, recipients follow from the flow's revenue per recipient.
  const automations = plan.flows.map(([name, weight, rpr, tag, products, openRate, clickRate], index): EmailRecord => {
    let revenueCents = 0, orders = 0, recipients = 0, opens = 0, clicks = 0, carried = 0;
    for (const [date] of days) {
      const random = seededRandom(`${brand.slug}:flow:${index}:${date}`);
      const noise = (spread: number) => 1 + (random() * 2 - 1) * spread;
      const share = plan.flowShare[0] + plan.flowShare[1] * yearsSince2026(date);
      const cents = Math.round(demoDay(brand, date, now).revenue * share * weight * noise(0.3) * 100);
      // Whole orders per day, carrying the remainder so the window total matches revenue over AOV.
      const dayOrders = Math.round((carried + cents) / 100 / brand.aov) - Math.round(carried / 100 / brand.aov);
      carried += cents;
      const sent = Math.round(cents / 100 / (rpr * noise(0.2)));
      revenueCents += cents; orders += dayOrders; recipients += sent;
      opens += Math.round(sent * openRate * noise(0.08)); clicks += Math.round(sent * clickRate * noise(0.2));
      add(date, cents, dayOrders);
    }
    const random = seededRandom(`${brand.slug}:flow-tags:${index}`);
    const state = index === plan.flows.length - 2 ? 'claude' : index === plan.flows.length - 1 ? 'rules' : 'approved';
    return {
      kind: 'automation', id: providerId(`${brand.slug}:flow-id:${index}`, plan.platform, 'automation'),
      activityId: `demo-activity-${brand.slug}-flow-${index}`, name, day: null, sentAt: null, audiences: [],
      ...style(tag), products, revenueCents, orders, recipients, opens, clicks, ...tagState(random, plan, state),
    };
  });

  // Campaigns from the brand's calendar that fall inside the window, oldest first.
  const lines = [Number(windowFrom.slice(0, 4)), Number(windowTo.slice(0, 4))]
    .flatMap((year, i, years) => (i && year === years[0] ? [] : plan.campaigns.map(line => ({ year, line }))))
    .map(({ year, line }) => ({ line, day: campaignDay(year, line.split('|')[0]) }))
    .filter(({ day: sent }) => sent >= windowFrom && sent <= windowTo)
    .sort((a, b) => a.day.localeCompare(b.day));
  const campaigns = lines.map(({ line, day: sent }, index): EmailRecord => {
    const [when, tag, productList, audienceList, name] = line.split('|');
    const { intent, format } = style(tag);
    const random = seededRandom(`${brand.slug}:campaign:${sent}:${name}`);
    const noise = (spread: number) => 1 + (random() * 2 - 1) * spread;
    const segments = audienceList.split('+').map(code => AUDIENCES[code]);
    const reach = Math.max(...segments.map(s => s[1]));
    const fraction = reach + 0.35 * (segments.reduce((sum, s) => sum + s[1], 0) - reach);
    const weighted = (pick: (s: typeof segments[number]) => number) => segments.reduce((sum, s) => sum + s[1] * pick(s), 0) / segments.reduce((sum, s) => sum + s[1], 0);
    const recipients = Math.round(listSize(sent) * fraction * noise(0.05));
    const lift = when.startsWith('BF') ? 1.8 : /^[A-Z]/.test(when) ? 1.3 : 1;
    const season = plan.seasonal ? Math.sqrt(seasonFactor(brand, sent)) : 1;
    const [baseRpr, baseClick] = INTENT_RESPONSE[intent];
    const value = weighted(s => s[3]);
    const revenue = recipients * baseRpr * value * plan.rpr * season * lift * noise(0.25);
    const totalCents = Math.round(revenue * 100);
    const totalOrders = Math.max(1, Math.round(revenue / (brand.aov * (intent === 'offer' ? 0.9 : 1.05))));
    // Revenue keeps arriving for two days after the send; only days inside the window are stored.
    const cents = split(totalCents), orders = split(totalOrders);
    let keptCents = 0, keptOrders = 0;
    TRAIL.forEach((_, offset) => {
      const on = addDays(sent, offset);
      if (on > windowTo) return;
      keptCents += cents[offset]; keptOrders += orders[offset];
      add(on, cents[offset], orders[offset]);
    });
    const age = (dayMs(windowTo) - dayMs(sent)) / DAY_MS;
    const tagRandom = seededRandom(`${brand.slug}:campaign-tags:${sent}:${name}`);
    const state = age <= 12 ? 'rules' : age <= 40 ? 'claude' : tagRandom() < 0.88 ? 'approved' : 'rules';
    const hour = 10 + (index % 3 === 2 ? 1 : 0) + (UTC_OFFSET[brand.timezone] ?? 0);
    return {
      kind: 'campaign', id: providerId(`${brand.slug}:campaign-id:${sent}:${name}`, plan.platform, 'campaign'),
      activityId: `demo-activity-${brand.slug}-${sent}-${index}`, name, day: sent,
      sentAt: `${sent}T${String(hour).padStart(2, '0')}:00:00.000Z`, audiences: segments.map(s => s[0]), intent, format,
      products: productList ? productList.split(',').map(Number) : [], revenueCents: keptCents, orders: keptOrders, recipients,
      opens: Math.round(recipients * Math.min(0.56, weighted(s => s[2]) * noise(0.06))),
      clicks: Math.round(recipients * Math.min(0.034, baseClick * value ** 0.3 * noise(0.25))),
      ...tagState(tagRandom, plan, state),
    };
  });
  return { brand, plan, windowFrom, windowTo, days, campaigns, automations };
}

const accounts = new Map<string, DemoEmailAccount>();

/** One brand's email account as of `now`, built once per brand and day. */
export function demoEmailAccount(brand: Brand, now = Date.now()): DemoEmailAccount {
  const key = `${brand.slug}:${isoDay(now)}`;
  let account = accounts.get(key);
  if (!account) {
    if (accounts.size >= 12) accounts.clear();
    account = buildAccount(brand, now);
    accounts.set(key, account);
  }
  return account;
}

/** The email integration each demo brand has, in the shape of an Integration. */
export const demoEmailIntegration = (brand: Brand) => {
  const plan = PLANS[brand.slug];
  return { id: emailId(brand), platform: plan.platform, sourceAccountId: plan.accountId, accountName: brand.name };
};

/** The brand's catalog as clientShopifyProducts returns it. */
export const demoShopifyProducts = (clientId: unknown): ShopifyProduct[] => {
  const brand = brandFor(clientId);
  return brand ? brand.products.map((product, p) => ({ id: productGid(brand, p), title: product.title, handle: product.handle })) : [];
};

// Amounts are decimal text without trailing zeros, like the server's decimalText.
const decimal = (cents: number) => (cents / 100).toFixed(2).replace(/\.?0+$/, '');

function guessIntent(name: string): Intent | null {
  if (/%|off|sale|deal|black friday|cyber|free|save|last day|order by/i.test(name)) return 'offer';
  if (/new|launch|meet|back|restock|first look|returns|is here|now in/i.test(name)) return 'launch';
  return null;
}

function activityStats(account: DemoEmailAccount, record: EmailRecord): EmailActivityStats {
  const ids = record.products.map(p => productGid(account.brand, p));
  const claude = record.tags === 'claude';
  return {
    id: record.id, name: record.name, revenue: decimal(record.revenueCents), orders: String(record.orders),
    recipients: String(record.recipients), opens: String(record.opens), clicks: String(record.clicks),
    activityId: record.activityId, sentAt: record.sentAt, audiences: record.audiences,
    linkHandles: record.products.map(p => account.brand.products[p].handle),
    suggestedFormat: record.format, suggestedIntent: claude ? record.intent : guessIntent(record.name),
    suggestedBy: claude ? 'claude' : 'rules', suggestedProductIds: claude ? ids : [],
    format: record.tags === 'approved' ? record.format : null, intent: record.tags === 'approved' ? record.intent : null,
    productIds: record.tags === 'approved' ? ids : [], reviewed: record.tags === 'approved',
    taggedVia: record.taggedVia, taggedBy: record.taggedBy,
  };
}

// Highest revenue first, then most orders, as the server lists them.
const byRevenue = (a: EmailRecord, b: EmailRecord) => b.revenueCents - a.revenueCents || b.orders - a.orders;

/**
 * clientEmailPerformance: totals over the synced window, or the sum of the stored days in from..to.
 * With a range only campaigns sent in it are listed; automations have no send day, so they always are.
 */
export function demoEmailPerformance(clientId: unknown, from?: string | null, to?: string | null, now = Date.now()): EmailPerformance[] {
  const brand = brandFor(clientId);
  if (!brand) return [];
  const account = demoEmailAccount(brand, now);
  const ranged = from != null && to != null;
  const totalsFrom = ranged ? from : account.windowFrom, totalsTo = ranged ? to : account.windowTo;
  const stored = [...account.days].filter(([day]) => day >= totalsFrom && day <= totalsTo).map(([, value]) => value);
  const integration = demoEmailIntegration(brand);
  return [{
    integrationId: integration.id, platform: integration.platform, accountName: integration.accountName, currency: CURRENCY,
    from: totalsFrom, to: totalsTo, windowFrom: account.windowFrom, windowTo: account.windowTo,
    revenue: stored.length ? decimal(stored.reduce((sum, day) => sum + day.cents, 0)) : null,
    orders: stored.length ? String(stored.reduce((sum, day) => sum + day.orders, 0)) : null,
    lastSyncedAt: new Date(now - 4 * 3_600_000).toISOString(),
    campaigns: account.campaigns.filter(c => !ranged || (c.day! >= from && c.day! <= to)).sort(byRevenue).map(c => activityStats(account, c)),
    automations: [...account.automations].sort(byRevenue).map(a => activityStats(account, a)),
  }];
}

// Insights: the same grouping and ranking as backend/src/services/email-insights.ts, over the same rows.
const FORMAT_LABELS: Record<string, string> = { 'plain-text': 'Plain text', designed: 'Designed' };
const INTENT_LABELS: Record<string, string> = {
  offer: 'Offer', launch: 'Launch', educational: 'Educational', story: 'Story', 'social-proof': 'Social proof',
};
const GROUPINGS: EmailInsightGrouping[] = ['MONTH', 'TYPE', 'FORMAT', 'INTENT', 'PRODUCT', 'SEGMENT'];
const UNTAGGED = 'Untagged';

interface InsightEmail {
  type: 'Campaign' | 'Flow'; sentAt: string | null; format: string | null; intent: string | null; products: string[]; segments: string[];
  revenue: number; orders: number; recipients: number | null; clicks: number | null;
}

const sumOf = (emails: InsightEmail[], pick: (email: InsightEmail) => number) => emails.reduce((total, email) => total + pick(email), 0);

function metricValue(emails: InsightEmail[], metric: EmailInsightMetric): number | null {
  if (metric === 'REVENUE') return emails.length ? sumOf(emails, e => e.revenue) : null;
  const counted = emails.filter(e => e.recipients != null && e.recipients > 0 && (metric !== 'CLICK_RATE' || e.clicks != null));
  const recipients = sumOf(counted, e => e.recipients!);
  if (!recipients) return null;
  if (metric === 'REVENUE_PER_RECIPIENT') return sumOf(counted, e => e.revenue) / recipients;
  if (metric === 'CONVERSION_RATE') return sumOf(counted, e => e.orders) / recipients;
  return sumOf(counted, e => e.clicks!) / recipients;
}

function keysFor(email: InsightEmail, by: EmailInsightGrouping): string[] {
  switch (by) {
    case 'MONTH': return [email.sentAt?.slice(0, 7) ?? 'No send date'];
    case 'TYPE': return [email.type];
    case 'FORMAT': return [email.format ? FORMAT_LABELS[email.format] ?? email.format : UNTAGGED];
    case 'INTENT': return [email.intent ? INTENT_LABELS[email.intent] ?? email.intent : UNTAGGED];
    case 'PRODUCT': return email.products.length ? email.products : [UNTAGGED];
    case 'SEGMENT': return email.segments.length ? email.segments : ['No segment'];
  }
}

const insightRows = (groups: Map<string, InsightEmail[]>, metric: EmailInsightMetric): EmailInsightRow[] =>
  [...groups].map(([key, emails]) => ({ key, sends: emails.length, value: metricValue(emails, metric) }));
const byValue = (a: EmailInsightRow, b: EmailInsightRow) => (b.value ?? -Infinity) - (a.value ?? -Infinity);

function groupEmails(emails: InsightEmail[], by: EmailInsightGrouping, metric: EmailInsightMetric): EmailInsightRow[] {
  const groups = new Map<string, InsightEmail[]>();
  for (const email of emails) for (const key of keysFor(email, by)) groups.set(key, [...(groups.get(key) ?? []), email]);
  const rows = insightRows(groups, metric);
  return by === 'MONTH' ? rows.sort((a, b) => a.key.localeCompare(b.key)) : rows.sort(byValue);
}

const tagged = (emails: InsightEmail[]) => emails.filter(e => e.format && e.intent);

function winningCombinations(emails: InsightEmail[], metric: EmailInsightMetric, limit = 5): EmailInsightRow[] {
  const groups = new Map<string, InsightEmail[]>();
  for (const email of tagged(emails)) {
    for (const product of email.products.length ? email.products : ['No product']) {
      const key = [FORMAT_LABELS[email.format!] ?? email.format, INTENT_LABELS[email.intent!] ?? email.intent, product].join(' · ');
      groups.set(key, [...(groups.get(key) ?? []), email]);
    }
  }
  return insightRows(groups, metric).filter(row => row.sends >= 2 && row.value != null).sort(byValue).slice(0, limit);
}

function untriedCombinations(emails: InsightEmail[], metric: EmailInsightMetric, limit = 5) {
  const done = tagged(emails);
  const top = (by: EmailInsightGrouping) => groupEmails(done, by, metric).filter(row => row.value != null && row.key !== UNTAGGED).slice(0, 3);
  const sentTogether = (a: EmailInsightGrouping, aKey: string, b: EmailInsightGrouping, bKey: string) =>
    done.some(email => keysFor(email, a).includes(aKey) && keysFor(email, b).includes(bKey));
  const ideas: { key: string; firstSends: number; secondSends: number }[] = [];
  for (const [a, b] of [['INTENT', 'PRODUCT'], ['FORMAT', 'INTENT']] as [EmailInsightGrouping, EmailInsightGrouping][]) {
    for (const first of top(a)) {
      for (const second of top(b)) {
        if (!sentTogether(a, first.key, b, second.key)) ideas.push({ key: `${first.key} · ${second.key}`, firstSends: first.sends, secondSends: second.sends });
      }
    }
  }
  return ideas.slice(0, limit);
}

/** clientEmailInsights: computed from the unranged clientEmailPerformance rows, so it always covers the synced window. */
export function demoEmailInsights(clientId: unknown, metric: EmailInsightMetric = 'REVENUE_PER_RECIPIENT', now = Date.now()): EmailInsights[] {
  const titles = new Map(demoShopifyProducts(clientId).map(product => [product.id, product.title]));
  return demoEmailPerformance(clientId, null, null, now).map(account => {
    const toEmail = (type: InsightEmail['type']) => (row: EmailActivityStats): InsightEmail => ({
      type, sentAt: row.sentAt, format: row.format, intent: row.intent, products: row.productIds.map(id => titles.get(id) ?? id),
      segments: row.audiences, revenue: Number(row.revenue), orders: Number(row.orders),
      recipients: row.recipients == null ? null : Number(row.recipients), clicks: row.clicks == null ? null : Number(row.clicks),
    });
    const emails = [...account.campaigns.map(toEmail('Campaign')), ...account.automations.map(toEmail('Flow'))];
    return {
      integrationId: account.integrationId, from: account.from, to: account.to,
      groups: GROUPINGS.map(by => ({ by, rows: groupEmails(emails, by, metric) })),
      winningCombinations: winningCombinations(emails, metric), untriedCombinations: untriedCombinations(emails, metric),
    };
  });
}

// Email HTML: a simple branded layout built from the email's own data. Static markup only, no scripts or remote assets.
const PALETTE: Record<string, { bg: string; accent: string; tint: string }> = {
  'northwind-botanicals': { bg: '#f6f3ee', accent: '#3f5a3c', tint: '#dfe6d6' },
  'copperleaf-coffee': { bg: '#faf5ef', accent: '#8a4b2a', tint: '#ecd9c6' },
  'tidewater-swim': { bg: '#eef6f8', accent: '#1f5f7a', tint: '#cfe5ec' },
};
const COPY: Record<Intent, [string, string]> = {
  offer: ['For a few days only, our best prices of the season. Stock up on the favorites you reach for every day, or try something new.', 'Shop the sale'],
  launch: ['We have been working on this one for a while, and it is finally here. Be among the first to try it and tell us what you think.', 'Shop now'],
  educational: ['A few small changes make a real difference. Here is what we recommend, and why it works.', 'Read the guide'],
  story: ['We wanted to share a little more about how we work and the people behind what we make.', 'Read the story'],
  'social-proof': ['Don\'t just take our word for it. Here is what customers keep telling us.', 'See the reviews'],
};
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function emailHtml(account: DemoEmailAccount, record: EmailRecord): string {
  const { brand } = account;
  const color = PALETTE[brand.slug];
  const store = `https://${shopDomain(brand)}`;
  const products = record.products.slice(0, 3).map(p => brand.products[p]);
  const [body, cta] = COPY[record.intent];
  const ctaHref = products[0] ? `${store}/products/${products[0].handle}` : record.kind === 'automation' ? `${store}/cart` : `${store}/collections/all`;
  const blocks = products.map(product => `
        <td style="padding:8px;width:${Math.floor(100 / products.length)}%;vertical-align:top;text-align:center">
          <div style="background:${color.tint};height:120px;border-radius:6px"></div>
          <p style="margin:10px 0 4px;font-weight:600">${escape(product.title)}</p>
          <p style="margin:0 0 8px;color:#555">$${product.price.toFixed(2)}</p>
          <a href="${store}/products/${product.handle}" style="color:${color.accent}">Shop ${escape(product.title)}</a>
        </td>`).join('');
  const plain = record.format === 'plain-text';
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escape(record.name)}</title></head>
<body style="margin:0;background:${plain ? '#ffffff' : color.bg};font-family:Helvetica,Arial,sans-serif;color:#222">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto">
    <tr><td style="padding:24px;text-align:center;font-size:20px;letter-spacing:2px;color:${color.accent}">${escape(brand.name.toUpperCase())}</td></tr>
    ${plain ? '' : `<tr><td style="padding:40px 24px;background:${color.accent};color:#fff;text-align:center">
      <h1 style="margin:0;font-size:28px">${escape(record.name)}</h1></td></tr>`}
    <tr><td style="padding:24px;font-size:16px;line-height:1.5">
      ${plain ? `<p>Hi there,</p><p><strong>${escape(record.name)}</strong></p>` : ''}
      <p>${escape(body)}</p>
      ${plain ? `<p>Thank you for being here,<br>The ${escape(brand.name)} team</p>` : ''}
    </td></tr>
    ${blocks ? `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${blocks}</tr></table></td></tr>` : ''}
    <tr><td style="padding:24px;text-align:center">
      <a href="${ctaHref}" style="display:inline-block;padding:12px 28px;background:${color.accent};color:#fff;text-decoration:none;border-radius:4px">${cta}</a>
    </td></tr>
    <tr><td style="padding:24px;font-size:12px;color:#777;text-align:center">
      You are receiving this email because you signed up at ${escape(brand.name)}.<br>
      <a href="${store}/pages/email-preferences" style="color:#777">Update preferences</a> · <a href="${store}/pages/unsubscribe" style="color:#777">Unsubscribe</a>
    </td></tr>
  </table>
</body></html>`;
}

/** emailActivityContent: the stored HTML for one campaign or flow, or null when no demo email has that id. */
export function demoEmailContent(activityId: unknown, now = Date.now()): string | null {
  const brand = BRANDS.find(item => String(activityId).startsWith(`demo-activity-${item.slug}-`));
  if (!brand) return null;
  const account = demoEmailAccount(brand, now);
  const record = [...account.campaigns, ...account.automations].find(item => item.activityId === activityId);
  return record ? emailHtml(account, record) : null;
}
