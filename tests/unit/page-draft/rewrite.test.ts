import { describe, expect, it } from 'vitest';
import { fleschEase, rewriteCandidates, runRewriteAi, validateRewrite } from '../../../src/modules/page-draft-generator/ai/rewriteAi';
import { emptyAi } from '../../../src/modules/page-draft-generator/ai/draftAi';
import { allowedTypes, draftDeterministic } from '../../../src/modules/page-draft-generator/engine/deterministic';
import { repeatedTerm, rewriteKind } from '../../../src/modules/page-draft-generator/engine/rewriteRule';
import { applyChanges, normalizeHtml } from '../../../src/modules/draft-reauditor/engine/applyChanges';
import type { LLMProvider } from '../../../src/modules/content-generation/providers/interfaces';

const SPAM_BEFORE = 'The office market is growing. Office space near the metro is in demand. A new office tower offers 26000 sq ft of office area with parking. Tenants want office layouts that stay flexible for years to come.' + ' Nearby shops, cafes and schools make daily life easy for staff and visitors alike, and the main road connects the area to the airport and to the wider city.';
const HARD_BEFORE = 'Notwithstanding considerable infrastructural development, prospective purchasers frequently underestimate the multifaceted considerations associated with the acquisition of residential accommodation in rapidly urbanising metropolitan peripheries, particularly regarding 3 distinct regulatory requirements.';

const rec = (ruleId: string, extra: Record<string, unknown> = {}) => ({ id: 'REC-001', pageUrl: 'https://e.test/p', title: 't', category: 'user_experience', issue: 'The term "office" makes up 8.9% of the text.', scope: 'page', status: 'approved', evidence: { sourceRuleIds: [ruleId], observed: 'The term "office" makes up 8.9% of the text (20 times)' }, guidance: { links: [] }, ...extra }) as any;

describe('rewrite rules', () => {
  it('recognises keyword-stuffing and readability recommendations and sends them to the rewrite stage only', () => {
    expect(rewriteKind(rec('SPM-001'))).toBe('spam');
    expect(rewriteKind(rec('AIO-004'))).toBe('readability');
    expect(rewriteKind(rec('ONP-002'))).toBeNull();
    expect(repeatedTerm(rec('SPM-001'))).toBe('office');
    expect(allowedTypes(rec('SPM-001'))).toEqual([]);
    const out = draftDeterministic(rec('SPM-001'), []);
    expect(out).toMatchObject({ needsAi: true, rewrite: true, changes: [] });
  });
  it('picks single sentences: the ones that repeat the term most, or the hardest to read', () => {
    const long = 'A new office tower offers 26000 sq ft of office area with parking.';
    const c = rewriteCandidates(SPAM_BEFORE, 'spam', 'office');
    expect(c[0]).toBe(long);
    expect(c.every((x) => /office/i.test(x))).toBe(true);
    expect(rewriteCandidates(HARD_BEFORE, 'readability', null)).toEqual([HARD_BEFORE]);
    expect(rewriteCandidates('Short one. Another short line here that is easy to read.', 'readability', null)).toEqual([]);
  });
});

describe('validateRewrite refuses anything that changes the facts', () => {
  it('accepts a real fix for repetition that keeps every figure', () => {
    const after = 'The market is growing. Space near the metro is in demand. A new tower offers 26000 sq ft with parking. Tenants want layouts that stay flexible for years to come. Nearby shops, cafes and schools make daily life easy for staff and visitors alike, and the main road connects the area to the airport and to the wider city.';
    expect(validateRewrite(SPAM_BEFORE, after, 'spam', 'office')).toBeNull();
  });
  it('refuses a rewrite that still repeats the term, changes a number, adds a name or a web address', () => {
    expect(validateRewrite(SPAM_BEFORE, SPAM_BEFORE.replace('Tenants', 'Renters'), 'spam', 'office')).toMatch(/still uses/);
    expect(validateRewrite(SPAM_BEFORE, 'The market is growing. Space near the metro is in demand. A new tower offers 30000 sq ft with parking. Tenants want layouts that stay flexible for years to come. Nearby shops, cafes and schools make daily life easy for staff and visitors alike, and the main road connects the area to the airport and to the wider city.', 'spam', 'office')).toMatch(/numbers/);
    expect(validateRewrite(SPAM_BEFORE, 'The market is growing. Space near the metro is in demand. A new tower by Godrej offers 26000 sq ft with parking. Tenants want layouts that stay flexible for years to come. Nearby shops, cafes and schools make daily life easy for staff and visitors alike, and the main road connects the area to the airport and to the wider city.', 'spam', 'office')).toMatch(/name or term/);
    expect(validateRewrite(SPAM_BEFORE, 'The market is growing. Space near the metro is in demand. See www.example.com for 26000 sq ft with parking. Tenants want layouts that stay flexible for years to come. Nearby shops, cafes and schools make daily life easy for staff and visitors alike, and the main road connects the area to the airport and to the wider city.', 'spam', 'office')).toMatch(/web address/);
  });
  it('requires a real readability gain, not just different words', () => {
    expect(fleschEase('The cat sat. The dog ran. We had fun.')).toBeGreaterThan(fleschEase(HARD_BEFORE));
    expect(validateRewrite(HARD_BEFORE, HARD_BEFORE.replace('Notwithstanding', 'Despite'), 'readability', null)).toMatch(/easier|longer|names|words/);
  });
});

const provider = (rewrites: unknown[]): LLMProvider => ({
  name: 'fake', model: 'fake-1', synthetic: false,
  generateText: async () => { throw new Error('unused'); },
  generateStructuredOutput: async (req) => ({ data: req.schema.parse({ rewrites, notes: [] }) as never, provider: 'fake', model: 'fake-1', usage: { inputTokens: 5, outputTokens: 5 }, attempts: 1, fromCache: false }),
});
const page = (text: string) => ({ url: 'https://e.test/p', report: { extracted: { mainContent: { text }, seo: {}, headings: { items: [] } } } }) as any;

describe('runRewriteAi', () => {
  const text = SPAM_BEFORE;
  const sentence = 'A new office tower offers 26000 sq ft of office area with parking.';
  it('returns a verified rewrite as a rewrite_text change with the original sentence as `before`', async () => {
    const after = 'A new tower offers 26000 sq ft with parking.';
    const usage = emptyAi(true, provider([]));
    const out = await runRewriteAi(page(text), rec('SPM-001'), usage, provider([{ index: 1, after }]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'rewrite_text', before: sentence, after, origin: 'ai' });
    expect(out[0]!.basis).toMatch(/uses "office" 2 times; the rewrite uses it 0 times/);
    expect(usage.accepted).toBe(1);
  });
  it('drops a rewrite that breaks the rules and says why', async () => {
    const usage = emptyAi(true, provider([]));
    const out = await runRewriteAi(page(text), rec('SPM-001'), usage, provider([{ index: 1, after: 'A new tower offers 90000 sq ft with parking.' }]));
    expect(out).toEqual([]);
    expect(usage.rejected[0]!.reason).toMatch(/numbers|still uses/);
  });
});

describe('Module 4 applies a rewrite to the page copy', () => {
  const html = normalizeHtml(`<html><head><title>t</title></head><body><main><p>${SPAM_BEFORE}</p><p>Other text stays.</p></main></body></html>`);
  const after = 'The market is growing. Space near the metro is in demand.';
  it('replaces the passage in place and leaves the rest alone', () => {
    const r = applyChanges(html, [{ id: 'CHG-001', recommendationId: 'REC-001', type: 'rewrite_text', target: null, before: SPAM_BEFORE, after }]);
    expect(r.applied[0]).toMatchObject({ applied: true });
    expect(r.html).toContain(after);
    expect(r.html).not.toContain('office tower');
    expect(r.html).toContain('Other text stays.');
  });
  it('refuses when the passage is split by a link, and when it is not there', () => {
    const split = normalizeHtml(`<html><body><p>The office market is <a href="/x">growing</a>. Office space near the metro is in demand.</p></body></html>`);
    const a = applyChanges(split, [{ id: 'CHG-001', recommendationId: 'REC-001', type: 'rewrite_text', target: null, before: 'The office market is growing. Office space near the metro is in demand.', after }]);
    expect(a.applied[0]!.applied).toBe(false);
    const b = applyChanges(html, [{ id: 'CHG-001', recommendationId: 'REC-001', type: 'rewrite_text', target: null, before: 'A passage that is not here at all, with enough words to look real.', after }]);
    expect(b.applied[0]!.applied).toBe(false);
  });
});
