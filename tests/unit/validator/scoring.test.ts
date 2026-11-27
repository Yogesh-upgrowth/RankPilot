import { describe, expect, it } from 'vitest';
import { ratingFor, scoreChecks } from '../../../src/modules/seo-validator/scorers/engine';
import { DEFAULT_CATEGORY_WEIGHTS, type Category, type CheckResult, type ValidationIssue } from '../../../src/modules/seo-validator/types';

const chk = (category: Category, credit: number | null, weight = 2, ruleId = `${category}.x`): CheckResult => ({ ruleId, category, status: credit === null ? 'skipped' : credit >= 1 ? 'passed' : credit <= 0 ? 'failed' : 'partial', credit, weight, detail: '', skippedReason: credit === null ? 'n/a' : null });
const issue = (severity: ValidationIssue['severity']): ValidationIssue => ({ issueId: `i-${severity}`, category: 'content_quality', severity, title: 't', description: '', evidence: {}, location: null, whyItMatters: '', recommendation: '', ruleId: 'r', requiresHumanReview: false, source: 'rule' });
const allFull = () => (Object.keys(DEFAULT_CATEGORY_WEIGHTS) as Category[]).map((c) => chk(c, 1));

describe('scoring', () => {
  it('rating bands follow the spec', () => {
    expect([100, 90, 89, 75, 74, 60, 59, 0].map(ratingFor)).toEqual(['excellent', 'excellent', 'good', 'good', 'needs_improvement', 'needs_improvement', 'poor', 'poor']);
  });

  it('category scores are weighted means of evaluated checks, and the overall uses the configured category weights', () => {
    const checks = [chk('links', 1, 3), chk('links', 0, 1), ...(Object.keys(DEFAULT_CATEGORY_WEIGHTS) as Category[]).filter((c) => c !== 'links').map((c) => chk(c, 1))];
    const r = scoreChecks(checks, []);
    expect(r.categoryScores.find((c) => c.category === 'links')!.score).toBe(75);
    // links has weight 10 of 100: overall = (90*100 + 10*75) / 100
    expect(r.overallScore).toBe(98);
  });

  it('weights are configurable', () => {
    const checks = [chk('links', 0), ...(Object.keys(DEFAULT_CATEGORY_WEIGHTS) as Category[]).filter((c) => c !== 'links').map((c) => chk(c, 1))];
    const heavy = scoreChecks(checks, [], { ...DEFAULT_CATEGORY_WEIGHTS, links: 50 });
    const light = scoreChecks(checks, [], { ...DEFAULT_CATEGORY_WEIGHTS, links: 1 });
    expect(heavy.overallScore).toBeLessThan(light.overallScore as number);
  });

  it('skipped checks are never zero: a category with nothing evaluated is excluded and its weight redistributed', () => {
    const checks = (Object.keys(DEFAULT_CATEGORY_WEIGHTS) as Category[]).map((c) => (c === 'brief_compliance' ? chk(c, null) : chk(c, 1)));
    const r = scoreChecks(checks, []);
    const brief = r.categoryScores.find((c) => c.category === 'brief_compliance')!;
    expect(brief).toMatchObject({ score: null, effectiveWeight: 0 });
    expect(brief.explanation).toMatch(/not scored as zero/);
    expect(r.overallScore).toBe(100);
    expect(r.checkCoverage).toMatchObject({ evaluated: 7, skipped: 1, total: 8 });
    expect(r.checkCoverage.weightedRatio).toBe(0.85);
    expect(r.checkCoverage.skippedChecks[0]).toMatchObject({ reason: 'n/a' });
  });

  it('a high score is not ready while a critical issue is open', () => {
    const r = scoreChecks(allFull(), [issue('critical')]);
    expect(r.overallScore).toBe(100);
    expect(r.rating).toBe('excellent');
    expect(r.readyForNextStage).toBe(false);
    expect(r.blockingReasons[0]).toMatch(/1 unresolved critical/);
  });

  it('readiness also needs a good band and enough coverage', () => {
    const poor = scoreChecks((Object.keys(DEFAULT_CATEGORY_WEIGHTS) as Category[]).map((c) => chk(c, 0.4)), []);
    expect(poor.rating).toBe('poor');
    expect(poor.readyForNextStage).toBe(false);
    const thin = scoreChecks([chk('links', 1), ...Array.from({ length: 5 }, () => chk('links', null))], []);
    expect(thin.readyForNextStage).toBe(false);
    expect(thin.blockingReasons.join(' ')).toMatch(/of checks could be evaluated/);
  });

  it('counts issues by severity', () => {
    const r = scoreChecks(allFull(), [issue('high'), issue('high'), issue('low')]);
    expect(r.counts).toEqual({ critical: 0, high: 2, medium: 0, low: 1 });
  });

  it('with nothing evaluable there is no score (not zero)', () => {
    const r = scoreChecks([chk('links', null)], []);
    expect(r.overallScore).toBeNull();
    expect(r.readyForNextStage).toBe(false);
  });
});
