import { describe, expect, it } from 'vitest';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import type { PageMetrics } from '../../../src/modules/search-console/engine/opportunities';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import { searchAwareRecommendations } from '../../../src/modules/seo-improvement-strategist/engine/searchAware';
import { doc, pageFor, prose } from '../../strategist-helpers';

const kb = getKnowledgeBase();
const URL_ = 'https://www.homzrealtor.com/project-listing/gurgaon/sectors/sector-21';
const DESC = 'Sector 21, Gurgaon (Gurugram). 3 projects, 3 ready to move. Nearest metro: Cyber City station, 2.4 km.';
const q = (query: string, impressions: number) => ({ query, impressions, clicks: 0, ctr: 0, position: 5.4 });
const metrics = (impressions = 152): PageMetrics => ({ url: URL_, clicks: 0, impressions, ctr: 0, position: 5.4, prev: null, queries: [q('sector 21 gurgaon pin code', 30), q('gurgaon sector 21 pin code', 15), q('pin code sector 21 gurgaon', 7)] });
const page = (body: string, description = DESC) => pageFor(doc({ title: 'Sector 21 Gurgaon projects', h1: 'Sector 21, Gurgaon', description, body: `<p>${prose(8, 'sector 21')}</p>${body}` }), URL_);
const WITH = '<p>Sector 21 is a residential sector of Gurgaon. Pin code 122016 covers the area and its society blocks.</p>';
const source = { auditId: 'a1', siteAuditId: null, knowledgeBaseVersion: kb.version, scoringVersion: null, auditedAt: null };
const plan = (p: ReturnType<typeof page>, searchConsole?: { pages: PageMetrics[]; days: number | null }) =>
  buildImprovementPlan({ mode: 'page', pages: [p], siteSummary: null, source, userContext: {}, options: { useAi: false, research: false }, now: Date.parse('2026-11-18T00:00:00Z'), searchConsole });

describe('search-aware recommendations', () => {
  it('(a) proposes a description with the pin code fact taken from the page', () => {
    const p = page(WITH);
    const r = searchAwareRecommendations(p, metrics()).filter((x) => x.affectedComponent === '<meta name="description">');
    expect(r).toHaveLength(1);
    const v = r[0]!.guidance!.proposedValue!;
    expect(v).toContain('122016');
    expect(v.length).toBeGreaterThanOrEqual(90);
    expect(v.length).toBeLessThanOrEqual(160);
    expect(v).toContain('Nearest metro');
    const pageWords = new Set(p.report.extracted.mainContent.text!.toLowerCase().split(/[^a-z0-9]+/));
    for (const w of 'Pin code 122016'.toLowerCase().split(' ')) expect(pageWords.has(w)).toBe(true);
    expect(r[0]!.title).toMatch(/pin code/);
    expect(r[0]!.category).toBe('metadata_improvement');
  });

  it('through the plan: one recommendation with the Search Console sentence', async () => {
    const p = page(WITH);
    const r = await plan(p, { pages: [metrics()], days: 28 });
    const s = r.recommendations.filter((x) => x.title.includes('Mention "pin code"'));
    expect(s).toHaveLength(1);
    expect(s[0]!.priorityReason).toContain('152 impressions and 0 clicks');
    expect(s[0]!.guidance.proposedValue).toContain('122016');
  });

  it('(b) nothing when the page does not answer the term', () => {
    expect(searchAwareRecommendations(page('<p>Sector 21 is a residential sector of Gurgaon with parks and schools nearby.</p>'), metrics())).toEqual([]);
  });

  it('(c) nothing when the meta description already has the term', () => {
    expect(searchAwareRecommendations(page(WITH, 'Sector 21, Gurgaon. Pin code 122016. 3 projects, 3 ready to move. Nearest metro: Cyber City station.'), metrics()).some((x) => x.affectedComponent === '<meta name="description">')).toBe(false);
  });

  it('(d) nothing under 20 impressions', () => {
    const m = { ...metrics(19), queries: [q('sector 21 gurgaon pin code', 10), q('gurgaon sector 21 pin code', 9)] };
    expect(searchAwareRecommendations(page(WITH), m)).toEqual([]);
  });

  it('(e) without a Search Console context the plan has no such recommendation', async () => {
    const r = await plan(page(WITH));
    expect(r.recommendations.some((x) => x.title.includes('Mention "'))).toBe(false);
  });

  const withTitle = (title: string, body = WITH) => pageFor(doc({ title, h1: 'Sector 21, Gurgaon', description: DESC, body: `<p>${prose(8, 'sector 21')}</p>${body}` }), URL_);
  const titleRec = (p: ReturnType<typeof page>, existing: { affectedComponent?: string }[] = []) => searchAwareRecommendations(p, metrics(), existing).find((x) => x.affectedComponent === '<title>');
  const answerRec = (p: ReturnType<typeof page>) => searchAwareRecommendations(p, metrics()).find((x) => x.evidence.affectedSection === 'top of page');

  it('(f) proposes the title plus the term in Title Case, grounded in the page', () => {
    const r = titleRec(withTitle('Sector 21 Gurgaon projects'))!;
    expect(r.category).toBe('metadata_improvement');
    expect(r.guidance!.currentValue).toBe('Sector 21 Gurgaon projects');
    expect(r.guidance!.proposedValue).toBe('Sector 21 Gurgaon projects | Pin Code');
    expect(r.guidance!.proposalBasis).toContain('Pin code 122016');
  });

  it('(g) no title recommendation when it would exceed 65 characters, already has the term, or one exists', () => {
    expect(titleRec(withTitle('Sector 21 Gurgaon residential projects, plans and prices overview'))).toBeUndefined();
    expect(titleRec(withTitle('Sector 21 Gurgaon pin code and projects'))).toBeUndefined();
    expect(titleRec(withTitle('Sector 21 Gurgaon projects'), [{ affectedComponent: '<title>' }])).toBeUndefined();
  });

  it('(h) answer block: one short sentence made only of the H1, the term and the verbatim fact', () => {
    const p = withTitle('Sector 21 Gurgaon projects');
    const r = answerRec(p)!;
    expect(r.category).toBe('content_addition');
    const v = r.guidance!.proposedValue!;
    expect(v).toBe('Sector 21, Gurgaon pin code: 122016.');
    expect(v.length).toBeLessThanOrEqual(120);
    expect(p.report.extracted.mainContent.text!).toContain('122016');
    expect(r.guidance!.proposalBasis).toContain('Pin code 122016');
    expect(r.title).toBe('Answer "pin code" at the top of the page');
  });

  it('(i) no answer block without a clean fact or an H1; at most 3 per page', () => {
    expect(answerRec(withTitle('Sector 21 Gurgaon projects', '<p>Sector 21 is a residential sector. The pin code is shown on the pin code page of the postal site.</p>'))).toBeUndefined();
    const noH1 = pageFor(doc({ title: 'Sector 21 Gurgaon projects', h1: null, description: DESC, body: `<p>${prose(8, 'sector 21')}</p>${WITH}` }), URL_);
    expect(answerRec(noH1)).toBeUndefined();
    expect(searchAwareRecommendations(withTitle('Sector 21 Gurgaon projects'), metrics()).length).toBeLessThanOrEqual(3);
  });
});
