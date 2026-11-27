import type { OpportunityScore, Priority, ScoreFactor, SearchIntent } from '../types';
import { OPPORTUNITY_SCORING_VERSION } from '../types';
import { clamp, percentile } from '../utils/text';

export interface OpportunityConfig {
  /** Weights sum to 1. Unavailable factors are removed and the rest renormalised, never scored as zero. */
  weights: Record<ScoreFactor['factor'], number>;
  /** How valuable each intent is for this site's goals (0-1). Configurable per project/business. */
  intentValue: Record<SearchIntent, number>;
  priority: { high: number; medium: number };
  /** Below this completeness a "high" priority is capped at "medium" because too little real data backs it. */
  minCompletenessForHigh: number;
  minKeywordsForPercentile: number;
}

export const DEFAULT_OPPORTUNITY_CONFIG: OpportunityConfig = {
  weights: { businessRelevance: 0.25, searchDemand: 0.2, rankingFeasibility: 0.2, searchIntentMatch: 0.15, contentGap: 0.1, existingContent: 0.1 },
  intentValue: { commercial: 1, transactional: 1, informational: 0.75, local: 0.7, navigational: 0.2, uncertain: 0 },
  priority: { high: 65, medium: 40 },
  minCompletenessForHigh: 0.7,
  minKeywordsForPercentile: 5,
};

export interface ScoreInputs {
  /** 0-1, or null if no business context (seeds/description/pages) exists to judge against. */
  businessRelevance: number | null;
  searchVolume: number | null;
  /** Volumes of all keywords in the research that have a volume; used for percentile normalisation. */
  volumeReference: number[];
  keywordDifficulty: number | null; // 0-100
  intent: SearchIntent;
  intentConfidence: number;
  /** Best page match 0-1, or null when no crawled pages are available to compare against. */
  bestMatchScore: number | null;
  mappingMinScore: number;
  mappingStrongScore: number;
}

export interface ScoreDeps {
  cfg?: Partial<OpportunityConfig>;
}

export function mergeOpportunityConfig(o?: Partial<OpportunityConfig>): OpportunityConfig {
  return {
    ...DEFAULT_OPPORTUNITY_CONFIG,
    ...o,
    weights: { ...DEFAULT_OPPORTUNITY_CONFIG.weights, ...(o?.weights ?? {}) },
    intentValue: { ...DEFAULT_OPPORTUNITY_CONFIG.intentValue, ...(o?.intentValue ?? {}) },
    priority: { ...DEFAULT_OPPORTUNITY_CONFIG.priority, ...(o?.priority ?? {}) },
  };
}

const pct = (n: number) => `${Math.round(n)}`;

/**
 * Explainable 0-100 opportunity score. Each factor is normalised to 0-100 first; unavailable factors (null) are dropped
 * and the remaining weights are renormalised so missing data can never act as a zero. `dataCompleteness` reports how
 * much of the configured weight was backed by real data. This is NOT Google's ranking algorithm and does not predict
 * rankings or traffic.
 */
export function scoreOpportunity(input: ScoreInputs, overrides?: Partial<OpportunityConfig>): OpportunityScore {
  const cfg = mergeOpportunityConfig(overrides);
  const f: ScoreFactor[] = [];
  const add = (factor: ScoreFactor['factor'], value: number | null, explanation: string) =>
    f.push({ factor, weight: cfg.weights[factor], effectiveWeight: 0, value: value === null ? null : Math.round(clamp(value, 0, 100) * 10) / 10, available: value !== null, explanation });

  // 1. business relevance
  add('businessRelevance', input.businessRelevance === null ? null : input.businessRelevance * 100, input.businessRelevance === null ? 'No seeds, business description or crawled pages to judge relevance against.' : `Topic-term overlap with your seeds / business description / site vocabulary: ${pct(input.businessRelevance * 100)}%.`);

  // 2. search demand (percentile among this research's keywords when there are enough, else a log scale)
  let demand: number | null = null;
  let demandWhy = 'No search volume from a provider; demand not scored (not treated as zero).';
  if (input.searchVolume !== null) {
    const ref = [...input.volumeReference].sort((a, b) => a - b);
    if (ref.length >= cfg.minKeywordsForPercentile) {
      demand = percentile(ref, input.searchVolume) * 100;
      demandWhy = `Volume ${input.searchVolume}/mo sits at the ${pct(demand)}th percentile of ${ref.length} keywords with volume in this research.`;
    } else {
      demand = (Math.log10(input.searchVolume + 1) / 5) * 100; // 100k/mo = 100
      demandWhy = `Volume ${input.searchVolume}/mo on a log scale (too few keywords with volume for percentiles).`;
    }
  }
  add('searchDemand', demand, demandWhy);

  // 3. ranking feasibility
  add('rankingFeasibility', input.keywordDifficulty === null ? null : 100 - input.keywordDifficulty, input.keywordDifficulty === null ? 'No keyword difficulty from a provider; feasibility not scored.' : `Keyword difficulty ${pct(input.keywordDifficulty)}/100 (provider scale), so feasibility ${pct(100 - input.keywordDifficulty)}.`);

  // 4. intent match
  const intentVal = input.intent === 'uncertain' ? null : cfg.intentValue[input.intent] * (0.5 + 0.5 * input.intentConfidence) * 100;
  add('searchIntentMatch', intentVal, input.intent === 'uncertain' ? 'Intent is uncertain; not scored.' : `${input.intent} intent is worth ${pct(cfg.intentValue[input.intent] * 100)}% to this site, weighted by classification confidence ${input.intentConfidence}.`);

  // 5/6. content gap + existing content (need crawled pages to compare against)
  if (input.bestMatchScore === null) {
    add('contentGap', null, 'No crawled pages to compare against.');
    add('existingContent', null, 'No crawled pages to compare against.');
  } else {
    const m = input.bestMatchScore;
    add('contentGap', (1 - m) * 100, m < input.mappingMinScore ? `No existing page matches (best match ${m.toFixed(2)}), so the gap is large.` : `Best existing page matches at ${m.toFixed(2)}; gap = ${pct((1 - m) * 100)}.`);
    const quickWin = m >= input.mappingStrongScore ? 50 : m >= input.mappingMinScore ? 100 : 0;
    add('existingContent', quickWin, m >= input.mappingStrongScore ? 'A page already targets this strongly; limited extra upside.' : m >= input.mappingMinScore ? 'A page partly covers it: optimising it is the cheapest win.' : 'No existing page to build on.');
  }

  const totalWeight = f.reduce((s, x) => s + x.weight, 0);
  const availWeight = f.filter((x) => x.available).reduce((s, x) => s + x.weight, 0);
  for (const x of f) x.effectiveWeight = x.available && availWeight > 0 ? Math.round((x.weight / availWeight) * 1000) / 1000 : 0;
  const score = availWeight > 0 ? f.reduce((s, x) => s + (x.available ? x.effectiveWeight * (x.value as number) : 0), 0) : 0;
  const completeness = totalWeight > 0 ? Math.round((availWeight / totalWeight) * 100) / 100 : 0;
  const rounded = Math.round(score * 10) / 10;

  let priority: Priority = rounded >= cfg.priority.high ? 'high' : rounded >= cfg.priority.medium ? 'medium' : 'low';
  let capNote = '';
  if (priority === 'high' && completeness < cfg.minCompletenessForHigh) {
    priority = 'medium';
    capNote = ` Priority capped at medium because only ${Math.round(completeness * 100)}% of the scoring weight is backed by real data.`;
  }
  const used = f.filter((x) => x.available).map((x) => `${x.factor} ${x.value} x ${x.effectiveWeight}`).join(' + ');
  const missing = f.filter((x) => !x.available).map((x) => x.factor);
  const explanation = availWeight === 0 ? 'No scoring inputs were available.' : `Score ${rounded} = ${used}.${missing.length ? ` Unavailable (weights redistributed): ${missing.join(', ')}.` : ''}${capNote}`;

  return { score: rounded, priority, factors: f, explanation, dataCompleteness: completeness, scoringVersion: OPPORTUNITY_SCORING_VERSION };
}

/** 0-1 relevance of a keyword to the business: best of seed overlap, description overlap and site vocabulary overlap. */
export function businessRelevance(
  keywordTopicTokens: string[],
  ctx: { seedTokenSets: string[][]; descriptionTokens: Set<string>; siteVocabulary: Set<string> },
): number | null {
  if (keywordTopicTokens.length === 0) return null;
  const hasCtx = ctx.seedTokenSets.length > 0 || ctx.descriptionTokens.size > 0 || ctx.siteVocabulary.size > 0;
  if (!hasCtx) return null;
  const set = new Set(keywordTopicTokens);
  let seedRel = 0;
  for (const seed of ctx.seedTokenSets) {
    if (seed.length === 0) continue;
    const hit = seed.filter((t) => set.has(t)).length / seed.length; // share of the seed's terms the keyword contains
    seedRel = Math.max(seedRel, hit);
  }
  const share = (s: Set<string>) => (s.size === 0 ? 0 : keywordTopicTokens.filter((t) => s.has(t)).length / keywordTopicTokens.length);
  return clamp(Math.max(seedRel, share(ctx.descriptionTokens) * 0.9, share(ctx.siteVocabulary) * 0.85));
}

/**
 * Sort key: priority tier first, then score. Priority is already capped when little real data backs a score, so a
 * well-supported "high" always lists above a data-poor 91 that was capped to "medium".
 */
export const opportunityRank = (o: Pick<OpportunityScore, 'priority' | 'score'> | null | undefined): number =>
  o ? ({ high: 2, medium: 1, low: 0 }[o.priority] * 1000 + o.score) : -1;
