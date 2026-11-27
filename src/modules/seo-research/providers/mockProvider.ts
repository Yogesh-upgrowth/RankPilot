import type { CompetitorKeyword, CompetitorResearchRequest, KeywordMetricResult, KeywordResearchRequest, KeywordSuggestion, SerpResearchRequest, SerpResearchResult, SerpResult } from '../types';
import { hashKey, normalizeKeyword } from '../utils/keywordNormalizer';
import { round } from '../utils/text';
import type { CompetitorProvider, KeywordProvider, OwnedSiteProvider, OwnedSiteQuery, SerpProvider } from './interfaces';

/**
 * DEVELOPMENT / TEST DATA ONLY. Everything returned here is synthetic and deterministic (derived from a hash of the
 * input) and is always labelled `source: "mock"`. It must never be presented as real search data.
 * About 1 in 9 keywords deliberately returns *no* metrics so downstream code is exercised against missing data.
 */
export interface MockOptions {
  /** Domains that may appear in mock SERPs (target site + competitors). */
  domains?: string[];
  seeds?: string[];
}

const h = (...parts: string[]) => Number.parseInt(hashKey(...parts).slice(0, 8), 16);
const slug = (s: string) =>
  normalizeKeyword(s)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const SUGGESTION_TEMPLATES: { t: (s: string) => string; kind: KeywordSuggestion['kind'] }[] = [
  { t: (s) => `best ${s}`, kind: 'related' },
  { t: (s) => `${s} for beginners`, kind: 'long_tail' },
  { t: (s) => `how to choose ${s}`, kind: 'question' },
  { t: (s) => `what is ${s}`, kind: 'question' },
  { t: (s) => `buy ${s} online`, kind: 'related' },
  { t: (s) => `cheap ${s}`, kind: 'related' },
  { t: (s) => `${s} near me`, kind: 'related' },
  { t: (s) => `${s} reviews`, kind: 'related' },
  { t: (s) => `lightweight ${s}`, kind: 'long_tail' },
  { t: (s) => `${s} buying guide`, kind: 'long_tail' },
];

const MOCK_POOL = [
  'mock-publisher.example',
  'mock-store.example',
  'mock-reviews.example',
  'mock-wiki.example',
  'mock-blog.example',
  'mock-forum.example',
  'mock-news.example',
  'mock-guides.example',
];

export function mockMetrics(keyword: string): KeywordMetricResult {
  const n = normalizeKeyword(keyword);
  const empty: KeywordMetricResult = { keyword, searchVolume: null, keywordDifficulty: null, cpc: null, competition: null, trend: [], source: null, retrievedAt: null };
  if (h(n, 'gap') % 9 === 0) return empty;
  const words = n.split(' ').length;
  const volume = Math.max(10, Math.round((200 + (h(n, 'vol') % 30000)) / words ** 1.4 / 10) * 10);
  return {
    keyword,
    searchVolume: volume,
    keywordDifficulty: h(n, 'kd') % 91,
    cpc: round((h(n, 'cpc') % 500) / 100),
    competition: round((h(n, 'comp') % 100) / 100),
    trend: Array.from({ length: 12 }, (_, i) => Math.round(volume * (0.8 + (h(n, 'tr', String(i)) % 40) / 100))),
    source: 'mock',
    retrievedAt: new Date().toISOString(),
  };
}

export class MockKeywordProvider implements KeywordProvider {
  readonly name = 'mock' as const;
  readonly cacheable = false;
  readonly costPerRequestUsd = 0;

  async getKeywordSuggestions(req: KeywordResearchRequest): Promise<KeywordSuggestion[]> {
    const out: KeywordSuggestion[] = [];
    for (const seed of req.seeds) {
      for (const { t, kind } of SUGGESTION_TEMPLATES) out.push({ keyword: t(seed), source: 'mock', seed, kind });
    }
    return out.slice(0, req.limit);
  }

  async getKeywordMetrics(keywords: string[]): Promise<KeywordMetricResult[]> {
    return keywords.map((keyword) => mockMetrics(keyword));
  }
}

export class MockSerpProvider implements SerpProvider {
  readonly name = 'mock' as const;
  readonly cacheable = false;
  readonly costPerRequestUsd = 0;
  constructor(private readonly opts: MockOptions = {}) {}

  async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
    const kw = normalizeKeyword(req.keyword);
    const configured = (this.opts.domains ?? []).filter((d) => h(kw, d) % 3 !== 0); // a configured domain appears in ~2/3 of SERPs
    const domains = [...configured, ...MOCK_POOL].slice(0, Math.max(3, Math.min(req.depth, 10)));
    domains.sort((a, b) => h(kw, a) - h(kw, b));
    const formats = [
      (k: string) => ({ title: `Best ${k} - Top Picks Compared`, path: `best-${slug(k)}`, snippet: `We compared the top options for ${k}, with pros, cons and prices.` }),
      (k: string) => ({ title: `${k}: The Complete Guide`, path: `guide/${slug(k)}`, snippet: `Everything to know about ${k}: how to choose, common mistakes and FAQs.` }),
      (k: string) => ({ title: `Buy ${k} | Free Shipping`, path: `shop/${slug(k)}`, snippet: `Shop ${k}. In stock and ready to ship.` }),
      (k: string) => ({ title: `${k} Reviews and Ratings`, path: `reviews/${slug(k)}`, snippet: `Real user reviews and ratings for ${k}.` }),
    ];
    const results: SerpResult[] = domains.map((domain, i) => {
      const f = formats[h(kw, domain, 'fmt') % formats.length](kw);
      return { position: i + 1, title: f.title, url: `https://${domain}/${f.path}`, domain, snippet: f.snippet, type: 'organic' };
    });
    return {
      keyword: req.keyword,
      searchEngine: 'google',
      country: req.target.country,
      language: req.target.language,
      location: req.target.location ?? null,
      results,
      featuredSnippet: h(kw, 'fs') % 4 === 0 ? { url: results[0].url, title: results[0].title, text: results[0].snippet } : null,
      // synthetic questions; skipped for keywords that are already questions/superlatives so mock output stays readable
      relatedQuestions: /^(what|how|why|are|is|can|does|should)\b|\bbest\b/.test(kw) ? [] : [`What is the best ${kw}?`, `How do I choose ${kw}?`, `Are ${kw} worth it?`].slice(0, 1 + (h(kw, 'paa') % 3)),
      relatedSearches: [`${kw} for beginners`, `${kw} price`, `${kw} reviews`],
      serpFeatures: ['organic', ...(h(kw, 'pa') % 2 === 0 ? ['people_also_ask'] : []), ...(h(kw, 'fs') % 4 === 0 ? ['featured_snippet'] : [])],
      source: 'mock',
      retrievedAt: new Date().toISOString(),
    };
  }
}

export class MockCompetitorProvider implements CompetitorProvider {
  readonly name = 'mock' as const;
  readonly cacheable = false;
  readonly costPerRequestUsd = 0;
  constructor(private readonly opts: MockOptions = {}) {}

  async getCompetitorKeywords(req: CompetitorResearchRequest): Promise<CompetitorKeyword[]> {
    const base = (this.opts.seeds ?? []).flatMap((s) => [s, ...SUGGESTION_TEMPLATES.map(({ t }) => t(s))]);
    const picked = base.filter((k) => h(req.domain, normalizeKeyword(k)) % 2 === 0).slice(0, req.limit);
    return picked.map((keyword) => ({
      domain: req.domain,
      keyword,
      position: 1 + (h(req.domain, keyword, 'pos') % 30),
      url: `https://${req.domain}/${slug(keyword)}`,
      searchVolume: mockMetrics(keyword).searchVolume,
      source: 'mock' as const,
      retrievedAt: new Date().toISOString(),
    }));
  }
}

/** Deterministic stand-in for Search Console; returns exactly the queries it was given. */
export class MockOwnedSiteProvider implements OwnedSiteProvider {
  readonly name = 'mock' as const;
  readonly cacheable = false;
  readonly costPerRequestUsd = 0;
  constructor(private readonly queries: OwnedSiteQuery[] = []) {}
  async getOwnedSiteQueries(req: { limit: number }): Promise<OwnedSiteQuery[]> {
    return this.queries.slice(0, req.limit);
  }
}
