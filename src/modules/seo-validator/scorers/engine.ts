import { CATEGORIES, DEFAULT_CATEGORY_WEIGHTS, type Category, type CategoryScore, type CheckCoverage, type CheckResult, type Rating, type Severity, type ValidationIssue } from '../types';

export const ratingFor = (score: number | null): Rating => (score === null ? 'poor' : score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 60 ? 'needs_improvement' : 'poor');

export interface ScoreResult {
  overallScore: number | null;
  rating: Rating;
  categoryScores: CategoryScore[];
  checkCoverage: CheckCoverage;
  counts: Record<Severity, number>;
  readyForNextStage: boolean;
  blockingReasons: string[];
}

export const MIN_COVERAGE_FOR_READINESS = 0.5;

/**
 * Explainable scoring:
 *  - every evaluated check has a weight (its rule severity: critical 4, high 3, medium 2, low 1) and a credit 0-1;
 *  - a category score is the weighted mean credit of ITS EVALUATED checks (skipped checks are excluded, never zero);
 *  - the overall score is the weighted mean of the category scores that could be computed, using the configured
 *    category weights re-normalised over those categories.
 * The result is a RankPilot quality heuristic. It is not a Google ranking score or a ranking prediction.
 */
export function scoreChecks(checks: CheckResult[], issues: ValidationIssue[], weights: Record<Category, number> = DEFAULT_CATEGORY_WEIGHTS): ScoreResult {
  const categoryScores: CategoryScore[] = CATEGORIES.map((category) => {
    const mine = checks.filter((c) => c.category === category);
    const done = mine.filter((c) => c.status !== 'skipped' && c.credit !== null);
    const skipped = mine.filter((c) => c.status === 'skipped');
    const wSum = done.reduce((n, c) => n + c.weight, 0);
    const score = wSum > 0 ? Math.round((done.reduce((n, c) => n + c.weight * (c.credit as number), 0) / wSum) * 100) : null;
    const explanation =
      score === null
        ? `No check in this category could be evaluated (${skipped.length} skipped${skipped[0] ? `: ${skipped[0].skippedReason}` : ''}). It is excluded from the overall score, not scored as zero.`
        : `Weighted mean credit of ${done.length} evaluated check(s)${skipped.length ? ` (${skipped.length} skipped and excluded)` : ''}: ${done.map((c) => `${c.ruleId} ${Math.round((c.credit as number) * 100)}%`).join(', ')}.`;
    return { category, score, weight: weights[category] ?? 0, effectiveWeight: 0, checksEvaluated: done.length, checksSkipped: skipped.length, coverage: mine.length ? Math.round((done.length / mine.length) * 100) / 100 : 0, explanation };
  });
  const available = categoryScores.filter((c) => c.score !== null && c.weight > 0);
  const totalW = available.reduce((n, c) => n + c.weight, 0);
  for (const c of categoryScores) c.effectiveWeight = c.score !== null && totalW > 0 ? Math.round((c.weight / totalW) * 1000) / 10 : 0;
  const overallScore = totalW > 0 ? Math.round(available.reduce((n, c) => n + c.weight * (c.score as number), 0) / totalW) : null;

  const evaluated = checks.filter((c) => c.status !== 'skipped').length;
  const skipped = checks.filter((c) => c.status === 'skipped');
  const allW = categoryScores.reduce((n, c) => n + c.weight, 0);
  const coverage: CheckCoverage = {
    evaluated,
    skipped: skipped.length,
    total: checks.length,
    ratio: checks.length ? Math.round((evaluated / checks.length) * 100) / 100 : 0,
    weightedRatio: allW ? Math.round((totalW / allW) * 100) / 100 : 0,
    skippedChecks: skipped.map((c) => ({ ruleId: c.ruleId, reason: c.skippedReason ?? c.detail })),
  };
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const i of issues) counts[i.severity] += 1;
  const rating = ratingFor(overallScore);

  const blockingReasons: string[] = [];
  if (counts.critical > 0) blockingReasons.push(`${counts.critical} unresolved critical issue(s)`);
  if (overallScore === null) blockingReasons.push('No category could be scored');
  else if (rating !== 'excellent' && rating !== 'good') blockingReasons.push(`Score ${overallScore} is rated "${rating}" (needs at least 75)`);
  if (coverage.ratio < MIN_COVERAGE_FOR_READINESS) blockingReasons.push(`Only ${Math.round(coverage.ratio * 100)}% of checks could be evaluated`);
  return { overallScore, rating, categoryScores, checkCoverage: coverage, counts, readyForNextStage: blockingReasons.length === 0, blockingReasons };
}
