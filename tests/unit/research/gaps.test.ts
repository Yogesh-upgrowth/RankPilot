import { describe, expect, it } from 'vitest';
import { buildPageMappings, findGaps, type GapCluster, type GapKeyword } from '../../../src/modules/seo-research/analyzers/gapAnalyzer';
import { buildPageIndex, matchAll, matchKeyword, type PageForMapping } from '../../../src/modules/seo-research/analyzers/pageMapping';
import type { SearchIntent, SerpAnalysis } from '../../../src/modules/seo-research/types';
import { normalizeKeyword } from '../../../src/modules/seo-research/utils/keywordNormalizer';
import { RUNNING_SITE } from '../../research-helpers';

const pages: PageForMapping[] = RUNNING_SITE.map((p, i) => ({
  id: `page${i}`,
  url: `https://runfast.test${p.path}`,
  title: p.title,
  h1: p.h1 ?? [],
  headings: p.h2 ?? [],
  bodyText: p.body,
  wordCount: p.body.split(/\s+/).length,
  httpStatus: p.status ?? 200,
  extractionStatus: p.extractionStatus ?? 'good',
}));
const index = buildPageIndex(pages);
const opts = { minScore: 0.35, strongScore: 0.7 };
const idOf = (path: string) => pages.find((p) => p.url.endsWith(path))!.id;

let n = 0;
function gk(keyword: string, over: Partial<GapKeyword> = {}, intent: SearchIntent = 'commercial'): GapKeyword {
  const normalized = normalizeKeyword(keyword);
  return { id: `k${++n}`, keyword, normalized, intent, searchVolume: null, clusterId: null, match: matchAll(normalized, index, opts.minScore), competitors: [], ...over };
}
const cluster = (id: string, members: GapKeyword[], name = id): GapCluster => ({ id, name, primaryId: members[0].id, memberIds: members.map((m) => m.id) });

describe('page <-> keyword matching (Module 1 pages)', () => {
  it('excludes failed extractions and 4xx pages from the index', () => {
    expect(index.map((e) => e.page.url)).not.toContain('https://runfast.test/old-page');
    expect(index.map((e) => e.page.url)).not.toContain('https://runfast.test/js-app');
    expect(index).toHaveLength(6);
  });

  it('matches a keyword to the page that targets it', () => {
    expect(matchAll('trail running shoes', index, 0.35).best?.pageId).toBe(idOf('/trail-running-shoes'));
    expect(matchAll('how to choose running shoes', index, 0.35).best?.pageId).toBe(idOf('/blog/how-to-choose-running-shoes'));
  });

  it('a page that never mentions the distinguishing terms cannot match (flat feet)', () => {
    const m = matchAll('running shoes for flat feet', index, 0.35);
    expect(m.best).toBeNull();
    const generic = matchKeyword('running shoes for flat feet', index.find((e) => e.page.url.endsWith('/running-shoes'))!);
    expect(generic.total).toBeLessThan(0.35);
  });

  it('scores are in [0,1], deterministic, and expose a per-field breakdown', () => {
    const e = index.find((x) => x.page.url.endsWith('/running-shoes'))!;
    const a = matchKeyword('best running shoes', e);
    expect(a).toEqual(matchKeyword('best running shoes', e));
    expect(a.total).toBeGreaterThan(0.9);
    expect(a.total).toBeLessThanOrEqual(1);
    expect(a.exactPhraseInTitleOrH1).toBe(true);
    expect(a.title).toBe(1);
  });

  it('returns no match for unrelated keywords and handles keywords with no topic terms', () => {
    expect(matchAll('chocolate cake recipe', index, 0.35).best).toBeNull();
    expect(matchKeyword('the of', index[0]).total).toBe(0);
  });
});

describe('page keyword mapping', () => {
  it('assigns primary + secondary keywords, intent, relevance and recommendations to relevant pages', () => {
    const k1 = gk('trail running shoes', { searchVolume: 9000 });
    const k2 = gk('best trail running shoes', { searchVolume: 4000 });
    const k3 = gk('waterproof trail running shoes', { searchVolume: 1000, serp: serpWith(['arch support', 'toe protection'], []) });
    const maps = buildPageMappings(index, [k1, k2, k3], [cluster('c1', [k1, k2, k3])], opts);
    const m = maps.find((x) => x.url.endsWith('/trail-running-shoes'))!;
    expect(m.primaryKeyword).toBe('trail running shoes');
    expect(m.secondaryKeywords).toEqual(expect.arrayContaining(['best trail running shoes']));
    expect(m.matchScore).toBeGreaterThan(0.7);
    expect(m.searchIntent).toBe('commercial');
    expect(m.titleRelevance).toBe(1);
    expect(m.pageId).toBe(idOf('/trail-running-shoes'));
  });

  it('recommends specific, evidence-based improvements (missing subtopics, unanswered questions, weak title)', () => {
    const k = gk('running shoes', { searchVolume: 1, serp: serpWith(['arch support', 'pronation'], ['What is overpronation in running shoes?']) });
    const maps = buildPageMappings(index, [k], [cluster('c', [k])], opts);
    // the dedicated /running-shoes page wins the tie among the several pages that mention the generic keyword
    const m = maps.find((x) => x.primaryKeyword === 'running shoes' && !x.recommendations.some((r) => r.startsWith('This page also matches')))!;
    expect(m.url).toBe('https://runfast.test/running-shoes');
    expect(m.missingSubtopics).toEqual(expect.arrayContaining(['arch support']));
    expect(m.recommendations.join(' ')).toMatch(/arch support/);
    expect(m.recommendations.join(' ')).toMatch(/overpronation/);
  });

  it('gives every strongly-matching page a row, even one that is never the single best match', () => {
    const ks = ['running shoes guide', 'how to choose running shoes'].map((s) => gk(s, {}, 'informational'));
    const maps = buildPageMappings(index, ks, [cluster('c', ks)], opts);
    const urls = maps.map((m) => m.url);
    expect(urls).toContain('https://runfast.test/blog/how-to-choose-running-shoes');
    expect(urls).toContain('https://runfast.test/blog/running-shoes-guide');
  });

  it('never touches the site: it is a pure function returning new objects', () => {
    const before = JSON.stringify(pages);
    buildPageMappings(index, [gk('trail running shoes')], [], opts);
    expect(JSON.stringify(pages)).toBe(before);
  });
});

function serpWith(topics: string[], questions: string[]): SerpAnalysis {
  return {
    keyword: 'x',
    dominantIntent: { intent: 'commercial', confidence: 0.8, method: 'rules', explanation: '', evidence: [] },
    contentFormats: {},
    commonTopics: topics.map((term) => ({ term, count: 3 })),
    questions,
    domains: [],
    serpFeatures: [],
  };
}

const find = (g: ReturnType<typeof findGaps>, type: string) => g.filter((x) => x.type === type);
const run = (kws: GapKeyword[], clusters: GapCluster[]) => {
  const mappings = buildPageMappings(index, kws, clusters, opts);
  return findGaps({ index, kws, clusters, mappings, opts, hasPages: true });
};
const comp = (domain: string) => ({ domain, url: `https://${domain}/x`, position: 3, source: 'serp:mock' });

describe('content gap analysis', () => {
  it('A: missing keyword = competitors rank, no matching page; evidence is traceable to the competitor URL and source', () => {
    const k = gk('running shoes for flat feet', { competitors: [comp('rival-a.com'), comp('rival-b.com')] });
    const g = find(run([k], [cluster('c', [k], 'Flat feet')]), 'missing_keyword');
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ recommendedAction: 'create_new_page', existingPageIds: [] });
    expect(g[0].competitorUrls).toContain('https://rival-a.com/x');
    expect(g[0].evidence.some((e) => e.kind === 'competitor_ranking' && e.source === 'serp:mock' && e.url === 'https://rival-a.com/x')).toBe(true);
    expect(g[0].evidence.some((e) => e.kind === 'no_matching_page')).toBe(true);
    expect(g[0].confidence).toBeGreaterThan(0.6);
    expect(g[0].reason).toMatch(/rival-a\.com/);
  });

  it('E: new content = no page and no competitor evidence; lower confidence and says so', () => {
    const k = gk('running shoes for flat feet');
    const g = find(run([k], [cluster('c', [k])]), 'new_content');
    expect(g).toHaveLength(1);
    expect(g[0].competitorUrls).toEqual([]);
    expect(g[0].reason).toMatch(/No competitor ranking data/);
    expect(g[0].confidence).toBeLessThan(0.75);
  });

  it('a cluster is covered when its primary has a page; a stray matching member does not hide the gap', () => {
    const primary = gk('running shoes for flat feet', { searchVolume: 100 });
    const stray = gk('how to choose running shoes', { searchVolume: 1 }, 'informational'); // matches the how-to page
    expect(stray.match.best).not.toBeNull();
    expect(primary.match.best).toBeNull();
    const g = run([primary, stray], [cluster('c', [primary, stray])]);
    expect([...find(g, 'new_content'), ...find(g, 'missing_keyword')]).toHaveLength(1);
    const covered = gk('trail running shoes');
    expect(run([covered], [cluster('c2', [covered])]).filter((x) => ['new_content', 'missing_keyword'].includes(x.type))).toHaveLength(0);
  });

  it('B: under-optimised page = closest page only partly covers the keyword', () => {
    const k = gk('trail running shoes cushioning', { competitors: [comp('rival-a.com')] });
    expect(k.match.best?.breakdown.total).toBeGreaterThanOrEqual(0.35);
    expect(k.match.best!.breakdown.total).toBeLessThan(0.7);
    const g = find(run([k], [cluster('c', [k])]), 'under_optimized_page');
    expect(g).toHaveLength(1);
    expect(g[0].recommendedAction).toBe('optimize_existing_page');
    expect(g[0].existingPageIds).toEqual([idOf('/trail-running-shoes')]);
    expect(g[0].evidence.some((e) => e.kind === 'page_match')).toBe(true);
  });

  it('C: missing subtopics come from SERP topics absent from the page', () => {
    const k = gk('trail running shoes', { serp: serpWith(['toe protection', 'lugs'], []) });
    const g = find(run([k], [cluster('c', [k])]), 'missing_subtopic');
    expect(g).toHaveLength(1);
    expect(g[0].recommendedAction).toBe('add_section');
    expect(g[0].reason).toMatch(/toe protection/);
    expect(g[0].reason).not.toMatch(/lugs/); // the page already mentions lugs
  });

  it('D: missing question coverage = SERP questions the page does not answer', () => {
    const k = gk('trail running shoes', { serp: serpWith([], ['How long do trail running shoes last?', 'Are trail running shoes waterproof?']) });
    const g = find(run([k], [cluster('c', [k])]), 'missing_question');
    expect(g).toHaveLength(1);
    expect(g[0].recommendedAction).toBe('add_faq');
    const evidence = g[0].evidence.map((e) => e.detail);
    expect(evidence).toContain('How long do trail running shoes last?'); // 'last' / 'long' not on the page
    expect(evidence).not.toContain('Are trail running shoes waterproof?'); // answered: page covers waterproof
  });

  describe('F: cannibalisation candidates', () => {
    const guideKws = () => ['how to choose running shoes', 'running shoes guide', 'how do i choose running shoes'].map((s) => gk(s, {}, 'informational'));

    it('flags two same-intent, same-topic pages that both match several keywords of a cluster', () => {
      const ks = guideKws();
      const g = find(run(ks, [cluster('c', ks)]), 'cannibalization');
      expect(g).toHaveLength(1);
      expect(g[0].recommendedAction).toBe('consolidate_pages');
      expect(g[0].existingPageIds.sort()).toEqual([idOf('/blog/how-to-choose-running-shoes'), idOf('/blog/running-shoes-guide')].sort());
      expect(g[0].evidence.filter((e) => e.kind === 'keyword_overlap').length).toBeGreaterThanOrEqual(2);
      expect(g[0].reason).toMatch(/candidate, not a confirmed/);
      expect(g[0].confidence).toBeLessThanOrEqual(0.7); // without ranking data it never claims certainty
    });

    it('does NOT flag a generic page and its more specific child page (parent/child)', () => {
      const ks = ['running shoes', 'cheap running shoes', 'running shoes for beginners'].map((s) => gk(s));
      expect(find(run(ks, [cluster('c', ks)]), 'cannibalization')).toHaveLength(0);
    });

    it('does NOT flag pages that merely have similar titles when only one keyword overlaps', () => {
      const ks = [gk('running shoes guide', {}, 'informational')];
      expect(find(run(ks, [cluster('c', ks)]), 'cannibalization')).toHaveLength(0);
    });

    it('does NOT flag pages of different intent (category page vs how-to guide)', () => {
      const ks = ['best running shoes', 'running shoes reviews', 'cheap running shoes'].map((s) => gk(s, {}, 'commercial'));
      const g = find(run(ks, [cluster('c', ks)]), 'cannibalization');
      for (const f of g) expect(f.existingPageIds).not.toContain(idOf('/blog/running-shoes-guide'));
    });

    it('Search Console impressions for two pages on the same query corroborate and raise confidence', () => {
      const without = guideKws();
      const base = find(run(without, [cluster('c', without)]), 'cannibalization')[0];
      const withGsc = guideKws().map((k) => ({ ...k, owned: [{ page: 'https://runfast.test/blog/a', impressions: 100, clicks: 3, position: 8 }, { page: 'https://runfast.test/blog/b', impressions: 80, clicks: 2, position: 11 }] }));
      const corroborated = find(run(withGsc, [cluster('c', withGsc)]), 'cannibalization')[0];
      expect(corroborated.confidence).toBeGreaterThan(base.confidence);
      expect(corroborated.evidence.some((e) => e.kind === 'search_console')).toBe(true);
      expect(corroborated.reason).toMatch(/Search Console/);
    });

    it('reports one finding per page pair even if several clusters expose it', () => {
      const a = guideKws();
      const b = guideKws();
      expect(find(run([...a, ...b], [cluster('c1', a), cluster('c2', b)]), 'cannibalization')).toHaveLength(1);
    });
  });

  it('no crawled pages => no gap findings are fabricated', () => {
    const k = gk('running shoes for flat feet', { competitors: [comp('rival-a.com')] });
    expect(findGaps({ index: [], kws: [k], clusters: [cluster('c', [k])], mappings: [], opts, hasPages: false })).toEqual([]);
  });
});
