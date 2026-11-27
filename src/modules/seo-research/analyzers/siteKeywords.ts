import { isUsableKeyword, normalizeKeyword } from '../utils/keywordNormalizer';
import { STOPWORDS, tokenize, topicTokens } from '../utils/text';
import type { PageForMapping } from './pageMapping';

// Page-type labels, not search targets: "about python", "our community", "contact us" ...
const PAGE_TYPE_PREFIX = /^(about|contact|welcome to|our|meet the|meet our|get in touch|read our|view our|learn about)\b/;
const BOILERPLATE = /^(home|homepage|welcome|welcome to .*|contact( us)?|about( us)?|privacy( policy)?|terms( (of (use|service)|and conditions))?|cookie( policy)?|login|log in|sign in|sign up|register|cart|checkout|my account|404|not found|page not found|sitemap|menu|search)$/;

const TITLE_SPLIT = /\s+[|\u2013\u2014\u2022:-]\s+|\s*\|\s*/;
const segments = (title: string) => title.split(TITLE_SPLIT).map((t) => normalizeKeyword(t)).filter(Boolean);

/** First segment of a title, dropping the trailing "| Brand" / "- Brand" part. */
export function titleHead(title: string): string {
  return title.split(TITLE_SPLIT)[0]?.trim() ?? title.trim();
}

/**
 * Brand = the title segment ("| Brand", "- Brand") repeated across >= 2 pages. Heuristic: a single-page site has no
 * repeated segment, so no brand is detected (the domain label is still used by the caller).
 */
export function detectBrand(pages: PageForMapping[]): string | null {
  const counts = new Map<string, number>();
  for (const p of pages) {
    if (!p.title) continue;
    for (const seg of new Set(segments(p.title))) if (tokenize(seg).length <= 6) counts.set(seg, (counts.get(seg) ?? 0) + 1);
  }
  const best = [...counts.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0];
  return best ? best[0] : null;
}

function candidate(text: string | null | undefined, minWords: number, maxWords: number, brand: string | null): string | null {
  if (!text) return null;
  const n = normalizeKeyword(text);
  const words = tokenize(n);
  if (words.length < minWords || words.length > maxWords) return null;
  if (BOILERPLATE.test(n) || PAGE_TYPE_PREFIX.test(n) || !isUsableKeyword(n)) return null;
  if (words.every((w) => STOPWORDS.has(w))) return null;
  if (brand && (n === brand || n.includes(brand))) return null; // brand terms are navigational, not content targets
  return n;
}

/**
 * Keyword candidates from the site's own pages: the non-brand title segment and the H1 (page-level topics). H2s are
 * deliberately NOT used: they are subtopics of a page, not what the page targets. Candidates carry no metrics until a
 * provider supplies them and are labelled `site_content`.
 */
export function extractSiteKeywordCandidates(pages: PageForMapping[], brand: string | null = detectBrand(pages)): { keyword: string; pageId: string }[] {
  const out: { keyword: string; pageId: string }[] = [];
  for (const p of pages) {
    if (p.httpStatus >= 400 || p.extractionStatus === 'failed') continue;
    const seen = new Set<string>();
    const push = (k: string | null) => {
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push({ keyword: k, pageId: p.id });
      }
    };
    const head = p.title ? segments(p.title).find((seg) => seg !== brand) : null;
    push(candidate(head, 2, 7, brand));
    push(candidate(p.h1[0], 2, 7, brand));
  }
  return out;
}

/** Topic-token vocabulary of titles/H1/H2s across the site (what the business visibly talks about). */
export function siteVocabulary(pages: PageForMapping[]): Set<string> {
  const v = new Set<string>();
  for (const p of pages) {
    if (p.httpStatus >= 400 || p.extractionStatus === 'failed') continue;
    for (const t of [p.title ?? '', ...p.h1, ...p.headings.slice(0, 10)]) for (const tok of topicTokens(t)) if (tok.length > 2) v.add(tok);
  }
  return v;
}
