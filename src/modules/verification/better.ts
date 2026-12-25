import { identityProblem, type IdentityProblem } from './identity';

/**
 * Is new wording better than what the page has now? The other checks ask whether it is true and about this page. This one
 * asks what a good editor asks before replacing a line that already works: does it still say everything that matters, does
 * it say it first, does it bring anything, and does it only claim what the page says. Works for any website.
 */
export interface Wording {
  type: string;
  before: string | null;
  after: string;
  url: string;
  h1?: string | null;
  /** everything the page says; left out when it is not known, and then claims are not judged */
  pageText?: string | null;
  /** what people type to find this page, the most important first */
  searches?: string[];
}

/** The version of these rules. A waiting pull request written under older ones is checked again (publishService, takeBack). */
export const RULES = 1;

const STOP = new Set('a an the in at of for to on and or with by from is are be your our its it as vs'.split(' '));
const root = (w: string): string => (w.length > 3 ? w.replace(/ies$/, 'y').replace(/(x|ch|sh|ss)es$/, '$1').replace(/([^su])s$/, '$1') : w);
const parts = (s: string): string[] => s.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
/** The words of a line that carry meaning, in one form ("Prices" and "price" are the same word). */
export const terms = (s: string): string[] => parts(s.toLowerCase()).filter((w) => !STOP.has(w)).map(root);
/** A number that belongs to a name ("Sector 73", "88A"); a year is not one. */
const numbered = (w: string): boolean => /\d/.test(w) && !/^(19|20)\d\d$/.test(w);
const clip = (s: string, n = 120): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const at = (url: string): URL | null => {
  try {
    return new URL(url, 'https://x.invalid');
  } catch {
    return null;
  }
};
function steps(url: string): string[] {
  let path = at(url)?.pathname ?? url;
  try {
    path = decodeURIComponent(path);
  } catch {
    // a broken address is read as it is
  }
  return path.split('/').filter(Boolean).map((s) => s.replace(/\.[a-z]{2,5}$/i, ''));
}
/** The searches that are about this page: they hold at least half of its own name. */
const aboutPage = (searches: string[] | undefined, name: string[]): string[][] => (searches ?? []).map(terms).filter((t) => t.length && name.filter((x) => t.includes(x)).length * 2 >= name.length);
/** The words of the page's own name: the last step of its address, without record numbers. */
const nameOf = (url: string): string[] => [...new Set(terms(steps(url).at(-1) ?? ''))].filter((w) => !/^\d{4,}$/.test(w) && !/^(?=.*\d)[a-f\d]{8,}$/.test(w));

/** What a title says when nobody gave the page one. */
const NAMELESS = new Set('home homepage welcome untitled index page default start main new document website'.split(' '));
/** Words a title wraps around its subject. */
const WRAPPING = new Set('guide practical complete ultimate best top how what why when where which who you everything need know tip introduction overview free online'.split(' '));
/** The page's own name, or the first part of its title where the address says nothing a person would type ("/p/83921", "/standard"). */
function ownName(url: string, title?: string | null): string[] {
  const name = nameOf(url);
  const shown = title ? terms(bare(title, url)) : [];
  if (!shown.length || name.some((w) => shown.includes(w))) return name;
  const first = terms(bare(title!, url).split(/\s[|–—-]\s|[:|]\s/)[0]!).filter((w) => !WRAPPING.has(w));
  return first.every((w) => NAMELESS.has(w)) ? name : [...new Set(first)];
}

/** A title without the site's name at its end ("Topic | Brand"), which is no part of what is compared. */
function bare(title: string, url: string): string {
  const host = (at(url)?.hostname ?? '').replace(/[^a-z\d]/g, '');
  const m = /^(.*\S)\s*[|–—·-]\s*([^|–—·-]+)$/.exec(title.trim());
  const tail = m ? terms(m[2]!) : [];
  return tail.length && tail.every((w) => w.length > 2 && host.includes(w)) ? m![1]! : title.trim();
}

/** The given words as the line writes them, with the word in front of a number: "Sector 73", "Pin Codes". */
function said(line: string, roots: Iterable<string>): string {
  const want = new Set(roots);
  const all = parts(line);
  const hit = all.map((w) => want.has(root(w.toLowerCase())));
  const out: string[] = [];
  all.forEach((w, i) => {
    if (!hit[i] && !(hit[i + 1] && numbered(all[i + 1]!) && /^\p{L}/u.test(w))) return;
    if (i > 0 && out.length && (hit[i - 1] || (hit[i] && numbered(w)))) out[out.length - 1] += ` ${w}`;
    else out.push(w);
  });
  return [...new Set(out)].join(', ');
}

/** Statements about the state, price or standing of what is sold: only the page itself can support them. */
const CLAIMS: RegExp[] = [
  /\bpre[\s-]?launch(?:ed|es|ing)?\b/i,
  /\b(?:new(?:ly)?|just|recently)[\s-]launch(?:ed|es)?\b/i,
  /\b(?:upcoming|coming soon)\b/i,
  /\bready[\s-]to[\s-]move\b/i,
  /\bunder[\s-]construction\b/i,
  /\b(?:sold|booked)[\s-]out\b/i,
  /\b(?:in|out of)[\s-]stock\b/i,
  /\b(?:free|discount(?:ed|s)?|cashback|clearance)\b/i,
  /\b(?:cheapest|lowest)\b/i,
  /\b(?:official|verified|certified|accredited|approved|licen[cs]ed|registered|guaranteed|award[\s-]winning)\b/i,
  /\b(?:24\s?[/x]\s?7|same[\s-]day|next[\s-]day|instant)\b/i,
  /\blimited (?:time|offer|edition|stock)\b/i,
];

const SELF =
  /\b(?:this|the|our)\s+(?:(?:accompanying|following|above|below|attached|next|first|second|same|new|short|brief)\s+)*(?:heading|section|table|list|paragraph|article|content|text|chart|block|faq|guide|page|overview|summary)\s+(?:(?:also|clearly|briefly|further|then|below|above|here|simply|only)\s+)*(?:shows?|lists?|explains?|describes?|covers?|provides?|gives?|outlines?|highlights?|presents?|helps?|displays?|contains?|includes?|summari[sz]es?|offers?|compares?|details?|answers?|tells?|aims?|focuses|allows?|serves|is (?:about|designed|meant|intended))\b/i;
const HELPS = /\bhelps?\s+(?:the\s+)?(?:readers?|viewers?)\b|^\W*(?:it|this|they|these|which)\s+(?:also\s+)?(?:helps?|allows?|enables?|lets?)\s+(?:the\s+)?(?:visitors?|users?|buyers?|people|you)\b/i;
/** "available in the brochure", "the floor plan section of the project page": it sends the visitor elsewhere and says nothing */
const ELSEWHERE =
  /\b(?:available|found|listed|shown|given|provided|mentioned|seen)\s+(?:[\w-]+\s+){0,2}(?:in|on|at|from|under)\s+(?:the|this|our)\s+(?:[\w-]+\s+){0,3}(?:page|section|brochure|website|site|table|document|list)\b|\b(?:section|part|tab)\s+of\s+(?:the|this|our)\s+(?:[\w-]+\s+){0,2}(?:page|site|website)\b/i;
const flat = (s: string): string => parts(s.toLowerCase()).join(' ');

/** The first sentence that talks about the page or its table instead of the subject, unless the page itself says it so. */
export function aboutItself(text: string, pageText = ''): string | null {
  const page = flat(pageText);
  const sentences = text.replace(/[*_#>`]/g, ' ').split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  return sentences.find((s) => (SELF.test(s) || HELPS.test(s) || ELSEWHERE.test(s)) && !page.includes(flat(s))) ?? null;
}

/** Does the page say this already, in the same words? Then a visitor who reads both learns nothing from the second. */
function repeats(text: string, pageText: string): boolean {
  const w = parts(text.toLowerCase());
  const page = ` ${flat(pageText)} `;
  const runs = w.length - 3;
  if (runs < 5) return false;
  let known = 0;
  for (let i = 0; i < runs; i++) if (page.includes(` ${w.slice(i, i + 4).join(' ')} `)) known++;
  return known / runs > 0.6;
}

const TEXTS = new Set(['insert_section', 'rewrite_text', 'add_table']);
/** The kinds of change these rules judge. */
export const JUDGED = new Set([...TEXTS, 'replace_title', 'replace_h1', 'replace_meta_description']);
const no = (title: string, detail: string): IdentityProblem => ({ title, detail });

/** Why a change is no improvement on what the page has now, in words for the owner; null when it is one. */
export function notBetter(w: Wording): IdentityProblem | null {
  const after = w.after.trim();
  if (w.pageText !== undefined && w.pageText !== null) {
    const known = [w.before ?? '', w.h1 ?? '', w.pageText].join('\n');
    const claim = CLAIMS.filter((c) => c.test(after) && !c.test(known))[0]?.exec(after)?.[0];
    if (claim) return no('It claims something the page does not say', `It says “${claim}”; nothing on the page says so.`);
  }
  if (TEXTS.has(w.type)) {
    const s = aboutItself(after, w.pageText ?? '');
    if (s) return no('It talks about the page instead of its subject', `“${clip(s)}” tells a visitor nothing.`);
    return w.type === 'insert_section' && w.pageText && repeats(after, w.pageText) ? no('The page says this already', 'Most of it is on the page in the same words.') : null;
  }
  // a search counts when it is about this page: "house in gurgaon" says nothing about how to name one project there
  const name = ownName(w.url, w.h1 ?? (w.type === 'replace_meta_description' ? null : w.before));
  const asked = aboutPage(w.searches, name);
  if (w.type === 'replace_meta_description') return descriptionProblem(w, after, name, asked[0] ?? []);
  return w.type === 'replace_title' || w.type === 'replace_h1' ? titleProblem(w, after, name, asked) : null;
}

function titleProblem(w: Wording, after: string, name: string[], asked: string[][]): IdentityProblem | null {
  const before = bare(w.before ?? '', w.url);
  const was = [...new Set(terms(before))];
  const now = [...new Set(terms(bare(after, w.url)))];
  if (!was.length || !now.length) return null;
  const own = new Set([...steps(w.url).flatMap(terms), ...name]);
  const subject = new Set(was.filter((t) => own.has(t) || numbered(t)));
  const lost = was.filter((t) => !now.includes(t));
  const gone = lost.filter((t) => subject.has(t));
  if (gone.length) return no('It leaves out what the page is about', `The title now says “${said(before, gone)}”; the new one does not.`);

  // a title too short to say much may be replaced as a whole
  if (before.length < 25) return null;
  const searched = new Set(asked.flat());
  const first = now[0]!;
  if (subject.size && !subject.has(first) && !searched.has(first) && (subject.has(was[0]!) || !was.includes(first)))
    return no('It starts with something else', `It starts with “${said(after, [first])}” instead of what the page is about (“${said(before, subject)}”).`);
  const dropped = lost.filter((t) => searched.has(t));
  if (dropped.length) return no('It drops words people search for', `“${said(before, dropped)}” is in the title now and in what people type to find this page.`);

  // one that is too long has to lose words; one that fits has to become better
  if (before.length > (w.type === 'replace_h1' ? 90 : 65)) return null;
  if (lost.length * 2 > was.length) return no('It drops most of what the title says', `Missing: ${said(before, lost)}.`);
  const added = now.filter((t) => !was.includes(t));
  if (!added.length) return no(lost.length ? 'It only takes words away' : 'It says the same', lost.length ? `“${said(before, lost)}” is gone and nothing new is said.` : 'The same words in another order.');
  if (lost.length && !added.some((t) => searched.has(t)))
    return no('It swaps words without a reason', `“${said(before, lost)}” is gone, and nothing shows that people look for “${said(after, added)}” to find this page.`);
  return null;
}

function descriptionProblem(w: Wording, after: string, name: string[], main: string[]): IdentityProblem | null {
  const has = new Set(terms(after));
  const shown = new Set([...terms(w.h1 ?? ''), ...terms(w.before ?? '')]);
  const missing = name.filter((t) => numbered(t) && shown.has(t) && !has.has(t));
  const known = Boolean(w.h1) || name.some((t) => shown.has(t));
  if (missing.length || (known && ![...name, ...terms(w.h1 ?? '')].some((t) => has.has(t))))
    return no('It does not say what the page is about', `It never names “${missing.length ? said(`${w.h1 ?? ''} ${w.before ?? ''}`, missing) : (w.h1 ?? name.join(' '))}”.`);
  const before = (w.before ?? '').trim();
  if (before.length < 70 || before.length > 170) return null;
  const old = new Set(terms(before));
  const dropped = main.filter((t) => old.has(t) && !has.has(t));
  return dropped.length ? no('It drops words people search for', `“${said(before, dropped)}” is in the description now and in what people type to find this page.`) : null;
}

/** True when a title already names the page, holds the words of its main search and fits: rewriting it could only do harm. */
export function titleFine(title: string | null | undefined, url: string, searches: string[] = []): boolean {
  const t = bare(title ?? '', url);
  return t.length >= 25 && t.length <= 65 && says(t, url, t, searches, 1);
}
/** The same for a description. */
export function descriptionFine(description: string | null | undefined, url: string, searches: string[] = [], title: string | null = null): boolean {
  const d = (description ?? '').trim();
  return d.length >= 70 && d.length <= 170 && says(d, url, title, searches, 0.6);
}
function says(line: string, url: string, title: string | null, searches: string[], share: number): boolean {
  const has = new Set(terms(line));
  const name = ownName(url, title);
  if (name.length && name.filter((w) => has.has(w)).length * 2 < name.length) return false;
  const main = aboutPage(searches, name)[0] ?? [];
  return main.filter((w) => has.has(w)).length >= main.length * share;
}

/** How many pages of a site carry each word in their name: a word few pages carry is what sets a page apart. */
export interface Spread {
  pages: number;
  of: Map<string, number>;
}
export function spread(urls: string[]): Spread {
  const of = new Map<string, number>();
  for (const u of urls) for (const w of nameOf(u)) of.set(w, (of.get(w) ?? 0) + 1);
  return { pages: urls.length, of };
}
/**
 * Is a search about this page's own subject? A search for new projects in a city is not about one project there, however
 * much that project's page is about the city: that search needs a page of its own. The rarer a word of the page's name is
 * on the site, the more it counts.
 */
export function belongs(search: string, url: string, common: Spread, title: string | null = null): boolean {
  const asked = new Set(terms(search));
  const name = ownName(url, title);
  if (!asked.size || !name.length || identityProblem(search, { url, title, h1: null, text: '' }, false)) return false;
  const count = (w: string) => common.of.get(w) ?? 1;
  const weight = (l: string[]) => l.reduce((n, w) => n + 1 / count(w), 0);
  const named = name.filter((w) => asked.has(w));
  if (weight(named) < weight(name) * 0.6) return false;
  if (named.some((w) => count(w) <= Math.max(3, common.pages / 100))) return true;
  const says = new Set([...steps(url).flatMap(terms), ...name]);
  return [...asked].filter((w) => says.has(w)).length >= asked.size * 0.6;
}
