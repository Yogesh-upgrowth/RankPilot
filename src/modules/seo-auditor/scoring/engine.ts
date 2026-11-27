import {
  RULE_CATEGORIES,
  SEO_SCORE_CATEGORIES,
  type CategoryScore,
  type CoverageSummary,
  type KnowledgeBase,
  type RuleCategory,
  type RuleResult,
  type ScoreBreakdown,
  type ScoringConfig,
} from '../types';

export const CATEGORY_LABELS: Record<RuleCategory, string> = {
  technical_seo: 'Technical SEO',
  on_page_seo: 'On-page SEO',
  content_quality: 'Content quality',
  search_intent: 'Search intent',
  internal_linking: 'Internal linking',
  structured_data: 'Structured data',
  aio_readiness: 'AIO readiness',
  spam_policies: 'Spam-policy risk',
};

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export const METHODOLOGY =
  'weighted_rule_credit_v1: every evaluated rule earns credit (passed 1, warning 0.5, failed 0) multiplied by its weight (set by severity). ' +
  'A category score is earned weight / evaluated weight. Not-applicable rules are excluded; rules that could not be verified are excluded from the score and lower the category\'s coverage, ' +
  'and a category with partial coverage contributes proportionally less to the overall score. Rules needing human judgement are listed but never scored. ' +
  'These are RankPilot\'s own assessment weights, not Google ranking factors, and a score does not predict a ranking position.';

export function ruleWeight(kb: KnowledgeBase, ruleId: string, severityWeights: ScoringConfig['severityWeights']): number {
  const r = kb.rules.find((x) => x.id === ruleId);
  if (!r) return 0;
  return r.weight ?? severityWeights[r.severity] ?? 0;
}

interface Tally {
  evaluatedWeight: number;
  earned: number;
  /** weight of rules that could be verified but were not (data unavailable / errors) */
  couldNotVerifyWeight: number;
  passed: number;
  failed: number;
  warning: number;
  notVerifiable: number;
  notApplicable: number;
}

function tally(results: RuleResult[], pick: (r: RuleResult) => boolean, cfg: ScoringConfig, weightOf: (id: string) => number): Tally {
  const t: Tally = { evaluatedWeight: 0, earned: 0, couldNotVerifyWeight: 0, passed: 0, failed: 0, warning: 0, notVerifiable: 0, notApplicable: 0 };
  for (const r of results) {
    if (!pick(r)) continue;
    const w = weightOf(r.ruleId);
    if (r.status === 'not_applicable') t.notApplicable++;
    else if (r.status === 'not_verifiable') {
      t.notVerifiable++;
      if (r.unverifiableKind !== 'needs_manual_review') t.couldNotVerifyWeight += w;
    } else {
      t[r.status]++;
      t.evaluatedWeight += w;
      t.earned += w * cfg.statusCredit[r.status];
    }
  }
  return t;
}

const confidenceOf = (coverage: number | null): CategoryScore['confidence'] => (coverage === null ? 'none' : coverage >= 0.85 ? 'high' : coverage >= 0.6 ? 'medium' : 'low');

function rate(cfg: ScoringConfig, score: number): string {
  return [...cfg.ratings].sort((a, b) => b.min - a.min).find((r) => score >= r.min)?.label ?? 'poor';
}

function applyCaps(cfg: ScoringConfig, scope: 'seo' | 'aio', results: RuleResult[], score: number): { score: number; applied: ScoreBreakdown['capsApplied'] } {
  const applied: ScoreBreakdown['capsApplied'] = [];
  let capped = score;
  for (const cap of cfg.caps.filter((c) => c.scope === scope)) {
    const r = results.find((x) => x.ruleId === cap.ruleId);
    if (r && cap.whenStatus.includes(r.status) && capped > cap.maxScore) {
      capped = cap.maxScore;
      applied.push({ ruleId: cap.ruleId, maxScore: cap.maxScore, reason: cap.reason });
    }
  }
  return { score: capped, applied };
}

export interface ScoreSet {
  categories: CategoryScore[];
  overall: ScoreBreakdown;
  aio: ScoreBreakdown;
  coverage: CoverageSummary;
}

/**
 * Pure function: the same rule results, knowledge base and scoring config always give the same scores.
 */
export function computeScores(kb: KnowledgeBase, results: RuleResult[]): ScoreSet {
  const cfg = kb.scoring;
  const weightOf = (id: string) => ruleWeight(kb, id, cfg.severityWeights);

  // ---------------------------------------------------------------- SEO categories
  const categories: CategoryScore[] = [];
  for (const cat of SEO_SCORE_CATEGORIES) {
    const inCat = (r: RuleResult) => r.category === cat;
    const display = tally(results, inCat, cfg, weightOf);
    const scored = tally(results, (r) => inCat(r) && r.scoring.seo && weightOf(r.ruleId) > 0, cfg, weightOf);
    const base = cfg.seoCategoryWeights[cat] ?? 0;
    const denom = scored.evaluatedWeight + scored.couldNotVerifyWeight;
    const coverage = scored.evaluatedWeight > 0 ? scored.evaluatedWeight / denom : null;
    const score = scored.evaluatedWeight > 0 ? round((scored.earned / scored.evaluatedWeight) * 100) : null;
    const effective = score === null || coverage === null ? 0 : base * clamp(coverage / cfg.fullTrustCoverage, 0, 1);
    let note: string;
    if (score === null) note = scored.couldNotVerifyWeight === 0 ? 'No scoring rule applied to this page, so the category is left out of the overall score (nothing is penalised).' : 'No scoring rule could be evaluated with the evidence available, so the category is left out of the overall score.';
    else if (coverage! < cfg.fullTrustCoverage) note = `Only ${Math.round(coverage! * 100)}% of the scorable checks could be evaluated; the category counts proportionally less in the overall score.`;
    else note = 'All scorable checks that apply were evaluated.';
    categories.push({
      category: cat,
      label: CATEGORY_LABELS[cat],
      score,
      baseWeight: base,
      effectiveWeight: round(effective, 2),
      coverage: coverage === null ? null : round(coverage, 3),
      confidence: confidenceOf(coverage),
      counts: { applicable: display.passed + display.failed + display.warning + display.notVerifiable, passed: display.passed, failed: display.failed, warning: display.warning, notVerifiable: display.notVerifiable, notApplicable: display.notApplicable },
      note,
    });
  }

  // ---------------------------------------------------------------- overall
  const totalEff = categories.reduce((s, c) => s + c.effectiveWeight, 0);
  const allSeo = tally(results, (r) => r.scoring.seo && weightOf(r.ruleId) > 0, cfg, weightOf);
  const overallCoverage = allSeo.evaluatedWeight > 0 ? allSeo.evaluatedWeight / (allSeo.evaluatedWeight + allSeo.couldNotVerifyWeight) : null;
  let overall: ScoreBreakdown;
  const seoEvaluated = results.filter((r) => r.scoring.seo && weightOf(r.ruleId) > 0 && ['passed', 'warning', 'failed'].includes(r.status)).length;
  if (seoEvaluated < cfg.minEvaluatedRulesForScore) {
    overall = { score: null, rating: null, uncappedScore: null, capsApplied: [], coverage: overallCoverage === null ? null : round(overallCoverage, 3), contributions: [], note: `Only ${seoEvaluated} scored check${seoEvaluated === 1 ? '' : 's'} applied (at least ${cfg.minEvaluatedRulesForScore} are needed), so no overall score is given. This is typical for non-HTML resources or pages that could not be read.` };
  } else if (totalEff <= 0 || overallCoverage === null || overallCoverage < cfg.minCoverageForOverall) {
    overall = { score: null, rating: null, uncappedScore: null, capsApplied: [], coverage: overallCoverage === null ? null : round(overallCoverage, 3), contributions: [], note: 'Too few checks could be evaluated to give an overall score. See coverage and the not-verifiable checks.' };
  } else {
    const raw = categories.reduce((s, c) => s + (c.score ?? 0) * c.effectiveWeight, 0) / totalEff;
    const { score: capped, applied } = applyCaps(cfg, 'seo', results, round(raw));
    overall = {
      score: capped,
      rating: rate(cfg, capped),
      uncappedScore: round(raw),
      capsApplied: applied,
      coverage: round(overallCoverage, 3),
      contributions: categories.filter((c) => c.effectiveWeight > 0).map((c) => ({ category: c.category, score: c.score!, effectiveWeight: c.effectiveWeight, sharePct: round((c.effectiveWeight / totalEff) * 100) })),
      note: applied.length ? `The score is capped at ${capped} because: ${applied.map((a) => a.reason).join(' ')}` : 'Weighted mean of the category scores, using the effective weights shown.',
    };
  }

  // ---------------------------------------------------------------- AIO
  const aioT = tally(results, (r) => r.scoring.aio && weightOf(r.ruleId) > 0, cfg, weightOf);
  const aioCoverage = aioT.evaluatedWeight > 0 ? aioT.evaluatedWeight / (aioT.evaluatedWeight + aioT.couldNotVerifyWeight) : null;
  let aio: ScoreBreakdown;
  const aioEvaluated = results.filter((r) => r.scoring.aio && weightOf(r.ruleId) > 0 && ['passed', 'warning', 'failed'].includes(r.status)).length;
  if (aioEvaluated < cfg.minEvaluatedRulesForScore || aioT.evaluatedWeight <= 0 || aioCoverage === null || aioCoverage < cfg.minCoverageForOverall) {
    aio = { score: null, rating: null, uncappedScore: null, capsApplied: [], coverage: aioCoverage === null ? null : round(aioCoverage, 3), contributions: [], note: 'Too few AIO-relevant checks could be evaluated to give an AIO readiness score.' };
  } else {
    const raw = round((aioT.earned / aioT.evaluatedWeight) * 100);
    const { score: capped, applied } = applyCaps(cfg, 'aio', results, raw);
    aio = {
      score: capped,
      rating: rate(cfg, capped),
      uncappedScore: raw,
      capsApplied: applied,
      coverage: round(aioCoverage, 3),
      contributions: [],
      note: applied.length ? `The AIO score is capped at ${capped} because: ${applied.map((a) => a.reason).join(' ')}` : 'Weighted share of the AIO-relevant checks passed. Google has no AIO score; this is an internal assessment of the fundamentals Google lists for AI features.',
    };
  }

  // AIO and spam categories (reported alongside the SEO categories)
  const aioDisplay = tally(results, (r) => r.category === 'aio_readiness' || r.scoring.aio, cfg, weightOf);
  categories.push({
    category: 'aio_readiness',
    label: CATEGORY_LABELS.aio_readiness,
    score: aio.score,
    baseWeight: 0,
    effectiveWeight: 0,
    coverage: aio.coverage,
    confidence: confidenceOf(aio.coverage),
    counts: { applicable: aioDisplay.passed + aioDisplay.failed + aioDisplay.warning + aioDisplay.notVerifiable, passed: aioDisplay.passed, failed: aioDisplay.failed, warning: aioDisplay.warning, notVerifiable: aioDisplay.notVerifiable, notApplicable: aioDisplay.notApplicable },
    note: 'Reported separately from the SEO score. Computed from the checks marked as relevant to Google\'s AI features.',
  });
  const spam = tally(results, (r) => r.category === 'spam_policies', cfg, weightOf);
  categories.push({
    category: 'spam_policies',
    label: CATEGORY_LABELS.spam_policies,
    score: null,
    baseWeight: 0,
    effectiveWeight: 0,
    coverage: null,
    confidence: 'none',
    counts: { applicable: spam.passed + spam.failed + spam.warning + spam.notVerifiable, passed: spam.passed, failed: spam.failed, warning: spam.warning, notVerifiable: spam.notVerifiable, notApplicable: spam.notApplicable },
    note: 'Policy-risk flags are shown as findings and carry no weight in the scores, because most spam policies cannot be judged from a single page.',
  });

  return { categories, overall, aio, coverage: summarizeCoverage(results) };
}

export function summarizeCoverage(results: RuleResult[]): CoverageSummary {
  const n = (s: RuleResult['status']) => results.filter((r) => r.status === s).length;
  const nv = results.filter((r) => r.status === 'not_verifiable');
  const manual = nv.filter((r) => r.unverifiableKind === 'needs_manual_review').length;
  const errors = nv.filter((r) => r.unverifiableKind === 'error').length;
  const dataUnavailable = nv.length - manual - errors;
  const passed = n('passed');
  const failed = n('failed');
  const warning = n('warning');
  const evaluated = passed + failed + warning;
  const applicable = results.length - n('not_applicable');
  const verifiablePool = evaluated + dataUnavailable + errors;
  return {
    applicable,
    evaluated,
    passed,
    failed,
    warning,
    notApplicable: n('not_applicable'),
    notVerifiable: nv.length,
    needsManualReview: manual,
    dataUnavailable,
    errors,
    coveragePct: verifiablePool ? round((evaluated / verifiablePool) * 100) : null,
    reviewCoveragePct: applicable ? round((evaluated / applicable) * 100) : null,
    total: results.length,
  };
}

export { RULE_CATEGORIES };
