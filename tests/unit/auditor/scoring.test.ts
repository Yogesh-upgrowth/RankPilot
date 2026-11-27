import { describe, expect, it } from 'vitest';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import { computeScores, summarizeCoverage } from '../../../src/modules/seo-auditor/scoring/engine';
import type { RuleResult } from '../../../src/modules/seo-auditor/types';
import { articleHtml, evaluate, score } from '../../auditor-helpers';

const kb = getKnowledgeBase();
const mk = (ruleId: string, status: RuleResult['status'], extra: Partial<RuleResult> = {}): RuleResult => {
  const rule = kb.rules.find((r) => r.id === ruleId)!;
  return { ruleId, ruleName: rule.name, category: rule.category, status, severity: rule.severity, ruleType: rule.ruleType, validationMethod: rule.validationType, evidence: { observed: null }, reason: 'r', recommendation: null, source: { id: 's', title: 't', url: 'https://developers.google.com/search/docs', section: 's' }, confidence: 0.9, scoring: rule.scoring, ...extra };
};

// at least minEvaluatedRulesForScore scored rules, so a score is produced
const PASSING = ['TECH-001', 'TECH-004', 'TECH-005', 'TECH-010', 'ONP-001', 'ONP-005', 'ONP-007'].map((id) => mk(id, 'passed'));

describe('scoring', () => {
  it('is reproducible: identical results give identical scores', () => {
    const { results } = evaluate(articleHtml(), {}, { contentType: 'blog_article', targetKeyword: 'technical seo audit' });
    expect(JSON.stringify(score(results))).toBe(JSON.stringify(score(structuredClone(results))));
  });

  it('computes from rule credit: passed 1, warning 0.5, failed 0, weighted by severity', () => {
    // two technical rules: TECH-001 (critical, weight 5) passed, TECH-006 (low, weight 1) failed -> 5/6
    const s = computeScores(kb, [mk('TECH-001', 'passed'), mk('TECH-006', 'failed')]);
    const tech = s.categories.find((c) => c.category === 'technical_seo')!;
    expect(tech.score).toBeCloseTo((5 / 6) * 100, 0);
    const half = computeScores(kb, [mk('TECH-001', 'warning')]).categories.find((c) => c.category === 'technical_seo')!;
    expect(half.score).toBe(50);
  });

  it('excludes not_applicable rules: they neither help nor hurt', () => {
    const base = [mk('TECH-001', 'passed'), mk('ONP-001', 'passed')];
    const withNa = [...base, mk('SI-001', 'not_applicable'), mk('SD-002', 'not_applicable')];
    expect(computeScores(kb, withNa).overall.score).toBe(computeScores(kb, base).overall.score);
    expect(computeScores(kb, withNa).categories.find((c) => c.category === 'search_intent')!.score).toBeNull();
  });

  it('does not penalise a missing target keyword or absent structured data', () => {
    const noKw = evaluate(articleHtml(), {}, { contentType: 'blog_article' });
    const s = score(noKw.results);
    expect(s.categories.find((c) => c.category === 'search_intent')!.score).toBeNull();
    expect(s.categories.find((c) => c.category === 'structured_data')!.score).toBeNull();
    expect(s.categories.find((c) => c.category === 'search_intent')!.note).toMatch(/nothing is penalised/);
    expect(s.overall.contributions.map((c) => c.category)).not.toContain('search_intent');
  });

  it('treats unverifiable checks as missing evidence, not as passes, and lowers coverage', () => {
    const verified = [mk('CQ-001', 'passed'), mk('CQ-007', 'not_verifiable', { unverifiableKind: 'data_unavailable' }), mk('CQ-008', 'not_verifiable', { unverifiableKind: 'data_unavailable' })];
    const c = computeScores(kb, verified).categories.find((x) => x.category === 'content_quality')!;
    expect(c.coverage).toBeLessThan(0.5);
    expect(c.confidence).toBe('low');
    expect(c.effectiveWeight).toBeLessThan(c.baseWeight); // contributes proportionally less
    expect(c.score).toBe(100); // the one evaluated rule passed; the rest is not credited
  });

  it('manual-review checks do not lower coverage (a human must judge them) but are counted separately', () => {
    const results = [mk('CQ-001', 'passed'), mk('CQ-011', 'not_verifiable', { unverifiableKind: 'needs_manual_review' }), mk('CQ-012', 'not_verifiable', { unverifiableKind: 'needs_manual_review' })];
    const cov = summarizeCoverage(results);
    expect(cov.needsManualReview).toBe(2);
    expect(cov.coveragePct).toBe(100);
    expect(cov.reviewCoveragePct).toBeCloseTo(33.3, 0);
    expect(computeScores(kb, results).categories.find((x) => x.category === 'content_quality')!.coverage).toBe(1);
  });

  it('never scores informational or spam rules', () => {
    const base = [mk('TECH-001', 'passed')];
    const noisy = [...base, mk('ONP-011', 'failed'), mk('SD-001', 'warning'), mk('SPM-001', 'failed'), mk('TECH-014', 'warning')];
    expect(computeScores(kb, noisy).overall.score).toBe(computeScores(kb, base).overall.score);
  });

  it('caps the score of a page Google cannot index as itself (empty app shell, or JavaScript sends the URL elsewhere)', () => {
    for (const id of ['TECH-010', 'TECH-002']) {
      const results = [...PASSING.filter((r) => r.ruleId !== id), mk(id, 'failed')];
      const s = computeScores(kb, results);
      expect(s.overall.score).toBeLessThanOrEqual(70);
      expect(s.overall.capsApplied.map((c) => c.ruleId)).toContain(id);
    }
  });

  it('applies and explains score caps, keeping the uncapped score visible', () => {
    const good = [...PASSING, mk('TECH-003', 'failed')];
    const s = computeScores(kb, good);
    expect(s.overall.capsApplied.length).toBe(1);
    expect(s.overall.score).toBe(40);
    expect(s.overall.uncappedScore).toBeGreaterThan(40);
    expect(s.overall.note).toMatch(/capped/i);
  });

  it('returns no overall score when there is too little evidence, instead of inventing one', () => {
    const s = computeScores(kb, [mk('TECH-001', 'passed'), mk('CQ-007', 'not_verifiable', { unverifiableKind: 'data_unavailable' }), mk('CQ-008', 'not_verifiable', { unverifiableKind: 'data_unavailable' }), mk('CQ-009', 'not_verifiable', { unverifiableKind: 'data_unavailable' }), mk('ONP-001', 'not_verifiable', { unverifiableKind: 'data_unavailable' }), mk('ONP-002', 'not_verifiable', { unverifiableKind: 'data_unavailable' }), mk('TECH-012', 'not_verifiable', { unverifiableKind: 'data_unavailable' }), mk('LNK-004', 'not_verifiable', { unverifiableKind: 'data_unavailable' })]);
    expect(s.overall.score).toBeNull();
    expect(s.overall.note).toMatch(/Only \d+ scored check|Too few checks/);
  });

  it('computes AIO separately from the SEO score, with shared checks counted once in each', () => {
    const { results } = evaluate(articleHtml(), {}, { contentType: 'blog_article' });
    const s = score(results);
    expect(s.aio.score).not.toBeNull();
    // a page that blocks snippets fails AIO but keeps its SEO score
    const blocked = score(evaluate(articleHtml({ head: '<meta name="robots" content="nosnippet">' }), {}, { contentType: 'blog_article' }).results);
    expect(blocked.aio.score).toBeLessThanOrEqual(30);
    expect(blocked.overall.score).toBeGreaterThan(70);
  });

  it('rates by the configured bands', () => {
    expect(computeScores(kb, PASSING).overall.rating).toBe('excellent');
    expect(computeScores(kb, PASSING.map((r) => ({ ...r, status: 'failed' as const }))).overall.rating).toBe('poor');
  });
});
