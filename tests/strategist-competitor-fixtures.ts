import { compareWithCompetitors } from '../src/modules/competitor-benchmark/engine/compare';
import type { BenchmarkPage, CompetitorEntry, SerpSummary } from '../src/modules/competitor-benchmark/types';
import { competitorContext, type CompetitorContext } from '../src/modules/seo-improvement-strategist/engine/competitors';
import type { PageInput } from '../src/modules/seo-improvement-strategist/engine/util';
import { blankProfile, blocked, competitor } from './competitor-helpers';
import { doc, pageFor, prose } from './strategist-helpers';

/** A category page about 2 BHK flats in Baner and a finished comparison with three readable competitors and one blocked. */
export const URL_ = 'https://homz.example.in/flats-in-baner';
export const KW = '2 bhk flats in baner';

export function page(title = '2 BHK Flats in Baner | Homz'): PageInput {
  return pageFor(doc({ title, h1: '2 BHK Flats in Baner', body: `<h2>Schools near Baner</h2><p>${prose(30, 'flats in Baner')}</p>` }), URL_);
}

export function serp(over: Partial<SerpSummary> = {}): SerpSummary {
  return {
    keyword: KW,
    market: { country: 'IN', language: 'en', location: null },
    provider: 'dataforseo',
    retrievedAt: '2026-12-01T00:00:00.000Z',
    cached: false,
    checkUrl: null,
    organic: [],
    ownPosition: null,
    ownRankedUrl: null,
    ownNote: 'Your site is not in the top 10 results checked.',
    featuredSnippet: null,
    peopleAlsoAsk: [],
    relatedSearches: [],
    features: [],
    formats: {},
    dominantFormat: null,
    ...over,
  };
}

export const RIVALS: CompetitorEntry[] = [
  competitor(1, '99acres.com', ['Price Trends in Baner', 'Frequently asked questions'], { title: '2 BHK Flats in Baner for Sale', schemaTypes: ['BreadcrumbList'], faq: { present: true, via: ['heading'], questions: ['Is Baner a good place to live?'] } }),
  competitor(2, 'magicbricks.com', ['Baner price trend 2026'], { title: '2 BHK Flats for sale in Baner Pune', schemaTypes: ['BreadcrumbList'], faq: { present: true, via: ['FAQPage'], questions: ['What is the price of a 2 BHK in Baner?'] } }),
  competitor(4, 'housing.com', ['Property price trends'], { title: '2 BHK Flats in Baner', schemaTypes: ['BreadcrumbList'], faq: { present: true, via: ['heading'], questions: ['How far is Baner from Hinjewadi?'] } }),
  blocked(3, 'nobroker.in', '2 BHK flats in Baner, no brokerage'),
];

export function benchPage(p: PageInput, over: Partial<BenchmarkPage> = {}, rivals: CompetitorEntry[] = RIVALS, s: SerpSummary | null = serp({ organic: rivals.filter((c) => c.position !== null).map((c) => ({ position: c.position!, url: c.url, domain: c.domain, title: c.serpTitle ?? c.domain, snippet: null, format: 'product_category' as const })) }), ownTitle = '2 BHK Flats in Baner | Homz'): BenchmarkPage {
  const own = blankProfile({ title: ownTitle, h1: '2 BHK Flats in Baner', outline: [{ level: 2, text: 'Schools near Baner' }], wordCount: 700 });
  const pageType = { type: 'category' as const, inferred: false, basis: 'chosen' };
  const { gaps, limitations } = compareWithCompetitors({ keyword: KW, own, ownText: p.report.extracted.mainContent.text, ownTextTruncated: false, competitors: rivals, serp: s, pageType });
  return {
    auditId: p.auditId,
    url: p.url,
    keyword: KW,
    keywordSource: 'user',
    keywordBasis: 'typed',
    keywordAlternatives: [],
    contentType: 'category_page',
    pageType,
    status: 'done',
    stage: null,
    serp: s,
    serpError: null,
    own: { url: p.url, profile: own, basis: 'fetched', fetch: null },
    competitors: rivals,
    gaps,
    limitations,
    error: null,
    ...over,
  };
}

export const ctxOf = (b: BenchmarkPage[]): CompetitorContext => competitorContext({ id: 'b'.repeat(24), status: 'completed', market: { country: 'IN', language: 'en', location: null }, pages: b })!;

