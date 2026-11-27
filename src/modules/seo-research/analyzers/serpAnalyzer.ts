import type { SerpAnalysis, SerpResearchResult } from '../types';
import { normalizeKeyword } from '../utils/keywordNormalizer';
import { STOPWORDS, contentTokens, hostOf, stem, tokenize } from '../utils/text';
import { classifyBySerp, classifyByRules, combineIntent, type RuleContext } from './intent';

export type ResultFormat = 'listicle_review' | 'product_category' | 'guide' | 'forum_ugc' | 'video' | 'other';

const FORUM = /(^|\.)(reddit|quora|stackexchange|stackoverflow|medium)\.com$|forum|community/;
const VIDEO = /(^|\.)(youtube|vimeo|tiktok)\.com$/;

/** Classifies one ranking result by its title/URL/snippet wording. Heuristic; formats are labels, not facts about quality. */
export function classifyResultFormat(title: string, url: string, snippet: string | null): ResultFormat {
  const host = hostOf(url) ?? '';
  if (VIDEO.test(host)) return 'video';
  if (FORUM.test(host)) return 'forum_ugc';
  const t = normalizeKeyword(title);
  const path = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const s = normalizeKeyword(snippet ?? '');
  if (/\b(best|top \d*|reviews?|compared|comparison|vs|versus|ranked|alternatives)\b/.test(t) || /\/(best|reviews?|compare|top)/.test(path)) return 'listicle_review';
  if (/\b(buy|shop|sale|free shipping|add to cart|in stock|price)\b/.test(t) || /\/(shop|product|products|collections?|store|category|c)\b/.test(path) || /\b(add to cart|in stock|free shipping)\b/.test(s)) return 'product_category';
  if (/\b(guide|how to|what is|what are|why|tutorial|tips|explained|beginners?)\b/.test(t) || /\/(guide|blog|learn|how-to|articles?|resources?)\b/.test(path)) return 'guide';
  return 'other';
}

/** Counts terms (stemmed unigrams + bigrams) by how many *documents* mention them; terms in `exclude` are skipped. */
export function termCounts(docs: string[], exclude: Set<string>, minDocs = 2, limit = 15): { term: string; count: number }[] {
  const perDoc: Set<string>[] = [];
  for (const text of docs) {
    const toks = tokenize(text).filter((t) => t.length > 2);
    const terms = new Set<string>();
    for (let i = 0; i < toks.length; i += 1) {
      const a = toks[i];
      if (!STOPWORDS.has(a) && !exclude.has(stem(a))) terms.add(stem(a));
      const b = toks[i + 1];
      if (b && !STOPWORDS.has(a) && !STOPWORDS.has(b) && !(exclude.has(stem(a)) && exclude.has(stem(b)))) terms.add(`${stem(a)} ${stem(b)}`);
    }
    perDoc.push(terms);
  }
  const counts = new Map<string, number>();
  for (const d of perDoc) for (const t of d) counts.set(t, (counts.get(t) ?? 0) + 1);
  const all = [...counts.entries()].filter(([, c]) => c >= minDocs);
  // prefer bigrams over their component unigrams when they occur equally often
  const bigrams = all.filter(([t]) => t.includes(' '));
  const covered = new Set(bigrams.flatMap(([t, c]) => t.split(' ').map((w) => `${w}|${c}`)));
  return all
    .filter(([t, c]) => t.includes(' ') || !covered.has(`${t}|${c}`))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }));
}

/** Topical terms shared by several results; terms already in the query are excluded. */
export function commonTopics(serp: SerpResearchResult, minResults = 2, limit = 15): { term: string; count: number }[] {
  const docs = [...serp.results.map((r) => `${r.title}. ${r.snippet ?? ''}`), ...serp.relatedQuestions, ...serp.relatedSearches];
  return termCounts(docs, new Set(contentTokens(serp.keyword)), minResults, limit);
}

export function analyzeSerp(serp: SerpResearchResult, ctx: RuleContext = {}): SerpAnalysis {
  const contentFormats: Record<string, number> = {};
  const domains = new Map<string, { domain: string; count: number; bestPosition: number }>();
  for (const r of serp.results) {
    const f = classifyResultFormat(r.title, r.url, r.snippet);
    contentFormats[f] = (contentFormats[f] ?? 0) + 1;
    const d = domains.get(r.domain) ?? { domain: r.domain, count: 0, bestPosition: r.position };
    d.count += 1;
    d.bestPosition = Math.min(d.bestPosition, r.position);
    domains.set(r.domain, d);
  }
  const dominantIntent = combineIntent(classifyByRules(serp.keyword, ctx), classifyBySerp(serp, ctx));
  return {
    keyword: serp.keyword,
    dominantIntent,
    contentFormats,
    commonTopics: commonTopics(serp),
    questions: [...new Set(serp.relatedQuestions)],
    domains: [...domains.values()].sort((a, b) => a.bestPosition - b.bestPosition),
    serpFeatures: serp.serpFeatures,
  };
}
