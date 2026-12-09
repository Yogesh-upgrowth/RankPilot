import { describe, expect, it } from 'vitest';
import { WORDING_GUARD, compareWithCompetitors, type CompareInput } from '../../../src/modules/competitor-benchmark/engine/compare';
import type { SerpSummary } from '../../../src/modules/competitor-benchmark/types';
import { blankProfile, blocked, competitor } from '../../competitor-helpers';

const category = { type: 'category' as const, inferred: false, basis: 'chosen' };
const article = { type: 'article' as const, inferred: false, basis: 'chosen' };

function input(over: Partial<CompareInput>): CompareInput {
  return {
    keyword: '2 bhk flats in baner',
    own: blankProfile({ title: '2 BHK Flats in Baner | Homz', h1: '2 BHK Flats in Baner', outline: [{ level: 2, text: 'Schools near Baner' }] }),
    ownText: 'Baner has many flats. Schools near Baner are good. The area is close to Hinjewadi.',
    ownTextTruncated: false,
    competitors: [],
    serp: null,
    pageType: category,
    ...over,
  };
}

function serp(over: Partial<SerpSummary> = {}): SerpSummary {
  return {
    keyword: '2 bhk flats in baner',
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

const allText = (gaps: ReturnType<typeof compareWithCompetitors>['gaps']) => gaps.map((g) => `${g.summary} ${g.label}`).join(' ');

describe('subtopics', () => {
  it('reports a subtopic most read pages have, #1 included, as strong, quoting their headings', () => {
    const { gaps } = compareWithCompetitors(
      input({
        competitors: [
          competitor(1, '99acres.com', ['Price Trends in Baner', 'Schools in Baner']),
          competitor(2, 'magicbricks.com', ['Baner price trend 2026']),
          competitor(4, 'housing.com', ['Property price trends']),
          competitor(5, 'nobroker.in', ['Nearby hospitals']),
          competitor(6, 'squareyards.com', ['Connectivity']),
        ],
      }),
    );
    const g = gaps.find((x) => x.id === 'subtopic:price-trend');
    expect(g).toBeDefined();
    expect(g!.strength).toBe('strong');
    expect(g!.coverage).toEqual({ count: 3, of: 5, includesTop1: true, onlyUserUrls: false });
    expect(g!.citations.map((c) => c.observed)).toEqual(['Price Trends in Baner', 'Baner price trend 2026', 'Property price trends']);
    expect(g!.citations[0]).toMatchObject({ position: 1, domain: '99acres.com', source: 'serp' });
    expect(g!.summary).toMatch(/3 of 5 competitor pages read, including #1 99acres\.com/);
    expect(g!.own.status).toBe('missing');
    // "trend" alone is explained by the same headings and is not a second finding; schools are already covered
    expect(gaps.filter((x) => x.kind === 'subtopic').map((x) => x.id)).toEqual(['subtopic:price-trend']);
  });

  it('ignores a topic only one page has, and needs #1 or a majority', () => {
    const { gaps } = compareWithCompetitors(
      input({
        competitors: [
          competitor(1, 'a.com', ['Metro connectivity']),
          competitor(2, 'b.com', ['Floor plans']),
          competitor(3, 'c.com', ['Nearby malls']),
          competitor(4, 'd.com', ['Floor plans explained']),
          competitor(5, 'e.com', ['Builder list']),
        ],
      }),
    );
    expect(gaps.find((g) => g.id === 'subtopic:metro-connectivity')).toBeUndefined();
    // 2 of 5 without #1 is below the majority: weak
    expect(gaps.find((g) => g.id === 'subtopic:floor-plan')).toMatchObject({ strength: 'weak' });
  });

  it('a subject our text mentions without a heading is "partial" and only reported when strong', () => {
    const comps = [competitor(1, 'a.com', ['Metro line connectivity']), competitor(2, 'b.com', ['Baner metro line status']), competitor(3, 'c.com', ['Upcoming metro line'])];
    const { gaps } = compareWithCompetitors(input({ competitors: comps, ownText: 'Baner will soon get a metro line.' }));
    expect(gaps.find((x) => x.id === 'subtopic:metro-line')).toMatchObject({ strength: 'strong', own: { status: 'partial' } });
    // a single word our text already uses is never a "missing subject"
    expect(gaps.find((x) => x.id === 'subtopic:metro')).toBeUndefined();
    // when only two of three pages (without #1) have it, a passing mention is enough: no finding
    const weaker = compareWithCompetitors(input({ competitors: [competitor(1, 'a.com', ['Schools']), comps[1]!, comps[2]!], ownText: 'Baner will soon get a metro line.' }));
    expect(weaker.gaps.find((x) => x.id === 'subtopic:metro-line')).toBeUndefined();
  });

  it('leaves pages that could not be read out of every count and says so', () => {
    const { gaps, limitations } = compareWithCompetitors(
      input({
        competitors: [blocked(1, '99acres.com', '2 BHK Flats in Baner'), competitor(2, 'b.com', ['Price trends']), competitor(3, 'c.com', ['Price trends now']), competitor(4, 'd.com', ['Other'])],
      }),
    );
    const g = gaps.find((x) => x.id === 'subtopic:price-trend');
    expect(g!.coverage).toMatchObject({ count: 2, of: 3, includesTop1: false });
    expect(g!.strength).toBe('moderate');
    expect(limitations.join(' ')).toMatch(/best-ranked competitor \(#1 99acres\.com\) could not be read/);
    expect(limitations.join(' ')).toMatch(/1 of 4 competitor pages could not be read/);
  });

  it('thresholds can be changed', () => {
    const comps = [competitor(1, 'a.com', ['Floor plans']), competitor(2, 'b.com', ['Floor plans']), competitor(3, 'c.com', ['x']), competitor(4, 'd.com', ['y']), competitor(5, 'e.com', ['z'])];
    expect(compareWithCompetitors(input({ competitors: comps })).gaps.find((g) => g.id === 'subtopic:floor-plan')!.strength).toBe('moderate');
    expect(compareWithCompetitors(input({ competitors: comps }), { majorityShare: 0.4 }).gaps.find((g) => g.id === 'subtopic:floor-plan')!.strength).toBe('strong');
  });

  it('with a single pasted URL, findings are weak and the limitation is stated', () => {
    const { gaps, limitations } = compareWithCompetitors(input({ competitors: [competitor(null, 'builder.in', ['Floor plans'])] }));
    expect(gaps.find((g) => g.id === 'subtopic:floor-plan')).toMatchObject({ strength: 'weak', coverage: { onlyUserUrls: true } });
    expect(limitations.join(' ')).toMatch(/Only 1 competitor page was read/);
  });
});

describe('FAQ, People Also Ask, markup', () => {
  const faq = (n: number) => ({ faq: { present: true, via: ['FAQPage' as const], questions: Array.from({ length: n }, (_, i) => `Question ${i + 1}?`) } });

  it('FAQ section when most pages have one and ours does not', () => {
    const { gaps } = compareWithCompetitors(input({ competitors: [competitor(1, 'a.com', [], faq(5)), competitor(2, 'b.com', [], faq(3)), competitor(3, 'c.com', [])] }));
    expect(gaps.find((g) => g.kind === 'faq')).toMatchObject({ strength: 'strong', coverage: { count: 2, of: 3 } });
  });

  it('unanswered People Also Ask questions, citing a competitor heading that answers them', () => {
    const { gaps } = compareWithCompetitors(
      input({
        serp: serp({ peopleAlsoAsk: ['What is the price of 2 BHK in Baner?', 'Is Baner close to Hinjewadi?'] }),
        competitors: [competitor(1, 'a.com', ['Price of 2 BHK in Baner']), competitor(2, 'b.com', [])],
      }),
    );
    const g = gaps.find((x) => x.kind === 'questions');
    expect(g!.points).toEqual(['What is the price of 2 BHK in Baner?']);
    expect(g!.citations[0]).toMatchObject({ domain: 'a.com', observed: 'Price of 2 BHK in Baner' });
  });

  it('markup most pages use, never Product on a category page, with what Google does with it', () => {
    const comps = [1, 2, 3].map((p) => competitor(p, `s${p}.com`, [], { schemaTypes: ['BreadcrumbList', 'ItemList', 'Product'] }));
    const { gaps } = compareWithCompetitors(input({ competitors: comps }));
    const ids = gaps.filter((g) => g.kind === 'schema').map((g) => g.id);
    expect(ids).toEqual(expect.arrayContaining(['schema:BreadcrumbList', 'schema:ItemList']));
    expect(ids).not.toContain('schema:Product');
    expect(gaps.find((g) => g.id === 'schema:ItemList')!.summary).toMatch(/carousels only for some content types/);
  });

  it('BlogPosting on competitors counts as the Article we already have', () => {
    const comps = [1, 2, 3].map((p) => competitor(p, `s${p}.com`, [], { schemaTypes: ['BlogPosting'] }));
    const { gaps } = compareWithCompetitors(input({ pageType: article, own: blankProfile({ schemaTypes: ['Article'] }), competitors: comps }));
    expect(gaps.filter((g) => g.kind === 'schema')).toEqual([]);
  });
});

describe('depth, tables, images, title and format', () => {
  it('depth only when there is no subtopic gap, capped for category pages', () => {
    const comps = [1, 2, 3].map((p) => competitor(p, `s${p}.com`, ['Same'], { wordCount: 1800 }));
    const own = blankProfile({ wordCount: 300, outline: [{ level: 2, text: 'Same' }] });
    const art = compareWithCompetitors(input({ pageType: article, own, competitors: comps })).gaps.find((g) => g.kind === 'depth');
    expect(art).toMatchObject({ strength: 'moderate', label: 'Depth of the main content' });
    expect(art!.summary).toMatch(/median of 1,800 words/);
    expect(art!.summary).toMatch(/Length itself is not a ranking factor/);
    const cat = compareWithCompetitors(input({ pageType: category, own, competitors: comps })).gaps.find((g) => g.kind === 'depth');
    expect(cat).toMatchObject({ strength: 'weak', label: 'Descriptive text around the listings' });
  });

  it('tables: compared only when ours is known', () => {
    const comps = [1, 2, 3].map((p) => competitor(p, `s${p}.com`, [], { tables: 1 }));
    expect(compareWithCompetitors(input({ competitors: comps })).gaps.find((g) => g.kind === 'table')).toBeDefined();
    const unknown = compareWithCompetitors(input({ own: blankProfile({ tables: null }), competitors: comps }));
    expect(unknown.gaps.find((g) => g.kind === 'table')).toBeUndefined();
    expect(unknown.limitations.join(' ')).toMatch(/Tables on this page were not assessed/);
  });

  it('images are a low-strength finding', () => {
    const comps = [1, 2, 3].map((p) => competitor(p, `s${p}.com`, [], { images: 12 }));
    expect(compareWithCompetitors(input({ own: blankProfile({ images: 0 }), competitors: comps })).gaps.find((g) => g.kind === 'images')).toMatchObject({ strength: 'weak' });
  });

  it('keyword words in the Google titles of most competitors but not in ours', () => {
    const comps = [blocked(1, 'a.com', '2 BHK Flats for Sale in Baner'), competitor(2, 'b.com', [], { title: '2 BHK Flat in Baner Pune' }), competitor(3, 'c.com', [], { title: 'Baner 2BHK apartments' })];
    const own = blankProfile({ title: 'Homes in Baner | Homz' });
    const g = compareWithCompetitors(input({ own, competitors: comps })).gaps.find((x) => x.kind === 'title_keyword');
    expect(g).toMatchObject({ strength: 'strong', coverage: { count: 3, of: 3, includesTop1: true } });
    expect(g!.summary).toMatch(/missing: 2-bhk, flat/);
  });

  it('format mismatch when Google mostly shows listings and ours is an article', () => {
    const organic = Array.from({ length: 10 }, (_, i) => ({ position: i + 1, url: `https://s${i}.com/c`, domain: `s${i}.com`, title: `Flats ${i}`, snippet: null, format: (i < 6 ? 'product_category' : 'guide') as 'product_category' | 'guide' }));
    const { gaps } = compareWithCompetitors(input({ pageType: article, serp: serp({ organic, formats: { product_category: 6, guide: 4 }, dominantFormat: 'product_category' }) }));
    expect(gaps.find((g) => g.kind === 'format')).toMatchObject({ strength: 'weak', confidence: 0.45, coverage: { count: 6, of: 10 } });
  });
});

describe('wording', () => {
  it('no finding claims a ranking outcome', () => {
    const comps = [1, 2, 3, 4, 5].map((p) => competitor(p, `s${p}.com`, ['Price trends', 'Floor plans', 'Metro access'], { wordCount: 2500, tables: 2, images: 10, schemaTypes: ['BreadcrumbList', 'FAQPage'], faq: { present: true, via: ['FAQPage'], questions: ['Q?'] }, title: '2 BHK flats in Baner' }));
    const { gaps } = compareWithCompetitors(input({ own: blankProfile({ wordCount: 200, images: 0, title: 'Homes' }), competitors: comps, serp: serp({ peopleAlsoAsk: ['Is Baner good for families?'] }) }));
    expect(gaps.length).toBeGreaterThan(5);
    expect(allText(gaps)).not.toMatch(WORDING_GUARD);
  });

  it('no competitors: nothing to report, no error', () => {
    expect(compareWithCompetitors(input({}))).toEqual({ gaps: [], limitations: [] });
  });
});
