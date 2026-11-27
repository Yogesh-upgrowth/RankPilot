import { describe, expect, it } from 'vitest';
import { clusterKeywords, recommendContentType, similarity, type ClusterInput } from '../../../src/modules/seo-research/analyzers/clustering';
import { DEFAULT_OPPORTUNITY_CONFIG, businessRelevance, opportunityRank, scoreOpportunity, type ScoreInputs } from '../../../src/modules/seo-research/analyzers/opportunityScoring';
import { normalizeKeyword } from '../../../src/modules/seo-research/utils/keywordNormalizer';
import { topicTokens } from '../../../src/modules/seo-research/utils/text';

let n = 0;
const kw = (keyword: string, extra: Partial<ClusterInput> = {}): ClusterInput => ({ id: `k${++n}`, keyword, normalized: normalizeKeyword(keyword), searchVolume: null, intent: 'commercial', intentConfidence: 0.8, ...extra });

describe('keyword clustering', () => {
  const set = [
    kw('best running shoes', { searchVolume: 12000 }),
    kw('running shoes for beginners', { searchVolume: 5000 }),
    kw('lightweight running shoes', { searchVolume: 3000 }),
    kw('best trail running shoes', { searchVolume: 4000 }),
    kw('waterproof trail running shoes', { searchVolume: 1500 }),
    kw('trail running shoes', { searchVolume: 9000 }),
    kw('running shoes for flat feet', { searchVolume: 2500 }),
    kw('best running shoes for flat feet', { searchVolume: 1800 }),
  ];

  it('groups related keywords and picks the highest-volume keyword as primary', () => {
    const clusters = clusterKeywords(set, { threshold: 0.7 });
    const trail = clusters.find((c) => c.members.some((m) => m.keyword === 'trail running shoes'))!;
    expect(trail.members.map((m) => m.keyword)).toEqual(expect.arrayContaining(['best trail running shoes', 'waterproof trail running shoes']));
    expect(trail.primary.keyword).toBe('trail running shoes');
    const flat = clusters.find((c) => c.members.some((m) => m.keyword === 'running shoes for flat feet'))!;
    expect(flat.members.map((m) => m.keyword)).toContain('best running shoes for flat feet');
    expect(trail).not.toBe(flat);
  });

  it('every keyword lands in exactly one cluster', () => {
    const clusters = clusterKeywords(set, { threshold: 0.5 });
    expect(clusters.flatMap((c) => c.members).map((m) => m.id).sort()).toEqual(set.map((s) => s.id).sort());
  });

  it('is deterministic regardless of input order', () => {
    const a = clusterKeywords(set, { threshold: 0.7 }).map((c) => c.members.map((m) => m.keyword).sort().join('|')).sort();
    const b = clusterKeywords([...set].reverse(), { threshold: 0.7 }).map((c) => c.members.map((m) => m.keyword).sort().join('|')).sort();
    expect(b).toEqual(a);
  });

  it('threshold is configurable: higher => more, smaller clusters', () => {
    const loose = clusterKeywords(set, { threshold: 0.3 }).length;
    const strict = clusterKeywords(set, { threshold: 0.95 }).length;
    expect(strict).toBeGreaterThan(loose);
    // at 0.95 only keywords with identical topic terms merge
    for (const c of clusterKeywords(set, { threshold: 0.95 })) expect(new Set(c.members.map((m) => topicTokens(m.normalized).join(' '))).size).toBe(1);
  });

  it('keeps different search intents apart (informational vs transactional on the same topic)', () => {
    const clusters = clusterKeywords([kw('what is running shoes', { intent: 'informational' }), kw('buy running shoes', { intent: 'transactional' })], { threshold: 0.5 });
    expect(clusters).toHaveLength(2);
  });

  it('uses SERP URL overlap: identical SERPs merge keywords the wording would split; disjoint SERPs split similar wording', () => {
    const urls = (...u: string[]) => new Set(u);
    const same = clusterKeywords(
      [kw('trainers for jogging', { searchVolume: 10, serpUrls: urls('a', 'b', 'c', 'd') }), kw('sneakers for jogging', { searchVolume: 5, serpUrls: urls('a', 'b', 'c', 'd') })],
      { threshold: 0.5 },
    );
    expect(same).toHaveLength(1);
    const a = kw('running shoes men', { serpUrls: urls('a', 'b', 'c') });
    const b = kw('running shoes women', { serpUrls: urls('x', 'y', 'z') });
    expect(similarity(a, b)).toBeLessThan(similarity({ ...a, serpUrls: undefined }, { ...b, serpUrls: undefined }));
  });

  it('different intent families are not merged unless SERPs overlap strongly', () => {
    const base = { searchVolume: 1 };
    const info = kw('running shoes', { ...base, intent: 'informational', serpUrls: new Set(['a', 'b', 'c', 'd']) });
    const money = kw('running shoes', { ...base, intent: 'commercial', serpUrls: new Set(['a', 'b', 'c', 'd']) });
    expect(similarity(info, money)).toBeGreaterThanOrEqual(0.5);
    const money2 = { ...money, serpUrls: new Set(['x', 'y', 'z']) };
    expect(similarity(info, money2)).toBeLessThan(0.5);
  });

  it('produces a name, intent, confidence in [0,1] and handles empty input', () => {
    expect(clusterKeywords([], { threshold: 0.5 })).toEqual([]);
    const [c] = clusterKeywords([kw('best running shoes'), kw('top running shoes'), kw('cheap running shoes')], { threshold: 0.5 });
    expect(c.name).toBe('Running Shoes');
    expect(c.searchIntent).toBe('commercial');
    expect(c.confidence).toBeGreaterThanOrEqual(0);
    expect(c.confidence).toBeLessThanOrEqual(1);
  });

  it('recommends a content type from intent and keyword shape', () => {
    expect(recommendContentType('transactional', ['buy running shoes'])).toBe('product_page');
    expect(recommendContentType('commercial', ['trail shoes vs road shoes'])).toBe('comparison_page');
    expect(recommendContentType('commercial', ['best running shoes'])).toBe('category_page');
    expect(recommendContentType('informational', ['how to choose running shoes'])).toBe('guide');
    expect(recommendContentType('local', ['running shoes near me'])).toBe('local_page');
    expect(recommendContentType('informational', ['what is a', 'why is b', 'how does c'])).toBe('faq_page');
  });
});

const base: ScoreInputs = {
  businessRelevance: 0.8,
  searchVolume: 5000,
  volumeReference: [100, 500, 1000, 5000, 20000, 50],
  keywordDifficulty: 30,
  intent: 'commercial',
  intentConfidence: 0.9,
  bestMatchScore: 0.1,
  mappingMinScore: 0.35,
  mappingStrongScore: 0.7,
};

describe('opportunity scoring', () => {
  it('default weights match the spec and sum to 1', () => {
    expect(DEFAULT_OPPORTUNITY_CONFIG.weights).toEqual({ businessRelevance: 0.25, searchDemand: 0.2, rankingFeasibility: 0.2, searchIntentMatch: 0.15, contentGap: 0.1, existingContent: 0.1 });
    expect(Object.values(DEFAULT_OPPORTUNITY_CONFIG.weights).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it('returns a 0-100 score, a priority, a per-factor breakdown, an explanation and the scoring version', () => {
    const s = scoreOpportunity(base);
    expect(s.score).toBeGreaterThanOrEqual(0);
    expect(s.score).toBeLessThanOrEqual(100);
    expect(['high', 'medium', 'low']).toContain(s.priority);
    expect(s.factors).toHaveLength(6);
    expect(s.explanation).toMatch(/Score/);
    expect(s.scoringVersion).toBe('rankpilot_research_v1');
    expect(s.dataCompleteness).toBe(1);
    expect(s.factors.reduce((a, f) => a + f.effectiveWeight, 0)).toBeCloseTo(1, 2);
  });

  it('is deterministic', () => {
    expect(scoreOpportunity(base)).toEqual(scoreOpportunity(base));
  });

  it('missing metrics are NOT treated as zero: weights are redistributed and completeness drops', () => {
    const full = scoreOpportunity(base);
    const noVol = scoreOpportunity({ ...base, searchVolume: null });
    const asZero = scoreOpportunity({ ...base, searchVolume: 0 });
    const demand = noVol.factors.find((f) => f.factor === 'searchDemand')!;
    expect(demand.available).toBe(false);
    expect(demand.value).toBeNull();
    expect(demand.effectiveWeight).toBe(0);
    expect(noVol.dataCompleteness).toBeCloseTo(0.8, 2);
    expect(noVol.factors.reduce((a, f) => a + f.effectiveWeight, 0)).toBeCloseTo(1, 2);
    expect(noVol.score).toBeGreaterThan(asZero.score); // unknown demand must beat "zero demand"
    expect(noVol.explanation).toMatch(/Unavailable.*searchDemand/);
    expect(full.dataCompleteness).toBeGreaterThan(noVol.dataCompleteness);
  });

  it('handles every metric missing without NaN', () => {
    const s = scoreOpportunity({ ...base, businessRelevance: null, searchVolume: null, keywordDifficulty: null, intent: 'uncertain', bestMatchScore: null });
    expect(Number.isFinite(s.score)).toBe(true);
    expect(s.dataCompleteness).toBe(0);
    expect(s.priority).toBe('low');
    expect(s.explanation).toMatch(/No scoring inputs/);
  });

  it('lower difficulty, higher demand and bigger gap each raise the score', () => {
    const s0 = scoreOpportunity(base).score;
    expect(scoreOpportunity({ ...base, keywordDifficulty: 90 }).score).toBeLessThan(s0);
    expect(scoreOpportunity({ ...base, searchVolume: 50 }).score).toBeLessThan(s0);
    expect(scoreOpportunity({ ...base, bestMatchScore: 0.95 }).score).toBeLessThan(s0);
  });

  it('a partly-covering page is the cheapest win (existing-content factor peaks between min and strong)', () => {
    const f = (m: number) => scoreOpportunity({ ...base, bestMatchScore: m }).factors.find((x) => x.factor === 'existingContent')!.value;
    expect(f(0.5)).toBe(100);
    expect(f(0.9)).toBe(50);
    expect(f(0.1)).toBe(0);
  });

  it('weights are configurable and renormalised', () => {
    const demandOnly = scoreOpportunity(base, { weights: { businessRelevance: 0, searchDemand: 1, rankingFeasibility: 0, searchIntentMatch: 0, contentGap: 0, existingContent: 0 } });
    const demand = demandOnly.factors.find((f) => f.factor === 'searchDemand')!;
    expect(demandOnly.score).toBeCloseTo(demand.value!, 1);
  });

  it('priority thresholds are configurable and "high" is capped when little real data backs the score', () => {
    const inputs: ScoreInputs = { ...base, searchVolume: null, keywordDifficulty: null, bestMatchScore: 0 };
    const s = scoreOpportunity(inputs, { priority: { high: 10, medium: 5 } });
    expect(s.dataCompleteness).toBeLessThan(DEFAULT_OPPORTUNITY_CONFIG.minCompletenessForHigh);
    expect(s.priority).toBe('medium');
    expect(s.explanation).toMatch(/capped/);
    expect(scoreOpportunity(base, { priority: { high: 10, medium: 5 } }).priority).toBe('high');
  });

  it('percentile demand is relative to the other keywords; log scale is used when too few', () => {
    const big = scoreOpportunity({ ...base, searchVolume: 50000, volumeReference: [10, 20, 30, 40, 50000, 60] });
    const small = scoreOpportunity({ ...base, searchVolume: 10, volumeReference: [10, 20, 30, 40, 50000, 60] });
    expect(big.factors[1].value!).toBeGreaterThan(small.factors[1].value!);
    expect(scoreOpportunity({ ...base, volumeReference: [5000] }).factors[1].explanation).toMatch(/log scale/);
  });

  it('uncertain intent is not scored (not zero); known intent is weighted by confidence', () => {
    expect(scoreOpportunity({ ...base, intent: 'uncertain' }).factors.find((f) => f.factor === 'searchIntentMatch')!.available).toBe(false);
    const hi = scoreOpportunity({ ...base, intentConfidence: 1 }).factors.find((f) => f.factor === 'searchIntentMatch')!.value!;
    const lo = scoreOpportunity({ ...base, intentConfidence: 0.5 }).factors.find((f) => f.factor === 'searchIntentMatch')!.value!;
    expect(hi).toBeGreaterThan(lo);
  });

  it('rank sorts priority tier before score', () => {
    expect(opportunityRank({ priority: 'high', score: 66 })).toBeGreaterThan(opportunityRank({ priority: 'medium', score: 99 }));
    expect(opportunityRank(null)).toBe(-1);
  });
});

describe('business relevance', () => {
  const ctx = { seedTokenSets: [topicTokens('running shoes')], descriptionTokens: new Set(topicTokens('online store selling running shoes')), siteVocabulary: new Set(topicTokens('trail running shoes')) };
  it('is high for keywords containing the seed terms and low for unrelated ones', () => {
    expect(businessRelevance(topicTokens('best running shoes'), ctx)!).toBeGreaterThan(0.9);
    expect(businessRelevance(topicTokens('chocolate cake recipe'), ctx)!).toBe(0);
  });
  it('is null (unknown, not zero) when there is no business context at all', () => {
    expect(businessRelevance(topicTokens('anything'), { seedTokenSets: [], descriptionTokens: new Set(), siteVocabulary: new Set() })).toBeNull();
  });
});
