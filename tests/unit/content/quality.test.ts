import { describe, expect, it } from 'vitest';
import { runQualityChecks, type QualityInput } from '../../../src/modules/content-generation/services/qualityChecks';
import { checkKeywordUsage } from '../../../src/modules/content-generation/utils/keywordChecker';
import type { ContentBodySnapshot } from '../../../src/modules/content-generation/types';
import { normalizeUrl } from '../../../src/modules/content-generation/utils/text';

const para = (n: number, topic: string) => `Paragraph ${n} about ${topic}: runners should compare cushioning, weight and fit before choosing a pair, and test them on the roads they run most often.`;

const goodDoc = (): ContentBodySnapshot => ({
  title: 'Running Shoes for Beginners: How to Choose',
  slug: 'running-shoes-for-beginners',
  seoTitle: 'Running Shoes for Beginners: A Practical Guide',
  metaDescription: 'Learn how to choose running shoes as a beginner: fit, cushioning and budget explained clearly, with answers to the most common questions.',
  introduction: 'Choosing running shoes can feel overwhelming when you are new to the sport. This guide explains what matters and what does not.',
  sections: [
    { id: 's1', heading: 'What are running shoes?', level: 2, content: para(1, 'what running shoes are'), role: null },
    { id: 's2', heading: 'How to choose running shoes', level: 2, content: para(2, 'how to choose'), role: null },
    { id: 's3', heading: 'Trail running shoes', level: 3, content: para(3, 'trail running shoes'), role: null },
  ],
  conclusion: 'Take your time, try several pairs and pick the ones that feel natural on your run.',
  faqs: [{ id: 'f1', question: 'How long do running shoes last?', answer: 'Most pairs last several hundred miles, depending on your weight, surface and gait.', relatedKeyword: 'running shoes', evidence: null, targetSection: null }],
  extras: {},
  claimsToVerify: [],
});

const base = (over: Partial<QualityInput> = {}): QualityInput => ({
  content: goodDoc(),
  contentType: 'blog_article',
  primaryKeyword: 'running shoes',
  secondaryKeywords: ['trail running shoes'],
  questions: ['How long do running shoes last?'],
  briefHeadings: ['What are running shoes?', 'How to choose running shoes'],
  briefWordRange: { min: 100, max: 1800 },
  facts: [],
  internalLinks: [],
  knownUrls: new Set<string>(),
  voice: null,
  synthetic: false,
  ...over,
});

const ids = (r: ReturnType<typeof runQualityChecks>) => r.issues.map((i) => i.checkId);

describe('deterministic quality checks', () => {
  it('passes a well-formed document with no blocking issues', () => {
    const r = runQualityChecks(base({ briefWordRange: { min: 50, max: 1800 } }));
    expect(r.issues.filter((i) => ['critical', 'high'].includes(i.severity))).toEqual([]);
    expect(r.status).not.toBe('failed');
    expect(r.checksRun).toBeGreaterThan(15);
  });

  it('is deterministic for the same input', () => {
    const t = new Date('2026-01-01T00:00:00Z');
    expect(runQualityChecks(base(), t)).toEqual(runQualityChecks(base(), t));
  });

  it('flags a missing H1, missing metadata and empty sections as blocking', () => {
    const d = goodDoc();
    d.title = '';
    d.seoTitle = '';
    d.sections[1].content = '';
    const r = runQualityChecks(base({ content: d }));
    expect(ids(r)).toEqual(expect.arrayContaining(['h1-present', 'metadata-present', 'empty-section']));
    expect(r.status).toBe('failed');
    expect(r.issues.find((i) => i.checkId === 'empty-section')?.sectionId).toBe('s2');
  });

  it('validates heading hierarchy: the first section must be an H2', () => {
    const d = goodDoc();
    d.sections[0].level = 3;
    expect(ids(runQualityChecks(base({ content: d })))).toContain('heading-hierarchy');
  });

  it('requires the template roles (landing page needs benefits and a CTA)', () => {
    const d = goodDoc();
    const r = runQualityChecks(base({ content: d, contentType: 'landing_page' }));
    expect(r.issues.filter((i) => i.checkId === 'required-section').length).toBe(2);
    d.sections[0].role = 'benefits';
    d.sections[1].heading = 'Get started today';
    d.sections[1].role = 'cta';
    expect(ids(runQualityChecks(base({ content: d, contentType: 'landing_page' })))).not.toContain('required-section');
  });

  it('reports natural keyword usage locations without a density target', () => {
    const usage = checkKeywordUsage(goodDoc(), 'running shoes', ['trail running shoes', 'marathon training'], ['How long do running shoes last?']);
    expect(usage.primary).toMatchObject({ inTitle: true, inH1: true, inSeoTitle: true, inIntroduction: true, inHeadings: true });
    expect(usage.secondary.find((s) => s.keyword === 'trail running shoes')?.covered).toBe(true);
    expect(usage.secondary.find((s) => s.keyword === 'marathon training')?.covered).toBe(false);
    expect(usage.questionsCovered[0].covered).toBe(true);
  });

  it('flags content that never uses the primary keyword (off-topic) but not each missing location harshly', () => {
    const d = goodDoc();
    const off: ContentBodySnapshot = { ...d, title: 'A Guide to Footwear', seoTitle: 'Footwear guide for new athletes', metaDescription: d.metaDescription.replace(/running shoes/gi, 'footwear'), introduction: 'Intro about footwear.', sections: d.sections.map((s) => ({ ...s, heading: s.heading.replace(/running shoes/gi, 'footwear'), content: s.content.replace(/running shoes/gi, 'footwear') })), conclusion: 'Done.', faqs: [] };
    const r = runQualityChecks(base({ content: off }));
    expect(r.issues.find((i) => i.checkId === 'primary-keyword-used')?.severity).toBe('high');
  });

  it('warns when the primary keyword is stuffed', () => {
    const d = goodDoc();
    d.sections[0].content = Array(40).fill('running shoes').join(' ');
    expect(ids(runQualityChecks(base({ content: d })))).toContain('keyword-repetition');
  });

  it('detects repeated paragraphs', () => {
    const d = goodDoc();
    d.sections[1].content = d.sections[0].content;
    expect(ids(runQualityChecks(base({ content: d })))).toContain('repeated-paragraphs');
  });

  it('detects brief sections that are not addressed and questions that go unanswered', () => {
    const r = runQualityChecks(base({ briefHeadings: ['Warranty and returns policy'], questions: ['What is the return policy for sale items?'] }));
    expect(ids(r)).toEqual(expect.arrayContaining(['brief-sections', 'questions-covered']));
  });

  it('flags word counts far outside the brief range', () => {
    expect(ids(runQualityChecks(base({ briefWordRange: { min: 2000, max: 3000 } })))).toContain('word-count-low');
  });

  it('rejects internal link suggestions that are not in the crawled project', () => {
    const link = { sourcePageId: null, sourceUrl: null, destinationPageId: 'x', destinationUrl: 'https://runfast.test/invented', anchorText: 'a', reason: 'r', relevanceScore: 0.9, evidence: [] };
    const known = new Set([normalizeUrl('https://runfast.test/real')]);
    const r = runQualityChecks(base({ internalLinks: [link], knownUrls: known }));
    expect(r.issues.find((i) => i.checkId === 'internal-links-valid')?.severity).toBe('high');
    const ok = runQualityChecks(base({ internalLinks: [{ ...link, destinationUrl: 'https://runfast.test/real/' }], knownUrls: known }));
    expect(ids(ok)).not.toContain('internal-links-valid');
  });

  it('flags links in the text that were neither supplied nor crawled', () => {
    const d = goodDoc();
    d.sections[0].content += ' See [this shop](https://evil.example/buy).';
    expect(ids(runQualityChecks(base({ content: d })))).toContain('unapproved-links');
  });

  it('flags statistics and strong claims that the supplied facts do not back, but accepts backed ones', () => {
    const d = goodDoc();
    d.sections[0].content += ' Studies show that 87% of runners improve within a week.';
    expect(ids(runQualityChecks(base({ content: d })))).toContain('claim-signals');
    expect(ids(runQualityChecks(base({ content: d, facts: ['Studies show that 87% of runners improve within a week (internal survey).'] })))).not.toContain('claim-signals');
  });

  it('flags invented testimonials, placeholders and HTML', () => {
    const d = goodDoc();
    d.sections[0].content += ' "This product changed how I run every single day" — Jane Smith';
    expect(ids(runQualityChecks(base({ content: d })))).toContain('possible-testimonial');
    const p = goodDoc();
    p.sections[0].content += ' [insert customer quote]';
    expect(ids(runQualityChecks(base({ content: p })))).toContain('placeholder-text');
    const h = goodDoc();
    h.sections[0].content += ' <script>alert(1)</script>';
    expect(ids(runQualityChecks(base({ content: h })))).toContain('no-html');
  });

  it('treats product specifications and prices outside the supplied facts as critical/high', () => {
    const d = goodDoc();
    d.extras = { specifications: [{ name: 'Weight', value: '250 g' }, { name: 'Drop', value: '8 mm' }] };
    d.sections[0].content += ' Now only $89.99 today.';
    const r = runQualityChecks(base({ content: d, contentType: 'product_page', facts: ['Weight: 250 g'] }));
    expect(r.issues.find((i) => i.checkId === 'specs-supported')).toMatchObject({ severity: 'critical', evidence: expect.stringContaining('Drop: 8 mm') });
    expect(r.issues.find((i) => i.checkId === 'specs-supported')?.evidence).not.toContain('Weight');
    expect(ids(r)).toContain('price-supported');
    expect(r.status).toBe('failed');
  });

  it('enforces the brand voice "words to avoid"', () => {
    const d = goodDoc();
    d.sections[0].content += ' This is a revolutionary approach.';
    const voice = { id: 'v', projectId: 'p', name: 'n', brandName: 'b', businessDescription: null, targetAudience: null, industry: null, tone: 'friendly' as const, writingStyle: null, preferredVocabulary: [], wordsToAvoid: ['revolutionary'], formattingPreferences: null, readingLevel: null, pointOfView: null, ctaStyle: null, guidelines: null, sampleContent: null };
    expect(ids(runQualityChecks(base({ content: d, voice })))).toContain('brand-avoid-words');
  });

  it('never claims originality: it says so, and marks synthetic output', () => {
    const r = runQualityChecks(base({ synthetic: true }));
    expect(r.notes.join(' ')).toMatch(/do not prove the content is original/);
    expect(ids(r)).toContain('synthetic-content');
    expect(r.status).toBe('passed_with_warnings');
    expect(r.aiReview).toBeNull();
  });

  it('lists claims needing verification as information', () => {
    const d = goodDoc();
    d.claimsToVerify = ['Confirm the shoe weight with the supplier'];
    expect(runQualityChecks(base({ content: d })).issues.find((i) => i.checkId === 'claims-to-verify')?.severity).toBe('info');
  });
});
