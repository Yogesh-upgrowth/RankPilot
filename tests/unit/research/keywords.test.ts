import { describe, expect, it } from 'vitest';
import { classifyResultFormat, commonTopics, analyzeSerp } from '../../../src/modules/seo-research/analyzers/serpAnalyzer';
import { detectBrand, extractSiteKeywordCandidates } from '../../../src/modules/seo-research/analyzers/siteKeywords';
import type { PageForMapping } from '../../../src/modules/seo-research/analyzers/pageMapping';
import type { SerpResearchResult } from '../../../src/modules/seo-research/types';
import { dedupeKeywords, isUsableKeyword, normalizeKeyword } from '../../../src/modules/seo-research/utils/keywordNormalizer';
import { normalizeDomain, topicTokens } from '../../../src/modules/seo-research/utils/text';

describe('keyword normalization', () => {
  it.each([
    ['  Best   Running   Shoes  ', 'best running shoes'],
    ['BEST RUNNING SHOES', 'best running shoes'],
    ['What are running shoes?', 'what are running shoes'],
    ['running shoes!!!', 'running shoes'],
    ['"running shoes"', 'running shoes'],
    ['running\tshoes\nfor   kids', 'running shoes for kids'],
    ['“best” running shoes', 'best running shoes'],
    ['men’s running shoes', "men's running shoes"],
    ['e–bike deals', 'e-bike deals'],
  ])('%s -> %s', (raw, expected) => expect(normalizeKeyword(raw)).toBe(expected));

  it('keeps meaningful symbols and unicode letters', () => {
    expect(normalizeKeyword('C++ vs C#')).toBe('c++ vs c#');
    expect(normalizeKeyword('node.js tutorial')).toBe('node.js tutorial');
    expect(normalizeKeyword('Q&A sites')).toBe('q&a sites');
    expect(normalizeKeyword('zapatillas para correr niño')).toBe('zapatillas para correr niño');
  });

  it('never drops or reorders words', () => {
    expect(normalizeKeyword('shoes for running').split(' ')).toEqual(['shoes', 'for', 'running']);
    expect(normalizeKeyword('The Best of the Best')).toBe('the best of the best'); // stopwords stay
    expect(normalizeKeyword('shoes for running')).not.toBe(normalizeKeyword('running shoes'));
  });

  it('is idempotent', () => {
    const once = normalizeKeyword('  Men’s   TRAIL running Shoes!! ');
    expect(normalizeKeyword(once)).toBe(once);
  });

  it('drops trademark/copyright symbols instead of letting NFKC turn them into letters', () => {
    expect(normalizeKeyword('Python™ tutorial')).toBe('python tutorial');
    expect(normalizeKeyword('Acme® shoes © 2026')).toBe('acme shoes 2026');
  });

  it('rejects unusable keywords', () => {
    expect(isUsableKeyword('')).toBe(false);
    expect(isUsableKeyword('a')).toBe(false);
    expect(isUsableKeyword('!!!')).toBe(false);
    expect(isUsableKeyword('x'.repeat(200))).toBe(false);
    expect(isUsableKeyword('running shoes')).toBe(true);
  });

  it('detects duplicates by normalized form and keeps provenance', () => {
    const items = [
      { keyword: 'Best Running Shoes', source: 'user' },
      { keyword: 'best  running shoes!', source: 'mock' },
      { keyword: 'trail running shoes', source: 'mock' },
      { keyword: '???', source: 'mock' },
    ];
    const out = dedupeKeywords(items);
    expect(out.map((o) => o.normalized)).toEqual(['best running shoes', 'trail running shoes']);
    expect(out[0].all.map((a) => a.source)).toEqual(['user', 'mock']);
  });
});

describe('text helpers', () => {
  it('topic tokens drop stopwords and search modifiers and stem plurals', () => {
    expect(topicTokens('best running shoes for beginners')).toEqual(topicTokens('running shoe'));
  });
  it('normalizes domains', () => {
    expect(normalizeDomain('https://www.Competitor-One.com/path?x=1')).toBe('competitor-one.com');
    expect(normalizeDomain('competitor.com')).toBe('competitor.com');
    expect(normalizeDomain('not a domain')).toBeNull();
    expect(normalizeDomain('localhost')).toBeNull();
  });
});

const page = (over: Partial<PageForMapping>): PageForMapping => ({ id: 'p', url: 'https://x.test/', title: null, h1: [], headings: [], bodyText: '', wordCount: 0, httpStatus: 200, extractionStatus: 'good', ...over });

describe('site keyword extraction', () => {
  const pages = [
    page({ id: '1', title: 'Best Running Shoes 2026 | Run Fast Store', h1: ['Best Running Shoes'], headings: ['Shop by type', 'Why runners choose us'] }),
    page({ id: '2', title: 'Trail Running Shoes | Run Fast Store', h1: ['Trail Running Shoes'], headings: ['Grip and lugs'] }),
    page({ id: '3', title: 'About Us | Run Fast Store', h1: ['About Run Fast Store'] }),
    page({ id: '4', title: 'Old Winter Boots Sale | Run Fast Store', h1: ['Old Winter Boots'], httpStatus: 404 }),
    page({ id: '5', title: 'JS App', extractionStatus: 'failed', h1: ['Some App Heading'] }),
  ];
  it('detects the brand as the title segment repeated across pages', () => {
    expect(detectBrand(pages)).toBe('run fast store');
  });
  it('uses titles and H1s only (never H2 sections), skips brand/boilerplate/failed pages', () => {
    const kws = extractSiteKeywordCandidates(pages).map((c) => c.keyword);
    expect(kws).toContain('best running shoes 2026');
    expect(kws).toContain('trail running shoes');
    expect(kws).not.toContain('shop by type');
    expect(kws).not.toContain('grip and lugs');
    expect(kws.some((k) => k.includes('run fast store'))).toBe(false);
    expect(kws).not.toContain('about us');
    const labels = extractSiteKeywordCandidates([page({ id: 'a', title: 'About Python™ | Brand' }), page({ id: 'b', title: 'Our Community | Brand', h1: ['Our Community'] }), page({ id: 'c', title: 'Python Downloads | Brand' })]).map((c) => c.keyword);
    expect(labels).toEqual(['python downloads']); // "about ..." / "our ..." are page-type labels, not search targets
    expect(kws).not.toContain('some app heading');
    expect(kws).not.toContain('old winter boots'); // 404 page
  });
});

const serp = (over: Partial<SerpResearchResult> = {}): SerpResearchResult => ({
  keyword: 'best running shoes',
  searchEngine: 'google',
  country: 'US',
  language: 'en',
  location: null,
  results: [],
  featuredSnippet: null,
  relatedQuestions: [],
  relatedSearches: [],
  serpFeatures: [],
  source: 'mock',
  retrievedAt: new Date().toISOString(),
  ...over,
});
const r = (position: number, title: string, url: string, domain: string, snippet: string | null = null) => ({ position, title, url, domain, snippet, type: 'organic' as const });

describe('SERP analysis', () => {
  it('classifies result formats from wording/URL/host', () => {
    expect(classifyResultFormat('Best Running Shoes of 2026', 'https://a.test/best-running-shoes', null)).toBe('listicle_review');
    expect(classifyResultFormat('Running Shoes', 'https://a.test/shop/running-shoes', 'Add to cart')).toBe('product_category');
    expect(classifyResultFormat('How to choose running shoes', 'https://a.test/blog/x', null)).toBe('guide');
    expect(classifyResultFormat('anything', 'https://www.reddit.com/r/running', null)).toBe('forum_ugc');
    expect(classifyResultFormat('anything', 'https://www.youtube.com/watch?v=1', null)).toBe('video');
    expect(classifyResultFormat('Acme Inc', 'https://a.test/', null)).toBe('other');
  });

  it('finds topics repeated across results, excluding the query terms', () => {
    const s = serp({
      keyword: 'running shoes',
      results: [
        r(1, 'Running shoes: cushioning and arch support guide', 'https://a.test/1', 'a.test', 'Learn about arch support'),
        r(2, 'Arch support in running shoes', 'https://b.test/2', 'b.test'),
        r(3, 'Waterproof running shoes', 'https://c.test/3', 'c.test'),
      ],
    });
    const terms = commonTopics(s).map((t) => t.term);
    expect(terms.some((t) => t.includes('arch'))).toBe(true);
    expect(terms).not.toContain('running');
    expect(terms).not.toContain('shoe');
  });

  it('summarises dominant intent, formats, domains and questions', () => {
    const s = serp({
      results: [r(1, 'Best Running Shoes 2026', 'https://a.test/best', 'a.test'), r(2, 'Top 10 running shoes reviewed', 'https://b.test/top', 'b.test'), r(3, 'Running shoes compared', 'https://c.test/vs', 'c.test'), r(4, 'Buy running shoes', 'https://a.test/shop', 'a.test')],
      relatedQuestions: ['What are the best running shoes?', 'What are the best running shoes?'],
    });
    const a = analyzeSerp(s);
    expect(a.dominantIntent.intent).toBe('commercial');
    expect(a.contentFormats.listicle_review).toBeGreaterThanOrEqual(3);
    expect(a.domains[0]).toMatchObject({ domain: 'a.test', count: 2, bestPosition: 1 });
    expect(a.questions).toEqual(['What are the best running shoes?']);
  });
});
