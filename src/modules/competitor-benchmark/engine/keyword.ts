import type { QueryMetrics } from '../../search-console/engine/opportunities';
import { isUsableKeyword, normalizeKeyword } from '../../seo-research/utils/keywordNormalizer';
import type { KeywordSource } from '../types';

const TITLE_SPLIT = /\s+[|–—•:-]\s+|\s*\|\s*/;
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu']);
/** Titles that name a kind of page, not a subject anyone searches for. */
const NOT_A_TARGET = /^(home|homepage|welcome|contact( us)?|about( us)?|blog|news|search|login|sign in|404|page not found|not found)$/;

/** The site's own name, as words: from the host ("homzrealtor.co.in" -> "homzrealtor") and og:site_name ("Homz Realtor"). */
export function brandTokens(host: string, siteName?: string | null): string[] {
  const labels = host.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  // the label before the public suffix: "example.co.in" -> example, "blog.example.com" -> example, "homz.realty" -> homz
  const n = labels.length;
  const twoPart = n >= 3 && SECOND_LEVEL.has(labels[n - 2]!) && labels[n - 1]!.length === 2;
  const main = (n === 1 ? labels[0] : twoPart ? labels[n - 3] : labels[n - 2]) ?? '';
  const out = new Set<string>();
  if (main.length >= 3) out.add(main.replace(/-/g, ''));
  for (const w of normalizeKeyword(siteName ?? '').split(' ')) if (w.length >= 3) out.add(w);
  if (siteName) {
    const joined = normalizeKeyword(siteName).replace(/[\s-]+/g, '');
    if (joined.length >= 3) out.add(joined);
  }
  return [...out];
}

/** True when a title segment or query is (or contains) the brand: "Homz Realtor", "homzrealtor reviews". */
export function isBranded(text: string, brand: string[]): boolean {
  const norm = normalizeKeyword(text);
  const joined = norm.replace(/[\s-]+/g, '');
  const words = new Set(norm.split(' '));
  return brand.some((b) => (b.length >= 4 && joined.includes(b)) || words.has(b));
}

function clean(segment: string): string | null {
  const k = normalizeKeyword(segment);
  if (!k || !isUsableKeyword(k, 10, 100) || NOT_A_TARGET.test(k)) return null;
  if (!/\p{L}/u.test(k)) return null;
  return k;
}

/** The title's subject without the brand segment: "2 BHK Flats in Baner, Pune | Homz Realtor" -> "2 bhk flats in baner pune". */
export function keywordFromText(text: string | null, brand: string[]): string | null {
  if (!text) return null;
  const segments = text.split(TITLE_SPLIT).map((s) => s.trim()).filter(Boolean);
  for (const s of segments) {
    if (isBranded(s, brand) && normalizeKeyword(s).split(' ').length <= 3) continue; // a segment that is the brand
    const k = clean(s);
    if (k) return k;
  }
  return null;
}

export interface KeywordChoice {
  keyword: string | null;
  source: KeywordSource | null;
  /** where it came from, in words */
  basis: string;
  alternatives: { keyword: string; source: KeywordSource; impressions?: number }[];
}

export interface KeywordInputs {
  userKeyword?: string | null;
  /** this page's Search Console queries; sorted by impressions here, so any order is fine */
  gscQueries?: QueryMetrics[] | null;
  gscDays?: number | null;
  title: string | null;
  h1: string | null;
  host: string;
  siteName?: string | null;
}

/**
 * The search to check for one page. Order: what the user typed; the page's top Search Console query by impressions
 * (branded and one-word queries skipped); the title without the brand; the H1. Never invents a keyword: with none of
 * these, keyword is null and the page is compared only with the URLs the user pasted.
 */
export function resolveKeyword(i: KeywordInputs): KeywordChoice {
  const brand = brandTokens(i.host, i.siteName);
  const alts: KeywordChoice['alternatives'] = [];
  const queries = [...(i.gscQueries ?? [])]
    .filter((q) => q.impressions > 0)
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
    .map((q) => ({ ...q, keyword: clean(q.query) }))
    .filter((q): q is QueryMetrics & { keyword: string } => !!q.keyword && q.keyword.split(' ').length >= 2 && !isBranded(q.keyword, brand));
  for (const q of queries.slice(0, 5)) alts.push({ keyword: q.keyword, source: 'search_console', impressions: q.impressions });
  const fromTitle = keywordFromText(i.title, brand);
  const fromH1 = keywordFromText(i.h1, brand);
  if (fromTitle) alts.push({ keyword: fromTitle, source: 'title' });
  if (fromH1) alts.push({ keyword: fromH1, source: 'h1' });

  const user = i.userKeyword ? normalizeKeyword(i.userKeyword) : '';
  let pick: { keyword: string; source: KeywordSource; basis: string } | null = null;
  if (user && isUsableKeyword(user, 12, 160)) pick = { keyword: user, source: 'user', basis: 'Entered by you.' };
  else if (queries[0]) {
    const q = queries[0];
    const period = i.gscDays ? ` in the last ${i.gscDays} days` : '';
    pick = { keyword: q.keyword, source: 'search_console', basis: `This page's top Search Console query: ${q.impressions.toLocaleString('en-US')} impressions${period}, average position ${q.position.toFixed(1)}.` };
  } else if (fromTitle) pick = { keyword: fromTitle, source: 'title', basis: `The page title without the site name ("${i.title?.trim()}"). No Search Console data for this page.` };
  else if (fromH1) pick = { keyword: fromH1, source: 'h1', basis: `The page's main heading (H1, "${i.h1?.trim()}"). The title gave no usable search.` };

  const seen = new Set(pick ? [pick.keyword] : []);
  const alternatives = alts.filter((a) => (seen.has(a.keyword) ? false : (seen.add(a.keyword), true))).slice(0, 6);
  if (!pick) return { keyword: null, source: null, basis: 'No keyword: none was entered, Search Console has no query for this page, and its title and H1 give none.', alternatives };
  return { ...pick, alternatives };
}
