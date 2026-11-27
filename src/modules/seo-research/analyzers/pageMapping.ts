import type { SearchIntent } from '../types';
import { normalizeKeyword } from '../utils/keywordNormalizer';
import { classifyByRules } from './intent';
import { STOPWORDS, clamp, contentTokens, coverage, jaccard, pageTopicTokens, round, stem, tokenize, topicTokens } from '../utils/text';

/** Minimal projection of a Module 1 page that mapping needs. */
export interface PageForMapping {
  id: string;
  url: string;
  title: string | null;
  h1: string[];
  headings: string[]; // h2-h6 text
  bodyText: string;
  wordCount: number;
  httpStatus: number;
  extractionStatus: 'good' | 'thin' | 'failed';
  auditScore?: number | null;
  /** audit check ids that failed/warned, used to phrase recommendations */
  auditIssues?: string[];
}

export interface PageIndexEntry {
  page: PageForMapping;
  title: Set<string>;
  h1: Set<string>;
  headings: Set<string>;
  url: Set<string>;
  body: Set<string>;
  /** union of every field's terms */
  all: Set<string>;
  /** topic terms of the page's own subject (H1, else title); used to tell near-duplicate pages from parent/child pages */
  topic: string[];
  /** what kind of page this looks like, from its title/H1/URL wording (heuristic) */
  intent: SearchIntent;
  normTitle: string;
  normH1: string[];
}

export interface MatchBreakdown {
  total: number; // 0-1
  title: number;
  h1: number;
  url: number;
  headings: number;
  body: number;
  exactPhraseInTitleOrH1: boolean;
}

const W = { title: 0.3, h1: 0.25, url: 0.15, headings: 0.15, body: 0.15 } as const;

export function buildPageIndex(pages: PageForMapping[]): PageIndexEntry[] {
  return pages
    .filter((p) => p.httpStatus < 400 && p.extractionStatus !== 'failed')
    .map((p) => {
      const slug = (() => {
        try {
          return decodeURIComponent(new URL(p.url).pathname).replace(/[-_/.]+/g, ' ');
        } catch {
          return '';
        }
      })();
      const title = new Set(contentTokens(p.title ?? ''));
      const h1 = new Set(p.h1.flatMap((t) => contentTokens(t)));
      const headings = new Set(p.headings.flatMap((t) => contentTokens(t)));
      const url = new Set(contentTokens(slug));
      const body = new Set(contentTokens(p.bodyText));
      return {
        page: p,
        title,
        h1,
        headings,
        url,
        body,
        all: new Set([...title, ...h1, ...headings, ...url, ...body]),
        topic: pageTopicTokens(p.h1[0] ?? p.title ?? ''),
        intent: classifyByRules(`${p.title ?? ''} ${p.h1[0] ?? ''} ${slug}`).intent,
        normTitle: normalizeKeyword(p.title ?? ''),
        normH1: p.h1.map(normalizeKeyword),
      };
    });
}

/**
 * How strongly a page targets a keyword, 0-1. Field-weighted *topic-term coverage* (title 30%, H1 25%, URL 15%,
 * H2+ 15%, body 15%) plus a small bonus when the exact phrase is in the title/H1, then scaled by the square of the share of the
 * keyword's terms found *anywhere* on the page, so a page that never mentions "flat feet" cannot match "running shoes
 * for flat feet" just because it matches "running shoes". A relevance heuristic over page text, not a ranking
 * prediction, and not a claim that the page ranks for the keyword.
 */
export function matchKeyword(normalizedKeyword: string, entry: PageIndexEntry): MatchBreakdown {
  const terms = topicTokens(normalizedKeyword).filter((t) => !STOPWORDS.has(t));
  if (terms.length === 0) return { total: 0, title: 0, h1: 0, url: 0, headings: 0, body: 0, exactPhraseInTitleOrH1: false };
  const title = coverage(terms, entry.title);
  const h1 = coverage(terms, entry.h1);
  const url = coverage(terms, entry.url);
  const headings = coverage(terms, new Set([...entry.headings, ...entry.h1]));
  const body = coverage(terms, entry.body);
  const exact = entry.normTitle.includes(normalizedKeyword) || entry.normH1.some((h) => h.includes(normalizedKeyword));
  const raw = W.title * title + W.h1 * h1 + W.url * url + W.headings * headings + W.body * body;
  const anywhere = coverage(terms, entry.all);
  return { total: round(clamp((raw + (exact ? 0.1 : 0)) * anywhere ** 2), 3), title, h1, url, headings, body, exactPhraseInTitleOrH1: exact };
}

export interface KeywordMatch {
  best: { pageId: string; breakdown: MatchBreakdown } | null;
  /** every page scoring at least `minScore`, best first */
  candidates: { pageId: string; breakdown: MatchBreakdown }[];
}

export function matchAll(normalizedKeyword: string, index: PageIndexEntry[], minScore: number): KeywordMatch {
  const kwTopic = pageTopicTokens(normalizedKeyword);
  const scored = index.map((e) => ({ pageId: e.page.id, breakdown: matchKeyword(normalizedKeyword, e), specificity: jaccard(kwTopic, e.topic), urlLength: e.page.url.length }));
  // Ties (very common for generic keywords: many pages mention "running shoes") go to the page whose own topic is
  // closest to the keyword, then the shorter URL, then the id, so the choice never depends on database ordering.
  scored.sort((a, b) => Math.round(b.breakdown.total * 100) - Math.round(a.breakdown.total * 100) || b.specificity - a.specificity || a.urlLength - b.urlLength || a.pageId.localeCompare(b.pageId));
  const candidates = scored.filter((s) => s.breakdown.total >= minScore).map(({ pageId, breakdown }) => ({ pageId, breakdown }));
  return { best: candidates[0] ?? null, candidates };
}



/** SERP subtopics (stemmed terms/bigrams) that the page never mentions. */
export function missingSubtopics(topics: { term: string; count: number }[], entry: PageIndexEntry, limit = 6): string[] {
  const out: string[] = [];
  for (const { term } of topics) {
    const parts = tokenize(term).map(stem);
    const present = parts.every((p) => entry.body.has(p) || entry.title.has(p) || entry.headings.has(p));
    if (!present) out.push(term);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Share (0-1) of a question's *distinguishing* terms found in the page body. The keyword's own terms are excluded: every
 * question about "trail running shoes" mentions those words, so counting them would make any on-topic page look as if
 * it answered every question. A question made only of the keyword's terms counts as answered.
 */
export function questionCoverage(question: string, entry: PageIndexEntry, keyword = ''): number {
  const own = new Set(contentTokens(keyword));
  const skip = new Set(['what', 'how', 'why', 'when', 'where', 'who', 'which', 'do', 'doe']);
  const terms = contentTokens(question).filter((t) => !skip.has(t) && !own.has(t));
  return terms.length === 0 ? 1 : coverage(terms, entry.body);
}
