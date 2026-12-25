import type { PageDemand, Split } from './demand';

/**
 * The expert's opinion of one page. Every page of a site gets exactly one verdict, with the reason in words, the next
 * step, and who takes it. "Not picked" is not an answer: a page RankPilot leaves alone says why, and until when.
 */
export const VERDICTS = ['working', 'fix', 'off', 'not_in_google', 'merge', 'improve', 'click', 'grow', 'answered', 'winning', 'thin', 'quiet', 'unseen'] as const;
export type Verdict = (typeof VERDICTS)[number];
export type Who = 'rankpilot' | 'you' | 'developer' | 'nobody';

/** What a page says and how it is linked, from reading it. */
export interface PageRead {
  at: string;
  status: number;
  finalUrl: string;
  title: string;
  h1: string;
  words: number;
  tables: number;
  questions: number;
  noindex: boolean;
  canonical: string | null;
  /** a page of the site that says almost the same */
  twin: string | null;
  /** pages of the site that link to it, or null while too few pages have been read to know */
  linksIn: number | null;
  /** what keeps an answer engine from quoting it */
  answerGaps: string[];
}
export interface PageWork {
  /** in_pr, merged, live, measured, closed, left_out, drafting */
  status: string;
  pr: number | null;
  since: Date;
  until: Date | null;
}
export interface PageInput {
  url: string;
  type: string;
  name: string;
  inSitemap: boolean;
  gone: boolean;
  clicks: number;
  impressions: number;
  position: number | null;
  days: number;
  demand: PageDemand;
  /** clicks per view this site usually gets at this position */
  usualCtr: number;
  google: { asked: boolean; indexed: boolean | null; state: string | null; fetch: string | null; canonical: string | null; lastVisit: string | null };
  read: PageRead | null;
  work: PageWork | null;
  split: Split | null;
  /** what people type about this page's subject (Google's suggestions), for pages nobody finds yet */
  wanted: string[];
  /** Google's suggestions were asked about its subject */
  askedFor: boolean;
  /** what the pages that win have and pages of this type do not */
  missing: string[];
  /** clicks a month a usual page of this type gets */
  typeClicks: number;
  /** clicks a month from searches with a known monthly number that this page could be found for and is not */
  potential: number;
}
/** What the writer is told about a page. */
export interface Focus {
  query: string | null;
  searches: string[];
  questions: string[];
  add: string[];
  /** a stronger page of the site it should link to */
  linkTo: string | null;
}
export interface Judged {
  verdict: Verdict;
  why: string;
  next: string;
  who: Who;
  /** more clicks a month, carefully estimated; 0 when nothing can be said */
  gain: number;
  /** the gain, counted by what those visitors are worth to the business: the order of work */
  value: number;
  focus: Focus | null;
}

const n = (x: number): string => Math.round(x).toLocaleString('en-US');
const plural = (x: number, one: string, many = `${one}s`): string => `${n(x)} ${x === 1 ? one : many}`;
const day = (d: Date | string): string => new Date(d).toISOString().slice(0, 10);
const q = (s: string): string => `“${s}”`;
const same = (a: string, b: string): boolean => a.replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '').toLowerCase() === b.replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '').toLowerCase();

export function judge(p: PageInput): Judged {
  const says = (verdict: Verdict, who: Who, why: string, next: string, gain = 0, focus: Focus | null = null, value = gain): Judged => ({ verdict, who, why, next, gain: Math.round(gain * 10) / 10, value: Math.round(value * 100) / 100, focus });
  const { demand, google, read } = p;
  const best = demand.main;
  const views = `${plural(p.impressions, 'view')} and ${plural(p.clicks, 'click')} in ${p.days} days`;
  const searches = demand.worth.map((x) => x.query);
  const add = [...p.missing.slice(0, 4), ...(read?.answerGaps ?? []).slice(0, 2)];
  const focus = (query: string | null, extra: string[] = []): Focus => ({ query, searches: [...new Set([...searches, ...extra])].slice(0, 8), questions: [...new Set([...demand.questions, ...extra.filter((w) => /^(what|how|why|which|where|when|is|are|can|does|do)\b/i.test(w))])].slice(0, 6), add, linkTo: null });
  const adds = add.length ? ` It also gets what the winning pages have and this one does not: ${add.slice(0, 3).join('; ')}.` : '';

  // ---- 1. already being worked on
  if (p.work) {
    const w = p.work;
    if (w.status === 'drafting') return says('working', 'rankpilot', 'RankPilot is writing the changes for this page now.', 'They join the open pull request once they pass the checks.');
    if (w.status === 'in_pr') return says('working', 'you', `A change for this page has waited in pull request #${w.pr} since ${day(w.since)}.`, `Merge or close pull request #${w.pr}. Nothing is live before that.`);
    if (w.status === 'closed' || w.status === 'left_out') return says('working', 'nobody', `You turned down the last change on ${day(w.since)}.`, `Left alone until ${day(w.until ?? w.since)}, then judged again.`);
    return says('working', 'nobody', `Changed on ${day(w.since)}. Changing it again now would hide what the change did.`, `Its results are read until ${day(w.until ?? w.since)}, then it is judged again.`);
  }

  // ---- 2. broken, or kept out of Google
  const listed = p.inSitemap ? 'It is in the sitemap, so Google is told to come' : '';
  if (read && (read.status === 410 || (read.status === 404 && !p.clicks)) && !p.inSitemap) return says('off', 'nobody', `The page was taken down (${read.status}) and is not in the sitemap.`, 'Nothing to do: Google forgets it by itself.');
  if (read && read.status >= 400) return says('fix', 'developer', `The page answers with an error (${read.status}). ${listed}`.trim(), read.status >= 500 ? 'Repair the page: a server error makes Google drop it.' : 'Bring the page back, or take it out of the sitemap and send visitors to the closest page.', p.typeClicks);
  if (p.gone && !p.impressions) return says('off', 'nobody', 'The page is no longer in the sitemap and Google does not show it any more.', 'Nothing to do. If this was not on purpose, put it back in the sitemap.');
  if (read && !same(read.finalUrl, p.url)) return p.inSitemap ? says('fix', 'developer', `The sitemap lists this address, but it sends visitors to ${read.finalUrl}.`, 'List the final address in the sitemap instead.') : says('off', 'nobody', `It sends visitors to ${read.finalUrl}.`, 'Nothing to do: the target is judged on its own.');
  const noindex = read ? read.noindex : /noindex/i.test(google.state ?? '');
  if (noindex) return p.inSitemap ? says('fix', 'developer', 'The page tells Google not to show it (noindex), but the sitemap asks Google to show it.', 'Decide which is right: remove the noindex, or take the page out of the sitemap.', p.typeClicks) : says('off', 'nobody', 'The page is kept out of Google on purpose (noindex).', 'Nothing to do.');
  if (/robots\.txt/i.test(google.state ?? '')) return says('fix', 'developer', 'robots.txt keeps Google from reading this page.', 'Allow it in robots.txt if it should be found, or take it out of the sitemap.', p.typeClicks);
  if (/404|soft 404/i.test(google.state ?? '') && !read) return says('fix', 'developer', `Google got an error on its last visit (${google.state}).`, 'Bring the page back, or take it out of the sitemap.');
  if (/server error|5xx/i.test(google.state ?? '')) return says('fix', 'developer', 'Google got a server error on its last visit.', 'Make sure the page answers quickly and without errors; Google comes back by itself.', p.typeClicks);
  if (read?.canonical && !same(read.canonical, p.url)) return p.inSitemap ? says('fix', 'developer', `The page says that ${read.canonical} is the original, yet it is in the sitemap itself.`, 'Point the canonical at this page, or take it out of the sitemap.') : says('off', 'nobody', `It names ${read.canonical} as the original.`, 'Nothing to do: that page is judged on its own.');

  if (/(\/page\/\d+|[?&](page|paged|p|offset|start)=\d+)\/?$/i.test(p.url)) return says('off', 'nobody', 'It is a further page of a list. People should find the first page; Google uses this one only to reach what is listed.', 'Nothing to do.');

  // ---- 3. a copy, or competing with a page of the same site
  if (google.canonical && !same(google.canonical, p.url)) return says('merge', 'rankpilot', `Google treats this page as a copy of ${google.canonical} and shows that one instead.`, `RankPilot gives it its own title and says what only this page has.${adds}`, p.typeClicks * 0.3, focus(best?.query ?? null, p.wanted));
  if (p.split && !same(p.split.main, p.url) && (!best || p.split.query === best.query)) return says('merge', 'rankpilot', `It competes with ${p.split.main} for ${q(p.split.query)} (${plural(p.split.impressions, 'view')}), so Google ranks neither well.`, 'RankPilot links it to the stronger page and gives it a title for its own subject.', demand.gain * 0.5, { ...focus(null, p.wanted), linkTo: p.split.main }, demand.value * 0.5);

  // ---- 4. not in Google
  if (google.indexed === false) {
    const s = google.state ?? '';
    const poor = read ? [read.twin ? `it says almost the same as ${read.twin}` : '', read.words < 250 ? `it has only ${n(read.words)} words of its own` : '', read.linksIn !== null && read.linksIn < 3 ? `only ${plural(read.linksIn, 'page')} of the site ${read.linksIn === 1 ? 'links' : 'link'} to it` : ''].filter(Boolean) : [];
    const because = poor.length ? ` Likely reasons: ${poor.join('; ')}.` : '';
    const why = /discovered/i.test(s) ? `Google knows the address but has not read the page yet: it does not expect enough from it.${because}` : /crawled/i.test(s) ? `Google read the page and decided not to keep it.${because || ' It did not find enough here that it does not have already.'}` : /unknown/i.test(s) ? `Google does not know this page yet.${because}` : `Google does not show this page (${s || 'no reason given'}).${because}`;
    return says('not_in_google', 'rankpilot', why, `RankPilot adds facts that only this page has and links to it from pages Google already trusts.${adds}`, Math.max(demand.gain, p.typeClicks * 0.3, p.potential), focus(best?.query ?? p.wanted[0] ?? null, p.wanted), Math.max(demand.value, p.typeClicks * 0.3, p.potential));
  }
  if (!google.asked && !p.impressions) return says('unseen', 'rankpilot', 'Google has not been asked about this page yet.', 'RankPilot asks about every page in turn, as many a day as Google allows.', p.typeClicks * 0.1);

  // ---- 5. in Google: what stands between it and more clicks
  if ((p.impressions >= 30 || (best && p.impressions >= 5)) && p.position !== null) {
    const ctr = p.clicks / p.impressions;
    const at = `position ${p.position.toFixed(1)}`;
    if (demand.answeredShare >= 0.6) {
      const why = `Most of its views come from people who only look something up${demand.lookup ? ` (${q(demand.lookup)})` : ''}: ${views} at ${at}. Google shows them the answer on its own results page.`;
      if (best && demand.gain >= 0.3) return says('answered', 'rankpilot', why, `RankPilot aims it at the searches that can bring customers, first ${q(best.query)}.${adds}`, demand.gain, focus(best.query), demand.value);
      return says('answered', 'nobody', why, 'Its text stays as it is: better wording brings nobody. RankPilot uses its views and links from here to related pages that can bring customers.');
    }
    if (p.position <= 3.5 && ctr >= p.usualCtr * 0.6) return says('winning', 'nobody', `It is near the top and gets the clicks it should: ${views} at ${at}.`, 'RankPilot protects it: no changes, and links from it help the pages that need it. Judged again if it slips.');
    if (p.position <= 6.5 && p.impressions >= 100 && ctr < p.usualCtr * 0.5) return says('click', 'rankpilot', `People see it and do not click: ${views} at ${at}, where this site usually gets ${n(p.impressions * p.usualCtr)}.`, `RankPilot rewrites the title and description for ${best ? q(best.query) : 'what people search'}.${adds}`, demand.gain, focus(best?.query ?? null), demand.value);
    if (p.position <= 20.5) return says('improve', 'rankpilot', `Close to the clicks: ${views} at ${at}${best ? `, mostly for ${q(best.query)}` : ''}.`, `RankPilot makes it the better answer${best ? ` for ${q(best.query)}` : ''}.${adds}`, demand.gain, focus(best?.query ?? null), demand.value);
    return says('grow', 'rankpilot', `Google shows it, but far down (${at}): ${views}.`, `A new title is not enough here. RankPilot adds what the pages above it have.${adds}`, demand.gain + p.potential, focus(best?.query ?? null, p.wanted), demand.value + p.potential);
  }

  // ---- 6. in Google, and almost nobody sees it
  if (p.wanted.length) return says('grow', 'rankpilot', `Google has the page but showed it only ${plural(p.impressions, 'time')} in ${p.days} days, although people do search for it: ${p.wanted.slice(0, 3).map(q).join(', ')}.`, `RankPilot uses those words and answers those searches on the page.${adds}`, Math.max(demand.gain, p.typeClicks * 0.2, p.potential), focus(p.wanted[0]!, p.wanted), Math.max(demand.value, p.typeClicks * 0.2, p.potential));
  if (read && p.askedFor && (read.twin || read.words < 120)) return says('thin', 'developer', `Google has the page, nobody saw it in ${p.days} days, no searches for its subject were found, and ${read.twin ? `it says almost the same as ${read.twin}` : `it has only ${n(read.words)} words of its own`}. Many such pages lower how Google rates the whole site.`, read.twin ? 'Fold it into that page and send visitors there, or keep it out of Google (noindex).' : 'Fill it with facts only you have, or keep it out of Google (noindex) until there are some.');
  if (!p.askedFor) return says('quiet', 'rankpilot', `Google has the page but showed it only ${plural(p.impressions, 'time')} in ${p.days} days. RankPilot has not looked up yet whether people search for its subject.`, 'It looks up a few hundred subjects a day, the best pages first, and works on the page as soon as there are searches for it.');
  return says('quiet', 'nobody', `Google has the page but showed it only ${plural(p.impressions, 'time')} in ${p.days} days, and no searches for its subject were found.`, 'Kept for visitors. RankPilot looks for searches about it again every month and picks it up as soon as there are any.');
}

/** The order of work: what is worth the most to the business first, then the most clicks, then the most seen, so it is the same every time. */
export const inOrder = <T extends { value: number; gain: number; impressions: number; url: string }>(pages: T[]): T[] => [...pages].sort((a, b) => b.value - a.value || b.gain - a.gain || b.impressions - a.impressions || a.url.localeCompare(b.url));
