import type { CompetitorAnalysisResult, CompetitorKeyword, CompetitorRankingPage, SerpResearchResult } from '../types';
import { normalizeKeyword } from '../utils/keywordNormalizer';
import { hostOf } from '../utils/text';
import { classifyResultFormat, termCounts } from './serpAnalyzer';

export interface FetchedCompetitorPage {
  url: string;
  title: string | null;
  headings: string[];
  wordCount: number | null;
}

export const domainMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export interface CompetitorInput {
  domain: string;
  serps: SerpResearchResult[];
  providerKeywords: CompetitorKeyword[];
  /** normalized research keywords the site has no sufficiently matching page for */
  unmappedKeywords: Set<string>;
  researchKeywords: Set<string>;
  fetchedPages?: Map<string, FetchedCompetitorPage>;
  providerFailed?: string | null;
}

/**
 * Per-competitor analysis from SERP appearances (our own searches), provider ranked-keyword data and, optionally,
 * fetched competitor pages. Authority, backlinks and traffic are deliberately not computed: no source for them is
 * configured and they must not be inferred.
 */
export function analyzeCompetitor(i: CompetitorInput): CompetitorAnalysisResult {
  const pages: CompetitorRankingPage[] = [];
  const seen = new Set<string>();
  let serpAppearances = 0;
  for (const s of i.serps) {
    for (const r of s.results) {
      const host = r.domain || hostOf(r.url) || '';
      if (!domainMatches(host, i.domain)) continue;
      serpAppearances += 1;
      const key = `${normalizeKeyword(s.keyword)}|${r.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fetched = i.fetchedPages?.get(r.url);
      pages.push({ keyword: s.keyword, url: r.url, title: r.title, position: r.position, source: s.source, headings: fetched?.headings, wordCount: fetched?.wordCount ?? null });
    }
  }
  for (const k of i.providerKeywords) {
    if (!k.url) continue;
    const key = `${normalizeKeyword(k.keyword)}|${k.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pages.push({ keyword: k.keyword, url: k.url, title: null, position: k.position, source: k.source });
  }
  const keywordsRanking = [...new Set([...pages.map((p) => normalizeKeyword(p.keyword)), ...i.providerKeywords.map((k) => normalizeKeyword(k.keyword))])];
  const texts = [
    ...pages.map((p) => `${p.title ?? ''}. ${(p.headings ?? []).join('. ')}`),
    ...i.serps.flatMap((s) => s.results.filter((r) => domainMatches(r.domain || hostOf(r.url) || '', i.domain)).map((r) => `${r.title}. ${r.snippet ?? ''}`)),
  ];
  const formats: Record<string, number> = {};
  for (const s of i.serps) for (const r of s.results) if (domainMatches(r.domain || hostOf(r.url) || '', i.domain)) {
    const f = classifyResultFormat(r.title, r.url, r.snippet);
    formats[f] = (formats[f] ?? 0) + 1;
  }
  const metricsAvailable = i.providerKeywords.some((k) => k.searchVolume !== null || k.position !== null);
  const note =
    i.providerFailed
      ? `Competitor keyword provider failed (${i.providerFailed}); only SERP appearances are available.`
      : i.providerKeywords.length === 0 && serpAppearances === 0
        ? 'No ranking data found for this competitor in the checked SERPs or provider data. This does not mean it has no rankings.'
        : null;
  return {
    domain: i.domain,
    rankingPages: pages,
    keywordsRanking,
    keywordOverlap: keywordsRanking.filter((k) => i.researchKeywords.has(k)),
    uniqueKeywordOpportunities: keywordsRanking.filter((k) => i.unmappedKeywords.has(k)),
    contentTopics: termCounts(texts, new Set(), 2, 12),
    contentFormats: formats,
    providerData: { keywordsFromProvider: i.providerKeywords.length, serpAppearances, metricsAvailable },
    note,
    lastUpdated: new Date().toISOString(),
  };
}

export interface ComparisonRow {
  keyword: string;
  site: { status: 'page_found' | 'not_found'; url: string | null; pageId: string | null; matchScore: number | null };
  competitors: Record<string, { status: 'ranking' | 'not_in_checked_serp' | 'not_checked'; position: number | null; url: string | null; source: string | null }>;
}

/**
 * Keyword x (site, competitors) table. A competitor cell is only "not_in_checked_serp" when we actually fetched that
 * keyword's SERP; otherwise "not_checked". Absence from a top-N SERP is not proof the competitor does not rank.
 */
export function buildComparison(args: {
  keywords: { keyword: string; normalized: string; bestPage: { pageId: string; url: string; score: number } | null }[];
  competitors: CompetitorAnalysisResult[];
  checkedSerpKeywords: Set<string>;
  limit?: number;
}): ComparisonRow[] {
  return args.keywords.slice(0, args.limit ?? 200).map((k) => {
    const row: ComparisonRow = {
      keyword: k.keyword,
      site: k.bestPage ? { status: 'page_found', url: k.bestPage.url, pageId: k.bestPage.pageId, matchScore: k.bestPage.score } : { status: 'not_found', url: null, pageId: null, matchScore: null },
      competitors: {},
    };
    for (const c of args.competitors) {
      const hit = c.rankingPages.filter((p) => normalizeKeyword(p.keyword) === k.normalized).sort((a, b) => (a.position ?? 999) - (b.position ?? 999))[0];
      if (hit) row.competitors[c.domain] = { status: 'ranking', position: hit.position, url: hit.url, source: hit.source };
      else if (args.checkedSerpKeywords.has(k.normalized)) row.competitors[c.domain] = { status: 'not_in_checked_serp', position: null, url: null, source: null };
      else row.competitors[c.domain] = { status: 'not_checked', position: null, url: null, source: null };
    }
    return row;
  });
}
