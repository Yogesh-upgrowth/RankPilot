import { describe, expect, it } from 'vitest';
import type { LLMProvider, LLMStructuredRequest } from '../../../src/modules/content-generation/providers/interfaces';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import { runDraftAi, validateAiChange, emptyAi } from '../../../src/modules/page-draft-generator/ai/draftAi';
import { buildPreview } from '../../../src/modules/page-draft-generator/engine/assemble';
import { draftDeterministic } from '../../../src/modules/page-draft-generator/engine/deterministic';
import type { PageChange } from '../../../src/modules/page-draft-generator/types';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import type { PageInput } from '../../../src/modules/seo-improvement-strategist/engine/util';
import type { ImprovementPlanReport, Recommendation } from '../../../src/modules/seo-improvement-strategist/types';
import { doc, pageFor, prose } from '../../strategist-helpers';

const kb = getKnowledgeBase();
const source = { auditId: 'a1', siteAuditId: null, knowledgeBaseVersion: kb.version, scoringVersion: null, auditedAt: null };
const plan = (pages: PageInput[]): Promise<ImprovementPlanReport> =>
  buildImprovementPlan({ mode: pages.length > 1 ? 'site' : 'page', pages, siteSummary: null, source, userContext: {} as any, options: { useAi: false, research: false }, now: Date.parse('2026-11-18T00:00:00Z') });
const U = (p: string) => `https://example.test${p}`;

const fake = (respond: (req: LLMStructuredRequest<unknown>) => unknown, o: { synthetic?: boolean } = {}): LLMProvider => ({
  name: 'fake',
  model: 'fake-1',
  synthetic: o.synthetic ?? false,
  generateText: async () => { throw new Error('unused'); },
  generateStructuredOutput: async (req) => ({ data: req.schema.parse(respond(req as LLMStructuredRequest<unknown>)) as never, provider: 'fake', model: 'fake-1', usage: { inputTokens: 100, outputTokens: 50 }, attempts: 1, fromCache: false }),
});

const thin = pageFor(doc({ h1: 'Registration guide', body: `<h2>Registration process</h2><p>${prose(3)}</p><h2>Overview</h2><p>Short.</p>` }), U('/guide'));
const item = (o: Record<string, unknown>) => ({ type: 'insert_section', target: 'Overview', after: 'Explain what this part covers, using the steps above. [ADD: your fee schedule]', basis: 'Short.', placeholders: ['[ADD: your fee schedule]'], confidence: 0.9, ...o }) as never;
const find = (r: ImprovementPlanReport, f: (x: Recommendation) => boolean) => r.recommendations.find(f)!;

describe('AI request size', () => {
  it('keeps one call under a free service\'s per-minute budget even for a long page with many approved changes', async () => {
    const long = pageFor(doc({ h1: 'Registration guide', body: Array.from({ length: 60 }, (_, i) => `<h2>Section ${i} about registration</h2><p>${prose(40)}</p>`).join('') }), U('/long'));
    const r = await plan([thin]);
    const base = find(r, (x) => x.category === 'content_addition');
    const recs = Array.from({ length: 6 }, (_, i) => ({ ...base, id: `REC-${i + 1}`, issue: 'x'.repeat(900), recommendedAction: 'y'.repeat(900) }));
    let size = 0;
    const provider = fake((req) => { size = String(req.system).length + String(req.prompt).length; return { changes: [], notes: [] }; });
    await runDraftAi(long, recs, 'b'.repeat(600), emptyAi(true, provider), provider, 'c'.repeat(9000));
    // about 3 characters to a token, plus the reply budget, stays under 8,000
    expect(Math.ceil(size / 3) + 1500).toBeLessThan(8000);
  });
});

describe('rules-based drafting', () => {
  it('turns the plan\'s own metadata proposals into traceable changes and nothing more', async () => {
    const p = pageFor(doc({ title: null, description: null, h1: 'Gurgaon property guide', body: `<p>${prose(5)}</p>` }), U('/messy'));
    const r = await plan([p]);
    const t = draftDeterministic(find(r, (x) => x.affectedComponent === '<title>'), [p]);
    expect(t.changes).toHaveLength(1);
    const c = t.changes[0]!;
    expect(c).toMatchObject({ type: 'replace_title', origin: 'deterministic', target: '<title>' });
    expect(c.after).toBe(find(r, (x) => x.affectedComponent === '<title>').guidance.proposedValue);
    expect(c.basis).toMatch(/page/i);
    expect(c.recommendationId).toMatch(/^REC-\d+$/);
  });

  it('writes a developer ticket for technical work instead of page text', async () => {
    const p = pageFor(doc({ head: '<meta name="robots" content="noindex">', body: `<p>${prose(5)}</p>` }), U('/hidden'));
    const rec = find(await plan([p]), (x) => x.category === 'technical_seo' && x.priority === 'critical');
    const out = draftDeterministic(rec, [p]);
    expect(out.changes[0]).toMatchObject({ type: 'developer_task' });
    expect(out.changes[0]!.after).toMatch(/Problem:[\s\S]*Fix:[\s\S]*How to verify:/);
  });

  it('inserts an internal link only into a sentence that exists on the source page, using words already there', async () => {
    const home = pageFor(doc({ h1: 'Home loans', body: `<p>${prose(4)} Read about Stamp duty calculator Gurgaon before you buy, and see our Property registration process in Haryana.</p>` }), U('/'));
    const duty = pageFor(doc({ title: 'Stamp duty calculator Gurgaon | Brand', h1: 'Stamp duty calculator Gurgaon', body: `<p>${prose(6)}</p>` }), U('/stamp-duty'));
    const reg = pageFor(doc({ h1: 'Property registration process in Haryana', body: `<p>${prose(5)} Use the Stamp duty calculator Gurgaon first.</p>` }), U('/registration'));
    const pages = [home, duty, reg];
    const r = await plan(pages);
    const changes = r.recommendations.filter((x) => x.category === 'internal_linking').flatMap((x) => draftDeterministic(x, pages).changes);
    expect(changes.length).toBeGreaterThan(0);
    for (const c of changes) {
      expect(c.type).toBe('insert_link');
      const src = pages.find((x) => x.url === c.pageUrl)!;
      expect(src.report.extracted.mainContent.text.toLowerCase()).toContain(c.before!.toLowerCase());
      expect(c.after).toMatch(/\[[^\]]+\]\(https:\/\/example\.test\/[^)]*\)/);
      expect(c.after.replace(/\[([^\]]+)\]\([^)]*\)/, '$1')).toBe(c.before); // the only difference is the link markup
      expect(pages.map((x) => x.url)).toContain(c.target);
    }
  });

  it('refuses what cannot be drafted safely, and says why', async () => {
    const p = pageFor(doc({ h1: 'Launch news', body: `<p>${prose(4)} The new tower will open in 2022 and the latest prices apply as of 2021.</p><img src="/a.jpg" alt="image"><img src="/b.jpg" alt="img_001.jpg">` }), U('/news'));
    const r = await plan([p]);
    const outdated = find(r, (x) => x.requiresResearch);
    expect(draftDeterministic(outdated, [p])).toMatchObject({ changes: [], notDrafted: expect.stringMatching(/verified source/) });
    const alt = r.recommendations.find((x) => x.category === 'image_alt_text');
    if (alt) expect(draftDeterministic(alt, [p]).notDrafted).toMatch(/cannot see images/);
  });
});

describe('AI draft validation (a hostile model gets nowhere)', () => {
  let rec: Recommendation;
  const get = async () => { rec ??= find(await plan([thin]), (x) => x.category === 'content_addition'); return rec; };

  it('accepts a grounded section, caps confidence and labels it AI', async () => {
    const v = validateAiChange(item({}), await get(), thin, undefined);
    expect('change' in v && v.change).toMatchObject({ type: 'insert_section', origin: 'ai', target: 'Overview', placement: 'After the section "Overview"', confidence: 0.7 });
    expect('change' in v && v.change.placeholders).toEqual(['[ADD: your fee schedule]']);
  });
  it.each([
    ['a basis that is not on the page', { basis: 'This sentence is nowhere on the page at all.' }, /basis is not a passage/],
    ['a URL', { after: 'Read more at https://spam.example/offer today for details.' }, /URL/],
    ['a figure the page does not have', { after: 'We have 25 years of experience handling these cases.' }, /figure "25"/],
    ['a statistic claim', { after: 'According to experts, this is the best approach here.' }, /claim/],
    ['a heading that is not on the page', { target: 'Pricing' }, /not on the page/],
    ['a type the recommendation does not allow', { type: 'replace_title', after: 'A new title' }, /not allowed/],
    ['a section that is too long', { after: Array.from({ length: 200 }, () => 'word').join(' ') }, /longer than 160/],
  ])('refuses %s', async (_n, patch, why) => {
    const v = validateAiChange(item(patch), await get(), thin, undefined);
    expect('reason' in v && v.reason).toMatch(why);
  });
  it('allows a number the owner supplied in the business context', async () => {
    const v = validateAiChange(item({ after: 'Our office handles 25 registrations a week.' }), await get(), thin, 'We handle 25 registrations a week.');
    expect('change' in v).toBe(true);
  });
});

describe('AI stage runner', () => {
  it('keeps the valid change, records the refused ones with reasons and counts tokens', async () => {
    const rec = find(await plan([thin]), (x) => x.category === 'content_addition');
    const usage = emptyAi(true);
    const made = await runDraftAi(thin, [rec], undefined, usage, fake(() => ({ changes: [{ ...(item({}) as object), recommendationId: rec.id }, { ...(item({ after: 'See https://x.example now please.' }) as object), recommendationId: 'REC-999' }], notes: [] })));
    expect(made).toHaveLength(1);
    expect(usage).toMatchObject({ ran: true, proposed: 2, accepted: 1, provider: 'fake', inputTokens: 100, outputTokens: 50 });
    expect(usage.rejected[0]!.reason).toMatch(/not requested/);
  });
  it('never uses synthetic (mock) output', async () => {
    const rec = find(await plan([thin]), (x) => x.category === 'content_addition');
    const usage = emptyAi(true);
    expect(await runDraftAi(thin, [rec], undefined, usage, fake(() => ({ changes: [{ ...(item({}) as object), recommendationId: rec.id }], notes: [] }), { synthetic: true }))).toEqual([]);
    expect(usage.note).toMatch(/never used as a draft/);
  });
  it('survives a failing provider', async () => {
    const rec = find(await plan([thin]), (x) => x.category === 'content_addition');
    const usage = emptyAi(true);
    const bad: LLMProvider = { ...fake(() => ({})), generateStructuredOutput: async () => { throw new Error('boom sk-abcdefghijklmnopqrstuvwxyz123456'); } };
    expect(await runDraftAi(thin, [rec], undefined, usage, bad)).toEqual([]);
    expect(usage.ran).toBe(false);
    expect(usage.note).toMatch(/AI stage failed/);
    expect(usage.note).not.toMatch(/sk-abcdef/);
  });
});

describe('preview', () => {
  const ch = (o: Partial<PageChange>): PageChange => ({ id: 'CHG-001', recommendationId: 'REC-001', pageUrl: thin.url, type: 'insert_section', target: 'Overview', before: null, after: 'Added text for the overview.', placement: 'After the section "Overview"', origin: 'ai', basis: 'b', placeholders: [], confidence: 0.6, status: 'proposed', ...o });
  it('shows inserted text after the named heading, marked and traceable, and drops rejected changes', () => {
    const p = buildPreview(thin, [ch({}), ch({ id: 'CHG-002', type: 'rename_heading', target: 'Overview', before: 'Overview', after: 'What the registration covers', recommendationId: 'REC-002', origin: 'deterministic' })]);
    expect(p).toMatch(/~~Overview~~ → What the registration covers/);
    expect(p).toMatch(/NEW \(CHG-001 · REC-001 · AI draft, review before use\)/);
    expect(p.indexOf('Added text for the overview.')).toBeGreaterThan(p.indexOf('Overview'));
    const rejected = buildPreview(thin, [ch({ status: 'rejected' })]);
    expect(rejected).not.toContain('Added text for the overview.');
  });
});
