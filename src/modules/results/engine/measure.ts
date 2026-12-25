/**
 * What a change did, read honestly from Search Console. A page's numbers move for many reasons (season, a Google update,
 * the site going down), so a changed page is compared with pages of the same kind that nobody changed over the same
 * days: those tell what would have happened anyway. Small numbers jump around by chance, so a result is only called
 * better or worse when the difference is larger than chance explains, and "not enough data" is a normal answer.
 */

export interface Counts {
  clicks: number;
  impressions: number;
  /** average position, weighted by impressions; null without impressions */
  position: number | null;
}

export interface Comparison {
  /** how many untouched pages it holds */
  pages: number;
  before: Counts;
  after: Counts;
}

export type Verdict = 'better' | 'worse' | 'no_clear_change' | 'too_little_data' | 'not_read_yet';

export interface Reading {
  days: number;
  before: Counts;
  after: Counts;
  comparison: Comparison | null;
  /** what the untouched pages say would have happened without the change */
  expected: { clicks: number; impressions: number } | null;
  /** the number the verdict rests on: clicks, or views when there were too few clicks */
  metric: 'clicks' | 'impressions';
  verdict: Verdict;
  text: string;
}

/** Fewer than this in both periods together says nothing about a change. */
export const MIN_CLICKS = 20;
export const MIN_VIEWS = 100;
/** Real clicks vary more than pure chance (days of the week, bursts), so the margin is widened by this much. */
const SPREAD = 2;
/** 95% */
const CLEAR = 1.96;

const n = (x: number) => Math.round(x).toLocaleString('en-US');
const pct = (x: number) => `${x > 0 ? '+' : ''}${Math.round(x * 100)}%`;

/** Adds up several pages. */
export function sum(rows: { clicks: number; impressions: number; position?: number | null }[]): Counts {
  const clicks = rows.reduce((t, r) => t + r.clicks, 0);
  const impressions = rows.reduce((t, r) => t + r.impressions, 0);
  const weighted = rows.reduce((t, r) => t + (r.position ?? 0) * r.impressions, 0);
  return { clicks, impressions, position: impressions ? weighted / impressions : null };
}

/** How far the change differs from the comparison, in standard errors (difference in differences on a log scale). */
function distance(before: number, after: number, cBefore: number, cAfter: number, compared: boolean): number {
  const diff = Math.log((after + 0.5) / (before + 0.5)) - (compared ? Math.log((cAfter + 0.5) / (cBefore + 0.5)) : 0);
  const noise = 1 / (after + 0.5) + 1 / (before + 0.5) + (compared ? 1 / (cAfter + 0.5) + 1 / (cBefore + 0.5) : 0);
  return diff / Math.sqrt(SPREAD * noise);
}

/** Reads one page, or several added up. `comparison` is left out of the maths when it has too little data itself. */
export function readResult(i: { days: number; before: Counts; after: Counts; comparison: Comparison | null; what?: string }): Reading {
  const c = i.comparison && i.comparison.before.impressions >= MIN_VIEWS ? i.comparison : null;
  const metric: Reading['metric'] = i.before.clicks + i.after.clicks >= MIN_CLICKS ? 'clicks' : 'impressions';
  const b = i.before[metric];
  const a = i.after[metric];
  const ratio = (m: 'clicks' | 'impressions') => (c && c.before[m] > 0 ? c.after[m] / c.before[m] : null);
  // too few clicks on the untouched pages: their views stand in
  const clickRatio = c && c.before.clicks >= MIN_CLICKS ? ratio('clicks') : ratio('impressions');
  const viewRatio = ratio('impressions');
  const expected = c && clickRatio !== null && viewRatio !== null ? { clicks: i.before.clicks * clickRatio, impressions: i.before.impressions * viewRatio } : null;
  const what = i.what ?? 'This page';
  const numbers = `${what} went from ${n(i.before.clicks)} to ${n(i.after.clicks)} click${Math.round(i.after.clicks) === 1 ? '' : 's'} and from ${n(i.before.impressions)} to ${n(i.after.impressions)} views in Google in ${i.days} days`;
  const base = { days: i.days, before: i.before, after: i.after, comparison: i.comparison, expected, metric };
  if (b + a < (metric === 'clicks' ? MIN_CLICKS : MIN_VIEWS)) {
    return { ...base, verdict: 'too_little_data', text: `${numbers}. That is too little to say whether the change helped.` };
  }
  const useClicks = metric === 'clicks' && c !== null && c.before.clicks >= MIN_CLICKS;
  const z = distance(b, a, c ? (useClicks ? c.before.clicks : c.before.impressions) : 0, c ? (useClicks ? c.after.clicks : c.after.impressions) : 0, c !== null);
  const verdict: Verdict = z >= CLEAR ? 'better' : z <= -CLEAR ? 'worse' : 'no_clear_change';
  const word = metric === 'clicks' ? 'clicks' : 'views';
  const others = c && expected ? ` ${n(c.pages)} similar page${c.pages === 1 ? '' : 's'} nobody changed moved ${pct((useClicks ? c.after.clicks / c.before.clicks : c.after.impressions / c.before.impressions) - 1)} in the same days, so about ${n(expected[metric])} ${word} were expected.` : ' There were no similar unchanged pages to compare with, so the season or a Google update can be the reason too.';
  const say = { better: ` That is clearly more ${word} than chance explains.`, worse: ` That is clearly fewer ${word} than chance explains.`, no_clear_change: ' The difference is within what chance explains.' }[verdict as 'better' | 'worse' | 'no_clear_change'];
  return { ...base, verdict, text: `${numbers}.${others}${say}` };
}

/**
 * All changed pages together. One small page rarely has enough clicks to judge; twenty together often do. What was
 * expected is worked out page by page, so each is compared with its own kind.
 */
export function pooled(readings: Reading[]): Reading | null {
  if (!readings.length) return null;
  const days = readings[0]!.days;
  const before = sum(readings.map((r) => r.before));
  const after = sum(readings.map((r) => r.after));
  const compared = readings.filter((r) => r.expected && r.comparison);
  if (compared.length < readings.length || !before.impressions) return readResult({ days, before, after, comparison: null, what: `${n(readings.length)} changed pages` });
  // the comparison pages, scaled so that their change is the one expected for these pages
  const seen = new Map<string, Comparison>();
  for (const r of compared) seen.set(`${r.comparison!.pages}:${r.comparison!.before.impressions}:${r.comparison!.after.impressions}`, r.comparison!);
  const pages = [...seen.values()].reduce((t, c) => t + c.pages, 0);
  const cBefore = sum([...seen.values()].map((c) => c.before));
  const expClicks = compared.reduce((t, r) => t + r.expected!.clicks, 0);
  const expViews = compared.reduce((t, r) => t + r.expected!.impressions, 0);
  const cAfter: Counts = { clicks: before.clicks ? cBefore.clicks * (expClicks / before.clicks) : cBefore.clicks, impressions: cBefore.impressions * (expViews / before.impressions), position: null };
  return readResult({ days, before, after, comparison: { pages, before: cBefore, after: cAfter }, what: readings.length === 1 ? 'The changed page' : `The ${n(readings.length)} changed pages together` });
}
