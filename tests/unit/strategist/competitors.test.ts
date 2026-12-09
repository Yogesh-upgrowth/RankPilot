import { describe, expect, it } from 'vitest';
import { competitorContext, competitorPriority, competitorRecommendations, validateCompetitorEvidence } from '../../../src/modules/seo-improvement-strategist/engine/competitors';
import { diagnose } from '../../../src/modules/seo-improvement-strategist/engine/diagnosis';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import { finalize } from '../../../src/modules/seo-improvement-strategist/engine/quality';
import type { Draft } from '../../../src/modules/seo-improvement-strategist/engine/util';
import { planToMarkdown } from '../../../src/modules/seo-improvement-strategist/report/markdown';
import { KW, RIVALS, benchPage, ctxOf, page, serp } from '../../strategist-competitor-fixtures';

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
