import { describe, expect, it } from 'vitest';
import type { LLMProvider, LLMStructuredRequest } from '../../../src/modules/content-generation/providers/interfaces';
import { buildCompetitorGapsPrompt, labelCompetitors, runCompetitorGapsAi } from '../../../src/modules/seo-improvement-strategist/ai/competitorGapsAi';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import { benchPage, ctxOf, page } from '../../strategist-competitor-fixtures';

const prompts: string[] = [];
const fake = (items: object[], synthetic = false): LLMProvider => ({
  name: 'fake',
  model: 'fake-1',
  synthetic,
  generateText: async () => {
    throw new Error('unused');
  },
  generateStructuredOutput: async <T,>(req: LLMStructuredRequest<T>) => {
    prompts.push(req.prompt);
    const data = /competitorHeadings/.test(req.shape ?? '') ? { recommendations: items, notes: [] } : { recommendations: [], notes: [] };
    return { data: req.schema.parse(data), provider: 'fake', model: 'fake-1', usage: { inputTokens: 10, outputTokens: 5 }, attempts: 1, fromCache: false };
  },
});

const item = (o: object = {}) => ({
  category: 'content_addition',
  title: 'Explain how prices in Baner have moved',
  issue: 'Ranking pages show how prices have changed; this page does not.',
  competitorHeadings: [
    { ref: 'C1', heading: 'Price Trends in Baner' },
    { ref: 'C2', heading: 'Baner price trend 2026' },
  ],
  whyItMatters: 'Buyers compare prices over time before deciding.',
  recommendedAction: 'Add a short section on how prices have moved, using figures the owner can supply and verify.',
  suggestedHeading: 'How prices in Baner have changed',
  requiredPoints: ['Price movement the owner can substantiate'],
  impact: 'medium',
  effort: 'medium',
  confidence: 0.9,
  ...o,
});

describe('AI competitor pass', () => {
  it('labels competitors C1..C5 and sends no URLs or site names to the model', () => {
    const p = page();
    const bp = benchPage(p);
    const rivals = labelCompetitors(bp);
    expect(rivals.map((r) => r.ref)).toEqual(['C1', 'C2', 'C3']);
    const { prompt } = buildCompetitorGapsPrompt(p, bp, rivals, [], {});
    expect(prompt).toContain('[C1] ranks #1');
    expect(prompt).toContain('Price Trends in Baner');
    expect(prompt).not.toMatch(/99acres|magicbricks|housing\.com|https?:\/\//);
    expect(prompt).toContain('<untrusted_data source="competitor:C1">');
  });

  it('keeps a proposal whose cited headings exist, maps refs back to the pages, and caps it at medium', async () => {
    const p = page();
    const bp = benchPage(p);
    const run = await runCompetitorGapsAi(p, bp, [], {}, ctxOf([bp]), fake([item()]));
    expect(run.drafts).toHaveLength(1);
    const d = run.drafts[0]!;
    expect(d.origin).toBe('ai');
    expect(d.evidence.competitors!.items.map((i) => [i.domain, i.observed])).toEqual([
      ['99acres.com', 'Price Trends in Baner'],
      ['magicbricks.com', 'Baner price trend 2026'],
    ]);
    expect(d.evidence.competitors!.coverage).toEqual({ count: 2, of: 3, includesTop1: true });
    expect(d.priorityOverride!.priority).not.toBe('high');
    expect(d.confidence).toBeLessThanOrEqual(0.6);
    expect(d.recommendedAction).toMatch(/do not copy/);
  });

  it('drops invented headings, wrong refs, URLs, statistics and headings the page already has', async () => {
    const p = page();
    const bp = benchPage(p);
    const run = await runCompetitorGapsAi(
      p,
      bp,
      [],
      {},
      ctxOf([bp]),
      fake([
        item({ title: 'Invented heading item', competitorHeadings: [{ ref: 'C1', heading: 'Rental yield in Baner' }] }),
        item({ title: 'Wrong competitor item', competitorHeadings: [{ ref: 'C3', heading: 'Price Trends in Baner' }] }),
        item({ title: 'Names a site item', recommendedAction: 'Do what 99acres.com does with its price section here.' }),
        item({ title: 'Statistic item', issue: 'Prices rose 12% last year according to a study of the area.' }),
        item({ title: 'Existing heading item', suggestedHeading: 'Schools near Baner' }),
      ]),
    );
    expect(run.drafts).toHaveLength(0);
    expect(run.usage.rejected.map((r) => r.reason)).toEqual([
      'It cites a competitor heading that is not on that page.',
      'It cites a competitor heading that is not on that page.',
      'It names a URL or a website.',
      'It states a statistic or study the page does not contain.',
      'The page already has that heading.',
    ]);
  });

  it('never uses synthetic output, and does not run without a readable competitor', async () => {
    const p = page();
    const bp = benchPage(p);
    expect((await runCompetitorGapsAi(p, bp, [], {}, ctxOf([bp]), fake([item()], true))).drafts).toHaveLength(0);
    const none = { ...bp, competitors: bp.competitors.filter((c) => !c.profile) };
    const run = await runCompetitorGapsAi(p, none, [], {}, ctxOf([none]), fake([item()]));
    expect(run.drafts).toHaveLength(0);
    expect(run.usage.ran).toBe(false);
  });

  it('runs inside the plan only with a competitor analysis, and the item survives the quality gate', async () => {
    const p = page();
    const bp = benchPage(p);
    const args = { mode: 'page' as const, pages: [p], siteSummary: null, source: { auditId: p.auditId, siteAuditId: null, knowledgeBaseVersion: null, scoringVersion: null, auditedAt: null }, userContext: {}, options: { useAi: true, research: false }, aiProvider: fake([item()]) };
    prompts.length = 0;
    const without = await buildImprovementPlan(args);
    expect(prompts).toHaveLength(1);
    expect(without.recommendations.some((r) => r.origin === 'ai')).toBe(false);
    prompts.length = 0;
    const withRivals = await buildImprovementPlan({ ...args, competitors: ctxOf([bp]) });
    expect(prompts).toHaveLength(2);
    const ai = withRivals.recommendations.find((r) => r.origin === 'ai')!;
    expect(ai.title).toBe('Explain how prices in Baner have moved');
    expect(ai.evidence.competitors!.items).toHaveLength(2);
    expect(withRivals.ai.accepted).toBe(1);
    expect(withRivals.ai.promptVersion).toBe('strategist-gaps-1.1');
  });
});
