import { CrawlProject, CrawledPage } from '../src/modules/scraper/models';

export interface SeedPage {
  path: string;
  title: string | null;
  h1?: string[];
  h2?: string[];
  body: string;
  status?: number;
  extractionStatus?: 'good' | 'thin' | 'failed';
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Inserts a Module 1 crawl project + pages straight into Mongo (no network), using Module 1's real schemas. */
export async function seedProject(domain: string, pages: SeedPage[]) {
  const project = await CrawlProject.create({
    name: domain,
    rootDomain: domain,
    rootUrl: `https://${domain}/`,
    inputType: 'domain',
    seedUrls: [],
    config: { maxPages: 100, followLinks: true },
    status: 'completed',
  });
  const ids: string[] = [];
  for (const p of pages) {
    const url = `https://${domain}${p.path}`;
    const items = [...(p.h1 ?? []).map((text, i) => ({ level: 1, text, order: i })), ...(p.h2 ?? []).map((text, i) => ({ level: 2, text, order: 10 + i }))];
    const doc = await CrawledPage.create({
      projectId: project._id,
      requestedUrl: url,
      normalizedUrl: url,
      finalUrl: url,
      httpStatus: p.status ?? 200,
      depth: 0,
      schemaVersion: '1.0',
      seo: { title: p.title, metaDescription: null },
      headings: { items, counts: {}, emptyCount: 0, duplicates: [], skippedLevels: [], startsWithH1: true },
      mainContent: { method: 'readability', text: p.body, wordCount: words(p.body) },
      pageContent: { text: p.body, wordCount: words(p.body) },
      images: [],
      links: { items: [], internalCount: 0, externalCount: 0, nofollowCount: 0, brokenCandidateCount: 0 },
      structuredData: {},
      technical: {},
      provider: 'fetch',
      extractionStatus: p.extractionStatus ?? 'good',
      qualityReasons: [],
      providerTrail: [],
      contentHash: `h-${url}`,
      textHash: `t-${url}`,
      titleKey: p.title?.toLowerCase() ?? null,
    });
    ids.push(String(doc._id));
  }
  return { projectId: String(project._id), pageIds: ids };
}

export const RUNNING_SITE: SeedPage[] = [
  {
    path: '/',
    title: 'Run Fast Store | Running Shoes and Gear',
    h1: ['Running Shoes for Every Runner'],
    h2: ['Shop by type', 'Why runners choose us'],
    body: 'Run Fast Store sells running shoes, socks and gear for every runner. Browse our running shoes by type, find lightweight options and get free shipping on orders.',
  },
  {
    path: '/running-shoes',
    title: 'Best Running Shoes 2026 | Run Fast Store',
    h1: ['Best Running Shoes'],
    h2: ['Lightweight running shoes', 'Cushioned running shoes', 'How we test'],
    body: 'Our best running shoes list covers lightweight running shoes, cushioned running shoes and everyday trainers. We test every pair of running shoes over many miles. Compare cushioning, weight, price and fit before you buy running shoes online.',
  },
  {
    path: '/trail-running-shoes',
    title: 'Trail Running Shoes | Run Fast Store',
    h1: ['Trail Running Shoes'],
    h2: ['Grip and lugs', 'Waterproof trail shoes'],
    body: 'Trail running shoes need grip, protection and durability. Our trail running shoes have aggressive lugs for mud and rock. Waterproof trail shoes keep your feet dry on wet trails.',
  },
  {
    path: '/blog/how-to-choose-running-shoes',
    title: 'How to Choose Running Shoes',
    h1: ['How to Choose Running Shoes'],
    h2: ['Know your foot type', 'Cushioning and drop', 'Getting the right fit'],
    body: 'Choosing running shoes starts with your foot type. Check cushioning, drop and fit. A good running shoe feels comfortable from the first run. Visit a store to try running shoes before you commit.',
  },
  {
    path: '/blog/running-shoes-guide',
    title: 'Running Shoes Guide',
    h1: ['Running Shoes Guide'],
    h2: ['Know your foot type', 'Choosing cushioning'],
    body: 'This running shoes guide explains how to choose running shoes by foot type and cushioning. Learn how to choose the best running shoes for your run and your budget.',
  },
  { path: '/about', title: 'About Us | Run Fast Store', h1: ['About Run Fast Store'], body: 'We are a small team of runners. We started Run Fast Store to help runners find gear.' },
  { path: '/old-page', title: 'Not Found', body: '', status: 404 },
  { path: '/js-app', title: 'App', body: '', extractionStatus: 'failed' },
];

// ------------------------------------------------------------------ fake providers for integration tests
import { MockCompetitorProvider, MockKeywordProvider, MockSerpProvider } from '../src/modules/seo-research/providers/mockProvider';
import type { KeywordProvider, ResearchProviders, SerpProvider } from '../src/modules/seo-research/providers/interfaces';

export const COMPETITORS = ['competitor-one.com', 'competitor-two.com'];

export const mockProviders = (seeds: string[] = ['running shoes'], domains: string[] = ['runfast.test', ...COMPETITORS]): ResearchProviders => ({
  keyword: new MockKeywordProvider(),
  serp: new MockSerpProvider({ domains }),
  competitor: new MockCompetitorProvider({ seeds, domains }),
});

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function failingSerp(message = 'serp provider exploded'): SerpProvider {
  return { name: 'dataforseo', cacheable: false, costPerRequestUsd: null, getSearchResults: async () => { throw new Error(message); } };
}

export function failingKeywordMetrics(message = 'metrics provider exploded'): KeywordProvider {
  const base = new MockKeywordProvider();
  return { name: 'dataforseo', cacheable: false, costPerRequestUsd: null, getKeywordSuggestions: (r) => base.getKeywordSuggestions(r), getKeywordMetrics: async () => { throw new Error(message); } };
}

/** Cacheable keyword provider with a mutable volume and a call log, standing in for a paid API. */
export function countingKeywordProvider(initialVolume = 100) {
  const state = { volume: initialVolume, metricCalls: [] as string[][], suggestionCalls: 0 };
  const base = new MockKeywordProvider();
  const provider: KeywordProvider = {
    name: 'dataforseo',
    cacheable: true,
    costPerRequestUsd: 0.01,
    async getKeywordSuggestions(r) {
      state.suggestionCalls += 1;
      return (await base.getKeywordSuggestions(r)).map((s) => ({ ...s, source: 'dataforseo' as const }));
    },
    async getKeywordMetrics(keywords) {
      state.metricCalls.push(keywords);
      return keywords.map((keyword) => ({ keyword, searchVolume: state.volume, keywordDifficulty: 30, cpc: 1, competition: 0.4, trend: [], source: 'dataforseo' as const, retrievedAt: new Date().toISOString() }));
    },
  };
  return { provider, state };
}
