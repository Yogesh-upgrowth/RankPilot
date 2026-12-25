import { expectedCtr } from '../../search-console/engine/opportunities';

/**
 * What people search for, read from Search Console alone, so it works for any website: how many clicks a position really
 * brings on this site, which searches Google answers by itself, where two pages of the site compete, and what people
 * look for that no page is about.
 */
export interface QueryRow {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  position: number;
}
export type PageQuery = Omit<QueryRow, 'page'>;

const STOP = new Set('a an the in at of for to on and or near with by from is are be your my best top vs what how which where when who why do does can i me'.split(' '));
const stem = (w: string): string => (w.length > 4 ? w.replace(/ies$/, 'y').replace(/([^s])s$/, '$1') : w);
/** The words of a text that carry meaning, in one spelling. */
export const terms = (s: string): string[] => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter((w) => w && !STOP.has(w)).map(stem);
/** Searches that mean the same share a key, whatever the order of their words. */
export const topicKey = (q: string): string => [...new Set(terms(q))].sort().join(' ');
/** The share of a search's words that a text has. */
export function covers(query: string, text: string): number {
  const have = new Set(terms(text));
  const want = [...new Set(terms(query))];
  return want.length ? want.filter((w) => have.has(w)).length / want.length : 1;
}
const total = <T,>(rows: T[], f: (r: T) => number): number => rows.reduce((t, r) => t + f(r), 0);
export const groupBy = <T,>(rows: T[], key: (r: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
};

/** Clicks per view at a position. */
export type Curve = (position: number) => number;
/** How much a click from a search counts for the business; 0 = these people only look something up. */
export type Weigh = (query: string) => number;
const alike: Weigh = () => 1;
/**
 * The usual curve, bent towards what this site really gets once a position has enough views (1,000 count as much as the
 * usual figure). Searches Google answers itself are left out: they would make every other page look good enough.
 */
export function ctrCurve(rows: PageQuery[], weigh: Weigh = alike): Curve {
  const clicks = new Array<number>(51).fill(0);
  const views = new Array<number>(51).fill(0);
  for (const r of rows) {
    if (answered(r) || !weigh(r.query)) continue;
    const p = Math.min(50, Math.max(1, Math.round(r.position)));
    clicks[p]! += r.clicks;
    views[p]! += r.impressions;
  }
  const at: number[] = [1];
  for (let p = 1; p <= 50; p++) at[p] = Math.min(at[p - 1]!, (clicks[p]! + 1000 * expectedCtr(p)) / (views[p]! + 1000));
  return (position) => {
    const p = Math.min(50, Math.max(1, position));
    const lo = Math.floor(p);
    return at[lo]! + (at[Math.min(50, lo + 1)]! - at[lo]!) * (p - lo);
  };
}

/** Google shows the answer on its own results page: so many views on the first page, and almost no clicks, that wording cannot be the reason. */
export const answered = (q: PageQuery): boolean => q.impressions >= 500 && q.position <= 10.5 && q.clicks / q.impressions < 0.15 * expectedCtr(q.position);

/**
 * The site's name in a search ("homzrealtor sector 65"): these people already know the site. A short name that is also a
 * common word ("bikes") only counts when the search is little more than the name.
 */
export function isBrand(query: string, host: string): boolean {
  const name = host.replace(/^www\./, '').split('.')[0]!.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const q = query.toLowerCase().replace(/[^a-z0-9]/g, '');
  return name.length >= 3 && q.includes(name) && (name.length >= 9 || q.length - name.length <= 3);
}

export interface Split {
  query: string;
  /** the page that should win this search */
  main: string;
  others: string[];
  impressions: number;
}
/** Searches for which Google cannot decide between pages of the site, so none of them ranks well. */
export function splits(rows: QueryRow[], host: string): Split[] {
  const out: Split[] = [];
  for (const own of groupBy(rows, (r) => r.query).values()) {
    const views = total(own, (r) => r.impressions);
    if (views < 60 || isBrand(own[0]!.query, host)) continue;
    const rivals = own.filter((r) => r.impressions >= views * 0.25);
    if (rivals.length < 2 || Math.min(...rivals.map((r) => r.position)) <= 3) continue;
    const [main, ...others] = [...rivals].sort((a, b) => b.clicks - a.clicks || a.position - b.position);
    out.push({ query: main!.query, main: main!.page, others: others.map((r) => r.page), impressions: views });
  }
  return out.sort((a, b) => b.impressions - a.impressions);
}

export interface MissingTopic {
  topic: string;
  searches: string[];
  impressions: number;
  /** the page Google shows for now, and how far down */
  shown: string;
  position: number;
}
/** What people look for that no page is about: Google shows an unrelated page, far down. */
export function missingTopics(rows: QueryRow[], covered: (query: string, shown: string) => boolean, host: string): MissingTopic[] {
  const out: MissingTopic[] = [];
  for (const own of groupBy(rows.filter((r) => !isBrand(r.query, host)), (r) => topicKey(r.query)).values()) {
    const views = total(own, (r) => r.impressions);
    if (views < 30) continue;
    const best = [...own].sort((a, b) => a.position - b.position)[0]!;
    if (best.position <= 12 || own.some((r) => covered(r.query, r.page))) continue;
    const by = [...groupBy(own, (r) => r.query)].map(([q, rs]) => ({ q, n: total(rs, (r) => r.impressions) })).sort((a, b) => b.n - a.n);
    out.push({ topic: by[0]!.q, searches: by.slice(0, 5).map((x) => x.q), impressions: views, shown: best.page, position: best.position });
  }
  return out.sort((a, b) => b.impressions - a.impressions).slice(0, 40);
}

export interface PageDemand {
  /** the search this page should win */
  main: PageQuery | null;
  /** the searches worth writing for, best first (no brand searches, none that Google answers itself) */
  worth: PageQuery[];
  /** full questions people ask, longest first: what Google and AI answers look for more and more */
  questions: string[];
  /** share of the views from people who only look something up */
  answeredShare: number;
  /** the most seen of those searches */
  lookup: string | null;
  /** more clicks a month if the page reaches the place it can reach */
  gain: number;
  /** the same, with each click counted by what it is worth to the business */
  value: number;
}
const QUESTION = /^(what|how|why|which|where|when|who|is|are|can|does|do|should)\b|\?$/i;
export const isQuestion = (query: string): boolean => QUESTION.test(query);
/** Where a page can realistically get to from where it is, how likely that is, and how many more views it then has. */
export function reach(position: number): { to: number; chance: number; views: number } {
  if (position <= 3.5) return { to: position, chance: 0.6, views: 1 };
  if (position <= 10.5) return { to: 3, chance: 0.5, views: 1.2 };
  if (position <= 20.5) return { to: 8, chance: 0.35, views: 2 };
  return { to: 12, chance: 0.15, views: 4 };
}
export function pageDemand(queries: PageQuery[], curve: Curve, host: string, days: number, weigh: Weigh = alike, lookups = false): PageDemand {
  const views = total(queries, (q) => q.impressions);
  const more = (q: PageQuery): number => {
    const r = reach(q.position);
    return Math.max(0, q.impressions * r.views * curve(r.to) - q.clicks) * r.chance;
  };
  // among pages people only come to for a look-up, a bare number is one too
  const looksUp = queries.filter((q) => answered(q) || !weigh(q.query) || (lookups && /^[\d\s-]+$/.test(q.query)));
  const answeredShare = views ? total(looksUp, (q) => q.impressions) / views : 0;
  // most of a page's visitors look something up: then only people who want to buy or compare are worth writing for
  const least = answeredShare >= 0.6 ? 1.5 : 0.01;
  const skip = new Set(looksUp);
  const worth = queries.filter((q) => !isBrand(q.query, host) && !skip.has(q) && weigh(q.query) >= least).sort((a, b) => more(b) * weigh(b.query) - more(a) * weigh(a.query) || b.impressions - a.impressions);
  const kept = new Set(worth.map((q) => q.query));
  return {
    main: worth[0] ?? null,
    worth: worth.slice(0, 8),
    questions: [...new Set(queries.filter((q) => kept.has(q.query) && (QUESTION.test(q.query) || q.query.split(' ').length >= 6)).sort((a, b) => b.impressions - a.impressions).map((q) => q.query))].slice(0, 5),
    answeredShare,
    lookup: [...looksUp].sort((a, b) => b.impressions - a.impressions)[0]?.query ?? null,
    gain: (total(worth, more) * 30) / days,
    value: (total(worth, (q) => more(q) * weigh(q.query)) * 30) / days,
  };
}
