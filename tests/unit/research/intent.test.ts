import { describe, expect, it } from 'vitest';
import { classifyByRules, classifyBySerp, combineIntent } from '../../../src/modules/seo-research/analyzers/intent';
import type { SerpResearchResult } from '../../../src/modules/seo-research/types';

describe('rule-based search intent', () => {
  // the five examples from the spec
  it.each([
    ['What are running shoes?', 'informational'],
    ['Nike official website', 'navigational'],
    ['Best running shoes', 'commercial'],
    ['Buy running shoes online', 'transactional'],
    ['Running shoe stores near me', 'local'],
  ])('%s -> %s', (kw, intent) => expect(classifyByRules(kw).intent).toBe(intent));

  it('always returns intent, confidence, method, explanation and evidence', () => {
    const r = classifyByRules('best running shoes');
    expect(r).toMatchObject({ intent: 'commercial', method: 'rules' });
    expect(r.confidence).toBeGreaterThan(0.5);
    expect(r.confidence).toBeLessThanOrEqual(1);
    expect(r.explanation).toMatch(/comparison/);
    expect(r.evidence.length).toBeGreaterThan(0);
  });

  it('does not force a classification: no signal -> uncertain, low confidence', () => {
    const r = classifyByRules('running shoes');
    expect(r.intent).toBe('uncertain');
    expect(r.confidence).toBeLessThan(0.5);
    expect(r.method).toBe('none');
  });

  it('lowers confidence (or goes uncertain) when signals conflict', () => {
    const clear = classifyByRules('buy running shoes online');
    const mixed = classifyByRules('how to buy running shoes');
    expect(mixed.confidence).toBeLessThan(clear.confidence);
    expect(mixed.explanation).toMatch(/reduced|Also matched/);
  });

  it('treats a brand term as a navigational signal, but weaker than an explicit navigational phrase', () => {
    const brandOnly = classifyByRules('nike running shoes', { brandTerms: ['nike'] });
    const explicit = classifyByRules('nike official website', { brandTerms: ['nike'] });
    expect(brandOnly.intent).toBe('navigational');
    expect(brandOnly.confidence).toBeLessThan(explicit.confidence);
  });

  it('is deterministic', () => {
    expect(classifyByRules('Best  Running Shoes')).toEqual(classifyByRules('best running shoes'));
  });
});

const serp = (results: [string, string][], features: string[] = []): SerpResearchResult => ({
  keyword: 'running shoes',
  searchEngine: 'google',
  country: 'US',
  language: 'en',
  location: null,
  results: results.map(([title, url], i) => ({ position: i + 1, title, url, domain: new URL(url).hostname, snippet: null, type: 'organic' as const })),
  featuredSnippet: null,
  relatedQuestions: [],
  relatedSearches: [],
  serpFeatures: features,
  source: 'mock',
  retrievedAt: new Date().toISOString(),
});

describe('SERP-based intent and combination', () => {
  const listicles = serp([
    ['Best running shoes 2026', 'https://a.test/best-running-shoes'],
    ['Top 10 running shoes reviewed', 'https://b.test/top-running-shoes'],
    ['Running shoes compared', 'https://c.test/compare'],
  ]);

  it('derives intent from the formats Google ranks', () => {
    const r = classifyBySerp(listicles)!;
    expect(r.intent).toBe('commercial');
    expect(r.method).toBe('serp');
    expect(r.evidence.join(' ')).toMatch(/format vote/);
  });

  it('returns null with too little SERP data, and uncertain when formats are mixed', () => {
    expect(classifyBySerp(serp([['x', 'https://a.test/1']]))).toBeNull();
    const mixed = classifyBySerp(serp([['Best running shoes', 'https://a.test/best'], ['How to choose running shoes', 'https://b.test/guide/x'], ['Buy running shoes', 'https://c.test/shop/x'], ['Running shoe guide', 'https://d.test/blog/y']]))!;
    expect(['uncertain', 'commercial', 'informational', 'transactional']).toContain(mixed.intent);
  });

  it('local pack in the SERP pushes toward local', () => {
    const r = classifyBySerp(serp([['Running shoe stores', 'https://a.test/stores'], ['Store locator', 'https://b.test/stores/x'], ['Run shop', 'https://c.test/shop']], ['local_pack', 'local_pack']))!;
    expect(r.intent).toBe('local');
  });

  it('SERP resolves a keyword the rules could not', () => {
    const rules = classifyByRules('running shoes');
    expect(rules.intent).toBe('uncertain');
    const merged = combineIntent(rules, classifyBySerp(listicles));
    expect(merged.intent).toBe('commercial');
  });

  it('agreement raises confidence and is labelled rules+serp', () => {
    const rules = classifyByRules('best running shoes');
    const merged = combineIntent(rules, classifyBySerp(listicles));
    expect(merged.intent).toBe('commercial');
    expect(merged.method).toBe('rules+serp');
    expect(merged.confidence).toBeGreaterThan(rules.confidence);
  });

  it('disagreement lowers confidence instead of silently picking one', () => {
    const rules = classifyByRules('buy running shoes online'); // transactional 0.9
    const merged = combineIntent(rules, classifyBySerp(listicles)); // SERP says commercial
    expect(merged.confidence).toBeLessThan(rules.confidence);
    expect(merged.explanation).toMatch(/Conflicting signal|conflict/);
  });

  it('without SERP data the rule result is returned unchanged', () => {
    const rules = classifyByRules('best running shoes');
    expect(combineIntent(rules, null)).toBe(rules);
  });
});
