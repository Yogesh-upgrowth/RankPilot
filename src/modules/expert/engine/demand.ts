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
/**
 * The usual curve, bent towards what this site really gets once a position has enough views (1,000 count as much as the
 * usual figure). Searches Google answers itself are left out: they would make every other page look good enough.
 */
export function ctrCurve(rows: PageQuery[]): Curve {
  const clicks = new Array<number>(51).fill(0);
  const views = new Array<number>(51).fill(0);
  for (const r of rows) {
    if (answered(r)) continue;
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

/** Google shows the answer on its own results page: many views near the top and almost no clicks. */
export const answered = (q: PageQuery): boolean => q.impressions >= 100 && q.position <= 8 && q.clicks / q.impressions < 0.15 * expectedCtr(q.position);

/**
 * The site's name in a search ("homzrealtor sector 65"): these people already know the site. A short name that is also a
 * common word ("bikes") only counts when the search is little more than the name.
 */
export function isBrand(query: string, host: string): boolean {
  const name = host.replace(/^www\./, '').split('.')[0]!.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const q = query.toLowerCase().replace(/[^a-z0-9]/g, '');
  return name.length >= 3 && q.includes(name) && (name.length >= 9 || q.length - name.length <= 3);
}

export interface AnsweredWord {
  word: string;
  impressions: number;
  clicks: number;
}
/** Words whose searches bring views but no clicks ("pin code"), so nobody waits for clicks that cannot come. */
export function answeredWords(rows: PageQuery[]): AnsweredWord[] {
  const all = total(rows, (r) => r.impressions);
  const by = new Map<string, { impressions: number; clicks: number; usual: number }>();
  for (const r of rows) {
    const w = terms(r.query);
    for (const k of new Set([...w, ...w.slice(1).map((x, i) => `${w[i]} ${x}`)])) {
      const e = by.get(k) ?? { impressions: 0, clicks: 0, usual: 0 };
      e.impressions += r.impressions;
      e.clicks += r.clicks;
      e.usual += r.impressions * expectedCtr(r.position);
      by.set(k, e);
    }
  }
  const hits = [...by].filter(([k, e]) => !/^\d+$/.test(k) && e.impressions >= Math.max(300, all * 0.03) && e.clicks < 0.1 * e.usual).sort((a, b) => b[1].impressions - a[1].impressions);
  const out: AnsweredWord[] = [];
  // "pin code" says more than "pin" and "code"
  for (const [k, e] of hits.sort((a, b) => b[0].split(' ').length - a[0].split(' ').length || b[1].impressions - a[1].impressions)) {
    if (out.some((o) => o.word.split(' ').some((w) => k.split(' ').includes(w)))) continue;
    out.push({ word: k, impressions: e.impressions, clicks: e.clicks });
  }
  return out.sort((a, b) => b.impressions - a.impressions).slice(0, 6);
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
export function missingTopics(rows: QueryRow[], about: (page: string) => string, host: string): MissingTopic[] {
  const out: MissingTopic[] = [];
  for (const own of groupBy(rows.filter((r) => !isBrand(r.query, host)), (r) => topicKey(r.query)).values()) {
    const views = total(own, (r) => r.impressions);
    if (views < 30) continue;
    const best = [...own].sort((a, b) => a.position - b.position)[0]!;
    if (best.position <= 12 || own.some((r) => covers(r.query, about(r.page)) >= 0.75)) continue;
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
  /** share of the views that Google answers itself */
  answeredShare: number;
  /** more clicks a month if the page reaches the place it can reach */
  gain: number;
}
const QUESTION = /^(what|how|why|which|where|when|who|is|are|can|does|do|should)\b|\?$/i;
/** Where a page can realistically get to from where it is, how likely that is, and how many more views it then has. */
export function reach(position: number): { to: number; chance: number; views: number } {
  if (position <= 3.5) return { to: position, chance: 0.6, views: 1 };
  if (position <= 10.5) return { to: 3, chance: 0.5, views: 1.2 };
  if (position <= 20.5) return { to: 8, chance: 0.35, views: 2 };
  return { to: 12, chance: 0.15, views: 4 };
}
export function pageDemand(queries: PageQuery[], curve: Curve, host: string, days: number): PageDemand {
  const views = total(queries, (q) => q.impressions);
  const value = (q: PageQuery): number => {
    const r = reach(q.position);
    return Math.max(0, q.impressions * r.views * curve(r.to) - q.clicks) * r.chance;
  };
  const worth = queries.filter((q) => !isBrand(q.query, host) && !answered(q)).sort((a, b) => value(b) - value(a) || b.impressions - a.impressions);
  return {
    main: worth[0] ?? null,
    worth: worth.slice(0, 8),
    questions: [...new Set(queries.filter((q) => QUESTION.test(q.query) || q.query.split(' ').length >= 6).sort((a, b) => b.impressions - a.impressions).map((q) => q.query))].slice(0, 5),
    answeredShare: views ? total(queries.filter(answered), (q) => q.impressions) / views : 0,
    gain: (total(worth, value) * 30) / days,
  };
}
