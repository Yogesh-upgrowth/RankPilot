import { describe, expect, it } from 'vitest';
import { generatedContentSchema, outlineSchema } from '../../../src/modules/content-generation/schemas';
import { buildSnapshot, assertTransition, diffSnapshots, toContract } from '../../../src/modules/content-generation/services/generationService';
import { suggestInternalLinks } from '../../../src/modules/content-generation/services/internalLinking';
import type { PageRef } from '../../../src/modules/content-generation/services/context';
import { inferContentType, scoreTopic } from '../../../src/modules/content-generation/services/topicSelection';
import { getTemplate } from '../../../src/modules/content-generation/templates';
import { BRIEF_TRANSITIONS, CONTENT_SCHEMA_VERSION, CONTENT_TRANSITIONS, CONTENT_TYPES } from '../../../src/modules/content-generation/types';
import { sanitizeText, slugify } from '../../../src/modules/content-generation/utils/text';

describe('content status workflow', () => {
  it('allows the documented lifecycle and nothing else', () => {
    const path = ['generating', 'content_generated', 'quality_checked', 'pending_review', 'approved'] as const;
    for (let i = 0; i < path.length - 1; i++) expect(() => assertTransition(path[i], path[i + 1])).not.toThrow();
    expect(() => assertTransition('generating', 'approved')).toThrow(/cannot move/);
    expect(() => assertTransition('content_generated', 'approved')).toThrow(/cannot move/);
    expect(() => assertTransition('pending_review', 'generating')).toThrow(/cannot move/);
  });

  it('supports rejected, needs_revision, archived and failed, and archived is terminal', () => {
    for (const to of ['rejected', 'needs_revision', 'archived'] as const) expect(() => assertTransition('pending_review', to)).not.toThrow();
    expect(() => assertTransition('generating', 'failed')).not.toThrow();
    expect(CONTENT_TRANSITIONS.archived).toEqual([]);
    expect(() => assertTransition('archived', 'pending_review')).toThrow();
  });

  it('reports the allowed transitions in the error details', () => {
    try {
      assertTransition('rejected', 'approved');
      expect.unreachable();
    } catch (e: any) {
      expect(e.statusCode).toBe(409);
      expect(e.code).toBe('INVALID_STATUS_TRANSITION');
      expect(e.details.allowed).toContain('needs_revision');
    }
  });

  it('keeps brief transitions consistent', () => {
    expect(BRIEF_TRANSITIONS.brief_generated).toContain('approved');
    expect(BRIEF_TRANSITIONS.generating).not.toContain('approved');
  });
});

describe('sanitisation', () => {
  it('strips scripts, tags, comments and script-bearing links but keeps markdown', () => {
    const dirty = 'Hello <b>bold</b><script>alert(1)</script> [x](javascript:alert(1)) <!-- c --> **kept** <img src=x onerror=alert(1)>\n- item';
    const clean = sanitizeText(dirty);
    expect(clean).not.toMatch(/<|alert\(1\)|javascript:/);
    expect(clean).toContain('**kept**');
    expect(clean).toContain('- item');
  });

  it('slugifies', () => {
    expect(slugify('Best Running Shoes & Gear (2026)!')).toBe('best-running-shoes-and-gear-2026');
  });
});

describe('snapshot building and versions', () => {
  const draft = { title: 'T <i>x</i>', seoTitle: 's', metaDescription: 'm', slug: 'My Slug!', introduction: 'i', sections: [{ heading: 'H', level: 2, content: 'c <script>x</script>', role: null }, { id: 's1', heading: 'H2', level: 3, content: 'c2' }], conclusion: 'c', faqs: [{ question: 'q?', answer: 'a' }], extras: { specifications: [{ name: 'W', value: '1' }, { name: 2, value: 3 }] }, claimsToVerify: [] };

  it('assigns stable unique section and FAQ ids, sanitises text and keeps only valid specs', () => {
    const s = buildSnapshot(draft, 'product');
    expect(s.sections.map((x) => x.id)).toEqual(['s2', 's1']); // the supplied id s1 is kept, the new one skips it
    expect(s.faqs[0].id).toBe('f1');
    expect(s.title).toBe('T x');
    expect(s.sections[0].content).not.toContain('<script');
    expect(s.slug).toBe('my-slug');
    expect(s.extras.specifications).toEqual([{ name: 'W', value: '1' }]);
  });

  it('diffs two snapshots by section', () => {
    const a = buildSnapshot(draft, 'article');
    const b = { ...a, introduction: 'changed', sections: [a.sections[0], { ...a.sections[1], content: 'edited' }, { id: 's9', heading: 'New', level: 2 as const, content: 'n', role: null }] };
    const d = diffSnapshots(a, b);
    expect(d.identical).toBe(false);
    expect(d.fields.map((f) => f.field)).toEqual(['introduction']);
    expect(d.sections).toEqual(expect.arrayContaining([{ id: 's9', change: 'added', heading: 'New' }, { id: 's1', change: 'changed', heading: 'H2' }]));
    expect(diffSnapshots(a, a).identical).toBe(true);
  });
});

describe('output contract', () => {
  it('serialises to the versioned GeneratedSeoContent shape without secrets or prompts', () => {
    const doc: any = {
      _id: 'c1', projectId: 'p1', researchId: 'r1', briefId: 'b1', contentType: 'blog_article', purpose: 'new_content', sourcePageId: null,
      title: 'T', slug: 't', seoTitle: 'ST', metaDescription: 'MD', body: { introduction: 'i', sections: [{ id: 's1', heading: 'h', level: 2, content: 'c' }], conclusion: 'c' }, faqs: [], extras: {},
      internalLinks: [], claimsToVerify: [], targeting: { primaryKeyword: 'k', secondaryKeywords: [], searchIntent: 'informational', targetAudience: null, country: 'US', language: 'en', brandVoiceId: 'v' },
      quality: { status: 'passed', score: 96, issues: [{ severity: 'low', message: 'm' }, { severity: 'info', message: 'skip' }] }, status: 'pending_review', version: 2, provider: 'mock', model: 'mock-1', synthetic: true, generatedAt: new Date('2026-01-01'), statusHistory: [], usage: {},
    };
    const c: any = toContract(doc);
    expect(c.schemaVersion).toBe(CONTENT_SCHEMA_VERSION);
    expect(Object.keys(c)).toEqual(expect.arrayContaining(['contentId', 'projectId', 'researchId', 'briefId', 'metadata', 'targeting', 'body', 'faqs', 'internalLinks', 'quality', 'status', 'version', 'generatedAt']));
    expect(c.quality).toEqual({ status: 'passed', score: 96, issues: ['low: m'] });
    expect(c.generatedBy).toEqual({ provider: 'mock', model: 'mock-1', synthetic: true });
    expect(JSON.stringify(c)).not.toMatch(/apiKey|prompt|system/i);
    expect(c.targeting).not.toHaveProperty('brandVoiceId');
  });

  it('rejects malformed model output via the schemas', () => {
    expect(generatedContentSchema.safeParse({ title: 'x' }).success).toBe(false);
    expect(outlineSchema.safeParse({ title: 't', introductionPurpose: 'i', sections: [], conclusionPurpose: 'c', ctaRecommendation: 'r' }).success).toBe(false);
    const ok = generatedContentSchema.safeParse({ title: 't', seoTitle: 's', metaDescription: 'm', slug: 's', introduction: 'i', sections: [{ heading: 'h', level: 'H2', content: 'c' }], conclusion: 'c' });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.sections[0].level).toBe(2);
  });

  it('has a template for every content type, and product/case-study require supplied facts', () => {
    for (const t of CONTENT_TYPES) expect(getTemplate(t).type).toBe(t);
    expect(getTemplate('product_page').requiresFacts).toBe(true);
    expect(getTemplate('case_study').requiresFacts).toBe(true);
    expect(getTemplate('blog_article').requiresFacts).toBe(false);
  });
});

describe('topic priority scoring', () => {
  const base = { opportunityScore: 80, businessRelevance: 70, contentGap: 60, intent: 'commercial' as const, intentConfidence: 0.8, difficulty: 30, action: 'create_new' as const, pageMatch: null, contentType: 'guide' as const };

  it('is transparent: factors, effective weights summing to 100, and an explanation', () => {
    const p = scoreTopic(base);
    expect(p.factors.length).toBe(7);
    expect(p.factors.reduce((a, f) => a + f.effectiveWeight, 0)).toBeCloseTo(100, 1);
    expect(p.explanation).toMatch(/Search volume alone is never used/);
    expect(p.dataCompleteness).toBe(1);
    expect(p.score).toBeGreaterThan(0);
    expect(p.score).toBeLessThanOrEqual(100);
  });

  it('redistributes weight when data is unavailable instead of scoring it as zero', () => {
    const full = scoreTopic(base);
    const noDifficulty = scoreTopic({ ...base, difficulty: null });
    const comp = noDifficulty.factors.find((f) => f.factor === 'competition')!;
    expect(comp.available).toBe(false);
    expect(comp.effectiveWeight).toBe(0);
    expect(comp.value).toBeNull();
    expect(noDifficulty.dataCompleteness).toBeLessThan(1);
    expect(noDifficulty.factors.reduce((a, f) => a + f.effectiveWeight, 0)).toBeCloseTo(100, 1);
    expect(Math.abs(noDifficulty.score - full.score)).toBeLessThan(15); // no collapse to zero
  });

  it('does not rate a topic highly on demand alone', () => {
    const weakElse = scoreTopic({ ...base, opportunityScore: null, businessRelevance: null, contentGap: null, intent: 'uncertain', intentConfidence: null, difficulty: 95, contentType: 'case_study' });
    expect(weakElse.tier).toBe('low');
  });

  it('prefers weaker existing pages for updates and assigns tiers by score', () => {
    const weak = scoreTopic({ ...base, action: 'update_existing', pageMatch: 0.2 });
    const strong = scoreTopic({ ...base, action: 'update_existing', pageMatch: 0.9 });
    expect(weak.score).toBeGreaterThan(strong.score);
    expect(['high', 'medium', 'low']).toContain(weak.tier);
  });

  it('infers content types from cluster hints and keyword shape', () => {
    expect(inferContentType('x', 'commercial', 'category_page')).toBe('category_page');
    expect(inferContentType('how to tie running shoes', 'informational', null)).toBe('how_to_guide');
    expect(inferContentType('nike vs adidas running shoes', 'commercial', null)).toBe('comparison_article');
    expect(inferContentType('plumber near me', 'local', null)).toBe('service_page');
  });
});

describe('internal link suggestions', () => {
  const inv: PageRef[] = [
    { id: 'a', url: 'https://runfast.test/running-shoes', title: 'Best Running Shoes 2026 | Run Fast Store', h1: 'Best Running Shoes', headings: ['Lightweight running shoes'], wordCount: 800 },
    { id: 'b', url: 'https://runfast.test/trail-running-shoes', title: 'Trail Running Shoes | Run Fast Store', h1: 'Trail Running Shoes', headings: ['Grip and lugs'], wordCount: 600 },
    { id: 'c', url: 'https://runfast.test/about', title: 'About Us', h1: 'About', headings: [], wordCount: 100 },
  ];

  it('only suggests crawled URLs, with anchor, reason, score and evidence', () => {
    const out = suggestInternalLinks({ inventory: inv, keywords: ['trail running shoes'], limit: 5 });
    expect(out.length).toBeGreaterThan(0);
    const known = new Set(inv.map((p) => p.url));
    for (const l of out) {
      expect(known.has(l.destinationUrl)).toBe(true);
      expect(l.anchorText.length).toBeGreaterThan(0);
      expect(l.reason).toBeTruthy();
      expect(l.relevanceScore).toBeGreaterThan(0);
      expect(l.relevanceScore).toBeLessThanOrEqual(1);
      expect(l.evidence.length).toBeGreaterThan(0);
    }
    expect(out[0].destinationUrl).toBe('https://runfast.test/trail-running-shoes');
    expect(out.some((l) => l.destinationUrl.endsWith('/about'))).toBe(false);
  });

  it('excludes the source page and already-linked URLs', () => {
    const out = suggestInternalLinks({ inventory: inv, keywords: ['running shoes'], source: { id: 'a', url: inv[0].url }, excludeUrls: new Set(['https://runfast.test/trail-running-shoes']) });
    expect(out.map((l) => l.destinationPageId)).not.toContain('a');
    expect(out.map((l) => l.destinationPageId)).not.toContain('b');
  });

  it('returns nothing rather than inventing links when nothing is relevant', () => {
    expect(suggestInternalLinks({ inventory: inv, keywords: ['mortgage refinancing'] })).toEqual([]);
    expect(suggestInternalLinks({ inventory: [], keywords: ['running shoes'] })).toEqual([]);
  });
});
