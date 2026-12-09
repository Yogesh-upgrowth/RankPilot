import { describe, expect, it } from 'vitest';
import { compareWithCompetitors } from '../../../src/modules/competitor-benchmark/engine/compare';
import type { BenchmarkPage, CompetitorEntry, SerpSummary } from '../../../src/modules/competitor-benchmark/types';
import { competitorContext, competitorPriority, competitorRecommendations, validateCompetitorEvidence, type CompetitorContext } from '../../../src/modules/seo-improvement-strategist/engine/competitors';
import { diagnose } from '../../../src/modules/seo-improvement-strategist/engine/diagnosis';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import { finalize } from '../../../src/modules/seo-improvement-strategist/engine/quality';
import type { Draft, PageInput } from '../../../src/modules/seo-improvement-strategist/engine/util';
import { planToMarkdown } from '../../../src/modules/seo-improvement-strategist/report/markdown';
import { blankProfile, blocked, competitor } from '../../competitor-helpers';
import { doc, pageFor, prose } from '../../strategist-helpers';

const URL_ = 'https://homz.example.in/flats-in-baner';
const KW = '2 bhk flats in baner';

function page(title = '2 BHK Flats in Baner | Homz'): PageInput {
  return pageFor(doc({ title, h1: '2 BHK Flats in Baner', body: `<h2>Schools near Baner</h2><p>${prose(30, 'flats in Baner')}</p>` }), URL_);
}

function serp(over: Partial<SerpSummary> = {}): SerpSummary {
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

const RIVALS: CompetitorEntry[] = [
  competitor(1, '99acres.com', ['Price Trends in Baner', 'Frequently asked questions'], { title: '2 BHK Flats in Baner for Sale', schemaTypes: ['BreadcrumbList'], faq: { present: true, via: ['heading'], questions: ['Is Baner a good place to live?'] } }),
  competitor(2, 'magicbricks.com', ['Baner price trend 2026'], { title: '2 BHK Flats for sale in Baner Pune', schemaTypes: ['BreadcrumbList'], faq: { present: true, via: ['FAQPage'], questions: ['What is the price of a 2 BHK in Baner?'] } }),
  competitor(4, 'housing.com', ['Property price trends'], { title: '2 BHK Flats in Baner', schemaTypes: ['BreadcrumbList'], faq: { present: true, via: ['heading'], questions: ['How far is Baner from Hinjewadi?'] } }),
  blocked(3, 'nobroker.in', '2 BHK flats in Baner, no brokerage'),
];

function benchPage(p: PageInput, over: Partial<BenchmarkPage> = {}, rivals: CompetitorEntry[] = RIVALS, s: SerpSummary | null = serp({ organic: rivals.filter((c) => c.position !== null).map((c) => ({ position: c.position!, url: c.url, domain: c.domain, title: c.serpTitle ?? c.domain, snippet: null, format: 'product_category' as const })) }), ownTitle = '2 BHK Flats in Baner | Homz'): BenchmarkPage {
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

const ctxOf = (b: BenchmarkPage[]): CompetitorContext => competitorContext({ id: 'b'.repeat(24), status: 'completed', market: { country: 'IN', language: 'en', location: null }, pages: b })!;

describe('competitor recommendations', () => {
  it('turns findings into recommendations that name the competitor pages and their headings', () => {
    const p = page();
    const bp = benchPage(p);
    const ctx = ctxOf([bp]);
    const { drafts } = competitorRecommendations(p, bp, [], ctx);
    const trend = drafts.find((d) => d.title.includes('Price trend'));
    expect(trend).toBeDefined();
    expect(trend!.category).toBe('content_addition');
    expect(trend!.evidence.competitors!.items.map((i) => i.domain)).toEqual(['99acres.com', 'magicbricks.com', 'housing.com']);
    expect(trend!.evidence.competitors!.items[0]!.observed).toBe('Price Trends in Baner');
    expect(trend!.evidence.competitors!.coverage).toEqual({ count: 3, of: 3, includesTop1: true });
    expect(trend!.evidence.quotes).toEqual([]);
    expect(trend!.priorityOverride!.priority).toBe('high');
    expect(trend!.whyItMatters).toMatch(/cannot be known in advance/);
    expect(trend!.recommendedAction).toMatch(/must not be copied/);
    expect(drafts.find((d) => d.category === 'structured_data' && d.title.includes('BreadcrumbList'))?.developerAction).toBe(true);
    expect(drafts.some((d) => d.title === 'Add a questions-and-answers section')).toBe(true);
  });

  it('lowers the priority one level when the page already ranks in the top 3, and says why', () => {
    const p = page();
    const bp = benchPage(p);
    const f = bp.gaps.find((g) => g.kind === 'subtopic')!;
    const ranked = { ...bp, serp: { ...bp.serp!, ownPosition: 2 } };
    expect(competitorPriority(f, bp).priority).toBe('high');
    const low = competitorPriority(f, ranked);
    expect(low.priority).toBe('medium');
    expect(low.reason).toMatch(/already ranks #2/);
    expect(low.reason).toMatch(/signal, not proof/);
  });

  it('attaches title evidence to the audit’s own title rewrite instead of adding a second item', () => {
    const p = page('Homz');
    const bp = benchPage(p, {}, RIVALS, undefined, 'Homz');
    expect(bp.gaps.some((g) => g.kind === 'title_keyword')).toBe(true);
    const existing: Draft = {
      pageUrl: p.url,
      title: 'Rewrite the title so it describes this page accurately and concisely',
      category: 'metadata_improvement',
      issue: 'The title does not describe the page.',
      evidence: { sourceRuleIds: ['ONP-004'], observed: 'Current title: "Homz".', affectedSection: '<title>', quotes: ['Homz'] },
      whyItMatters: 'x',
      recommendedAction: 'y',
      impact: 'high',
      effort: 'low',
      confidence: 0.8,
      developerAction: false,
      affectedComponent: '<title>',
      severity: 'high',
      ruleStatus: 'failed',
    };
    const { drafts, attached } = competitorRecommendations(p, bp, [existing], ctxOf([bp]));
    expect(attached).toBeGreaterThanOrEqual(1);
    expect(drafts.some((d) => d.category === 'metadata_improvement')).toBe(false);
    expect(existing.evidence.competitors).toBeDefined();
    expect(existing.evidence.observed).toMatch(/Competitor comparison/);
  });

  it('skips weak subject gaps from Google results but keeps those from pages the user named', () => {
    const p = page();
    const weak = (onlyUserUrls: boolean) => ({ ...benchPage(p), gaps: [{ ...benchPage(p).gaps.find((g) => g.kind === 'subtopic')!, strength: 'weak' as const, coverage: { count: 2, of: 5, includesTop1: false, onlyUserUrls } }] });
    const ctx = ctxOf([benchPage(p)]);
    expect(competitorRecommendations(p, weak(false), [], ctx).drafts).toHaveLength(0);
    expect(competitorRecommendations(p, weak(true), [], ctx).drafts).toHaveLength(1);
  });
});

describe('finalize with competitor evidence', () => {
  it('keeps validated competitor evidence and uses the comparison’s priority', () => {
    const p = page();
    const bp = benchPage(p);
    const ctx = ctxOf([bp]);
    const { drafts } = competitorRecommendations(p, bp, [], ctx);
    const { recommendations } = finalize(drafts, [p], 'deterministic', 0, undefined, ctx);
    const trend = recommendations.find((r) => r.title.includes('Price trend'))!;
    expect(trend.evidence.competitors?.items).toHaveLength(3);
    expect(trend.priority).toBe('high');
    expect(trend.priorityReason).toMatch(/competitor comparison/);
  });

  it('drops a cited page the analysis never compared, and the item if nothing else supports it', () => {
    const p = page();
    const bp = benchPage(p);
    const ctx = ctxOf([bp]);
    const { drafts } = competitorRecommendations(p, bp, [], ctx);
    const trend = drafts.find((d) => d.title.includes('Price trend'))!;
    const invented = { ...trend, title: 'Add a section on invented things', evidence: { ...trend.evidence, competitors: { ...trend.evidence.competitors!, items: [{ position: 1, domain: 'made-up.com', url: 'https://made-up.com/x', source: 'serp' as const, observed: 'Invented heading' }] } } };
    const mixed = { ...trend, title: 'Add a section on mixed things', evidence: { ...trend.evidence, competitors: { ...trend.evidence.competitors!, items: [...trend.evidence.competitors!.items, { position: 9, domain: 'made-up.com', url: 'https://made-up.com/y', source: 'serp' as const, observed: 'Invented' }] } } };
    const { recommendations, rejected } = finalize([invented, mixed], [p], 'deterministic', 0, undefined, ctx);
    expect(rejected.map((r) => r.title)).toContain('Add a section on invented things');
    expect(rejected.find((r) => r.title === 'Add a section on invented things')!.reason).toMatch(/did not compare/);
    const kept = recommendations.find((r) => r.title === 'Add a section on mixed things')!;
    expect(kept.evidence.competitors!.items.map((i) => i.domain)).not.toContain('made-up.com');
  });

  it('without a competitor analysis, competitor evidence is never kept', () => {
    const p = page();
    const bp = benchPage(p);
    const { drafts } = competitorRecommendations(p, bp, [], ctxOf([bp]));
    expect(validateCompetitorEvidence(drafts[0]!.evidence.competitors, null, p.url, 'page')).toBeUndefined();
    const { recommendations } = finalize(drafts, [p]);
    expect(recommendations.every((r) => !r.evidence.competitors)).toBe(true);
  });

  it('accepts an AI item that rests on validated competitor evidence alone', () => {
    const p = page();
    const bp = benchPage(p);
    const ctx = ctxOf([bp]);
    const trend = competitorRecommendations(p, bp, [], ctx).drafts.find((d) => d.title.includes('Price trend'))!;
    const ai = { ...trend, origin: 'ai' as const, title: 'Explain how prices in Baner have moved' };
    expect(finalize([ai], [p], 'deterministic', 0, undefined, ctx).recommendations).toHaveLength(1);
    expect(finalize([ai], [p]).recommendations).toHaveLength(0);
  });
});

describe('plan with a competitor analysis', () => {
  it('adds competitor-backed items, a competition summary, a diagnosis from the results and notes', async () => {
    const p = page();
    const bp = benchPage(p, { serp: serp({ ownPosition: null, dominantFormat: 'product_category', formats: { product_category: 6 }, organic: RIVALS.map((c) => ({ position: c.position!, url: c.url, domain: c.domain, title: c.serpTitle ?? c.domain, snippet: null, format: 'product_category' as const })) }) });
    const ctx = ctxOf([bp]);
    const plan = await buildImprovementPlan({ mode: 'page', pages: [p], siteSummary: null, source: { auditId: p.auditId, siteAuditId: null, knowledgeBaseVersion: null, scoringVersion: null, auditedAt: null }, userContext: {}, options: { useAi: false, research: false }, competitors: ctx });
    expect(plan.engineVersion).toBe('1.1.0');
    const backed = plan.recommendations.filter((r) => r.evidence.competitors);
    expect(backed.length).toBeGreaterThan(0);
    expect(plan.pages[0]!.competition).toMatchObject({ keyword: KW, pagesCompared: 4, pagesRead: 3, pagesNotRead: [{ domain: 'nobroker.in', status: 'blocked' }] });
    expect(plan.pages[0]!.diagnosis.inferredIntent.basis).toMatch(/Google's results/);
    expect(plan.pages[0]!.diagnosis.weaknesses.join(' ')).toMatch(/not in Google's top/);
    expect(plan.pages[0]!.diagnosis.notAssessed.join(' ')).toMatch(/Backlinks/);
    expect(plan.pages[0]!.diagnosis.notAssessed.join(' ')).toMatch(/nobroker\.in/);
    expect(plan.notes.join(' ')).toMatch(/Competitor comparison: 1 of 1 page/);
    const md = planToMarkdown(plan);
    expect(md).toMatch(/\*\*Based on competitors\.\*\*/);
    expect(md).toMatch(/Who ranks for "2 bhk flats in baner"/);
    for (const r of backed) expect(`${r.whyItMatters} ${r.recommendedAction} ${r.priorityReason}`).not.toMatch(/will (rank|improve|boost|increase)|guarantee/i);
  });

  it('without one, the plan is unchanged and a skipped analysis is only a note', async () => {
    const p = page();
    const args = { mode: 'page' as const, pages: [p], siteSummary: null, source: { auditId: p.auditId, siteAuditId: null, knowledgeBaseVersion: null, scoringVersion: null, auditedAt: null }, userContext: {}, options: { useAi: false, research: false } };
    const plain = await buildImprovementPlan(args);
    const skipped = await buildImprovementPlan({ ...args, competitors: competitorContext({ id: 'c'.repeat(24), status: 'skipped', market: { country: 'IN', language: 'en', location: null }, pages: [] }), competitorNote: 'The competitor analysis was not used: it was skipped.' });
    expect(skipped.recommendations.map((r) => r.title)).toEqual(plain.recommendations.map((r) => r.title));
    expect(skipped.notes).toContain('The competitor analysis was not used: it was skipped.');
    expect(plain.pages[0]!.competition).toBeUndefined();
  });

  it('a diagnosis without competitor data keeps the old wording', () => {
    const p = page();
    expect(diagnose(p, 0).notAssessed.join(' ')).not.toMatch(/Backlinks/);
  });
});
