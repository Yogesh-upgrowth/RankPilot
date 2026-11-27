import { describe, expect, it } from 'vitest';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import { summarizeSite, type PageOutcome } from '../../../src/modules/seo-auditor/services/siteSummary';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import type { PageInput } from '../../../src/modules/seo-improvement-strategist/engine/util';
import type { PageMetrics } from '../../../src/modules/search-console/engine/opportunities';
import { recommendationSchema } from '../../../src/modules/seo-improvement-strategist/types';
import { doc, pageFor, prose } from '../../strategist-helpers';

const kb = getKnowledgeBase();
const NOW = Date.parse('2026-11-18T00:00:00Z');
const source = { auditId: 'a1', siteAuditId: null, knowledgeBaseVersion: kb.version, scoringVersion: null, auditedAt: null };
const U = (p: string) => `https://example.test${p}`;
const summary = (pages: PageInput[]) => summarizeSite(pages.map((p): PageOutcome => ({ auditId: p.auditId, url: p.url, status: 'completed', report: p.report })), kb);
const plan = (pages: PageInput[], searchConsole?: { pages: PageMetrics[]; days: number | null }) =>
  buildImprovementPlan({ mode: pages.length > 1 ? 'site' : 'page', pages, siteSummary: pages.length > 1 ? summary(pages) : null, source, userContext: {}, options: { useAi: false, research: false }, now: NOW, searchConsole });

describe('shared template image with the same alt problem', () => {
  const page = (i: number, withLogo: boolean) =>
    pageFor(doc({ title: `Topic ${i} guide`, h1: `Topic ${i} guide`, body: `${withLogo ? '<img src="/assets/logo.png">' : ''}<h2>Overview ${i}</h2><p>${prose(8, `topic ${i}`)}</p>` }), U(`/p${i}`));
  const pages = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => page(i, i <= 3));

  it('reports the shared logo once, site-wide, listing every affected page, and drops the per-page copies', async () => {
    const r = await plan(pages);
    const alt = r.recommendations.filter((x) => x.category === 'image_alt_text');
    expect(alt).toHaveLength(1);
    expect(alt[0]!.scope).toBe('site');
    expect(alt[0]!.affectedUrls.sort()).toEqual([U('/p1'), U('/p2'), U('/p3')]);
    expect(alt[0]!.title).toMatch(/logo\.png/);
  });

  it('keeps per-page items when the image is on fewer than 3 pages', async () => {
    const two = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => page(i, i <= 2));
    const r = await plan(two);
    expect(r.recommendations.filter((x) => x.category === 'image_alt_text' && x.scope === 'site')).toHaveLength(0);
    expect(r.recommendations.filter((x) => x.category === 'image_alt_text' && x.scope === 'page').length).toBe(2);
  });
});

describe('Search Console numbers in a plan', () => {
  const p = pageFor(doc({ title: null, description: null, h1: 'Verified flats guide', body: `<h2>Overview</h2><p>${prose(6)}</p>` }), U('/flats'));
  const metrics: PageMetrics = { url: U('/flats/'), clicks: 0, impressions: 152, ctr: 0, position: 8.4, prev: null, queries: [{ query: 'flats sector 56', clicks: 0, impressions: 90, ctr: 0, position: 8, }, { query: 'verified flats', clicks: 0, impressions: 40, ctr: 0, position: 9 }, { query: 'a', clicks: 0, impressions: 5, ctr: 0, position: 9 }, { query: 'b', clicks: 0, impressions: 1, ctr: 0, position: 9 }] };

  it('changes nothing without a snapshot', async () => {
    const r = await plan([p]);
    expect(r.recommendations.every((x) => x.evidence.searchConsole === undefined)).toBe(true);
  });

  it('adds evidence and a plain sentence, and moves items at most one tier', async () => {
    const base = await plan([p]);
    const r = await plan([p], { pages: [metrics], days: 90 });
    const order = ['critical', 'high', 'medium', 'low', 'optional'];
    expect(r.recommendations.length).toBe(base.recommendations.length);
    for (const rec of r.recommendations) {
      expect(recommendationSchema.safeParse(rec).success).toBe(true);
      expect(rec.evidence.searchConsole).toMatchObject({ impressions: 152, clicks: 0, days: 90 });
      expect(rec.evidence.searchConsole!.topQueries).toEqual(['flats sector 56', 'verified flats', 'a']);
      expect(rec.priorityReason).toContain('This page had 152 impressions and 0 clicks in the last 90 days.');
      const before = base.recommendations.find((b) => b.title === rec.title)!;
      expect(order.indexOf(before.priority) - order.indexOf(rec.priority)).toBeGreaterThanOrEqual(0);
      expect(order.indexOf(before.priority) - order.indexOf(rec.priority)).toBeLessThanOrEqual(1);
    }
  });
});
