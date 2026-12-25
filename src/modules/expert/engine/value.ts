import { expectedCtr } from '../../search-console/engine/opportunities';
import { groupBy, isBrand, isQuestion, terms, type PageQuery } from './demand';

/**
 * What a search is worth to the business behind the website. Ten thousand people who look up a pin code bring an estate
 * agent nothing; ten who look for a flat do. So the work is ordered by customers, not by views.
 */

/** Someone who wants one fact, a tool, a map or a job: Google shows it on its own page, and nobody becomes a customer. */
const LOOKUP = /\b(pin ?codes?|zip ?codes?|post(al)? ?codes?|post office|full form|meaning|definition|synonyms?|weather|aqi|temperature|sunrise|sunset|latitude|longitude|std code|ifsc|population|distance|how far|km|maps?|phone number|contact number|customer care|helpline|opening hours|timings?|holidays?|convert(er|sion)?|calculat(or|e)|log ?in|wikipedia|pdf|logo|jobs?|careers?|vacanc(y|ies)|salary|news|share price|stock price|ipo|pvt|ltd|head office|ceo)\b|\b(to|in|into) (sq|square|cubic|feet|foot|ft|met(er|re)s?|gaj|yards?|acres?|hectares?|cm|mm|inch(es)?|kg|lbs?|grams?|lit(er|re)s?|usd|inr|eur)\b/i;
/** Someone who is about to pay for something. */
const CUSTOMER = /\b(buy|buying|purchase|sale|resale|rent|rental|lease|hire|book|booking|order|prices?|pricing|costs?|rates?|quote|fees?|charges|deals?|offers?|discount|coupon|cheap|affordable|budget|near me|nearby|shops?|stores?|dealers?|suppliers?|manufacturers?|agents?|agency|brokers?|consultants?|company|companies|services?|contractors?|repair|install(ation)?|delivery|available|availability|floor plan|payment plan|new launch|ready to move)\b/i;
const COMPARE = /\b(best|top|vs|versus|compare|comparison|reviews?|ratings?|alternatives?|worth it|pros and cons|which)\b/i;
/** Words that say what someone wants to know about a thing, not which thing. ("Repair" or "hire" is a thing of its own.) */
export const aspect = (word: string): boolean => /^(buy|buying|purchase|sale|price|pricing|cost|rate|quote|fee|charge|deal|offer|discount|coupon|cheap|affordable|budget|near|nearby|available|availability|best|top|compare|comparison|review|rating|new|list|detail|photo|image|video|latest|update|(19|20)\d\d)$/.test(word);

/** The words of a search and its pairs of neighbours. */
const keysOf = (query: string): Set<string> => {
  const w = terms(query);
  return new Set([...w, ...w.slice(1).map((x, i) => `${w[i]} ${x}`)]);
};
interface Tally {
  impressions: number;
  clicks: number;
  usual: number;
}
function tally(rows: { r: PageQuery; keys: Set<string> }[]): Map<string, Tally> {
  const by = new Map<string, Tally>();
  for (const { r, keys } of rows)
    for (const k of keys) {
      if (/^[\d ]+$/.test(k)) continue;
      const e = by.get(k) ?? { impressions: 0, clicks: 0, usual: 0 };
      e.impressions += r.impressions;
      e.clicks += r.clicks;
      e.usual += r.impressions * expectedCtr(r.position);
      by.set(k, e);
    }
  return by;
}

export interface AnsweredWord {
  word: string;
  impressions: number;
  clicks: number;
}
/**
 * Words whose searches bring this site views and no clicks ("pin code"), so nobody waits for clicks that cannot come. Only
 * views on the first page count: further down, nobody clicks anything. The strongest word is taken first and its searches
 * are set aside: "gurgaon" is not at fault for "gurgaon pin code". Words that name the business, and words of people who
 * want to buy, are never given up: there the page is at fault.
 */
export function answeredWords(rows: PageQuery[], about = ''): AnsweredWord[] {
  const own = new Set(terms(about));
  let left = rows.filter((r) => r.position <= 10.5 && !CUSTOMER.test(r.query) && !COMPARE.test(r.query)).map((r) => ({ r, keys: keysOf(r.query) }));
  const all = left.reduce((t, x) => t + x.r.impressions, 0);
  const out: AnsweredWord[] = [];
  while (out.length < 8) {
    const lost = (e: Tally) => e.usual - e.clicks;
    const hits = [...tally(left)].filter(([k, e]) => e.impressions >= Math.max(1000, all * 0.02) && e.clicks < 0.1 * e.usual && !aspect(k) && !k.split(' ').some((w) => own.has(w))).sort((a, b) => lost(b[1]) - lost(a[1]));
    if (!hits.length) break;
    const top = hits[0]!;
    // "pin code" says more than "pin"
    const [word, e] = hits.find(([k, x]) => k.includes(' ') && k.split(' ').includes(top[0]) && lost(x) >= 0.8 * lost(top[1])) ?? top;
    out.push({ word, impressions: e.impressions, clicks: e.clicks });
    left = left.filter((x) => !x.keys.has(word));
  }
  return out;
}

export interface SearchGroup {
  words: string;
  impressions: number;
  clicks: number;
  examples: string[];
}
/** What the site is found for, in up to 30 groups of searches that share a word or a pair of words, largest first. */
export function searchGroups(rows: PageQuery[], max = 30): SearchGroup[] {
  const all = rows.reduce((t, r) => t + r.impressions, 0);
  const least = Math.max(20, all * 0.002);
  let left = [...groupBy(rows, (r) => r.query)].map(([query, l]) => ({ r: { query, impressions: l.reduce((t, x) => t + x.impressions, 0), clicks: l.reduce((t, x) => t + x.clicks, 0), position: l[0]!.position }, keys: keysOf(query) }));
  const out: SearchGroup[] = [];
  for (const pairs of [true, false]) {
    while (out.length < max) {
      const top = [...tally(left)].filter(([k, e]) => k.includes(' ') === pairs && !/\d/.test(k) && e.impressions >= least).sort((a, b) => b[1].impressions - a[1].impressions)[0];
      if (!top) break;
      const mine = left.filter((x) => x.keys.has(top[0]));
      out.push({ words: top[0], impressions: top[1].impressions, clicks: top[1].clicks, examples: mine.sort((a, b) => b.r.impressions - a.r.impressions).slice(0, 4).map((x) => x.r.query) });
      left = left.filter((x) => !x.keys.has(top[0]));
    }
  }
  return out.sort((a, b) => b.impressions - a.impressions);
}

/** 0 = never becomes a customer, 1 = some day perhaps, 2 = looks into what the business offers, 3 = about to buy */
export type Value = 0 | 1 | 2 | 3;
export interface Business {
  /** what the site says it is: a look-up that is the business itself (a pin code directory) is worth something */
  about: string;
  ratings: { words: string; value: Value }[];
  /** learned from this site's own clicks */
  answered: string[];
}
const WEIGHT = [0, 0.5, 1, 2] as const;
/** How much a click from this search counts: 0 for people who only look something up, 2 for those about to buy. */
export function weigher(b: Business): (query: string) => number {
  const own = new Set(terms(b.about));
  const cache = new Map<string, number>();
  const weigh = (query: string): number => {
    const keys = keysOf(query);
    const rated = b.ratings.filter((r) => keys.has(r.words));
    if (rated.some((r) => r.value === 0) || (b.answered.some((w) => keys.has(w)) && !CUSTOMER.test(query) && !COMPARE.test(query))) return 0;
    const look = LOOKUP.exec(query);
    if (look && !terms(look[0]).some((w) => own.has(w)) && !rated.some((r) => r.value >= 2 && terms(look[0]).includes(r.words))) return 0;
    const words = CUSTOMER.test(query) ? 2 : COMPARE.test(query) ? 1.5 : isQuestion(query) ? 0.5 : 1;
    return rated.length ? Math.max(words === 2 ? 1 : 0, ...rated.map((r) => WEIGHT[r.value])) : words;
  };
  return (query) => {
    let w = cache.get(query);
    if (w === undefined) cache.set(query, (w = weigh(query)));
    return w;
  };
}
/** The same judgement in the words of the analysis, for sites without an AI service. */
export const valueOf = (weight: number): Value => (weight === 0 ? 0 : weight < 1 ? 1 : weight < 2 ? 2 : 3);

/** Where the site stands for the searches that can bring customers, and what that says about the work ahead. */
export interface Standing {
  searches: number;
  /** share of those searches where the site is in the first three, on the rest of the first page, on the second, or further down */
  top: number;
  first: number;
  second: number;
  further: number;
  text: string;
}
export function standing(rows: PageQuery[], weigh: (query: string) => number, host: string): Standing | null {
  const best = [...groupBy(rows.filter((r) => weigh(r.query) >= 1 && !isBrand(r.query, host)), (r) => r.query).values()].map((l) => Math.min(...l.map((r) => r.position)));
  if (best.length < 20) return null;
  const share = (from: number, to: number): number => best.filter((p) => p > from && p <= to).length / best.length;
  const s = { searches: best.length, top: share(0, 3.5), first: share(3.5, 10.5), second: share(10.5, 20.5), further: share(20.5, Infinity) };
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  const text =
    s.further >= 0.5
      ? `For ${pct(s.further)} of the searches that can bring customers, Google shows this site on page 3 or further. New titles do not change that. What does: facts nobody else has on the pages people pay for, fewer pages that say the same, and other websites that link here.`
      : s.top + s.first >= 0.5
        ? `For ${pct(s.top + s.first)} of the searches that can bring customers, this site is on the first page already. The next clicks come from better answers and wording on those pages.`
        : `For ${pct(s.second)} of the searches that can bring customers, this site is on page 2: the closest gains there are. These pages need what the pages above them have.`;
  return { ...s, text };
}
