import { describe, expect, it } from 'vitest';
import { diffRules, judgeRecommendations, stillNeedsWork, type RuleLike } from '../../../src/modules/draft-reauditor/engine/compare';
import { reauditToMarkdown } from '../../../src/modules/draft-reauditor/report/markdown';
import { createReauditBody, type ReauditReport } from '../../../src/modules/draft-reauditor/types';

const R = (ruleId: string, status: RuleLike['status'], validationMethod = 'deterministic', severity = 'medium'): RuleLike => ({ ruleId, ruleName: `Rule ${ruleId}`, status, severity, validationMethod });

describe('editorial (model-judged) rules in the comparison', () => {
  it('keeps ai_assisted rules out of improved/regressed and lists them in editorial', () => {
    const d = diffRules(
      [R('A', 'failed'), R('CQ-007', 'warning', 'ai_assisted'), R('CQ-008', 'passed', 'ai_assisted'), R('CQ-009', 'not_verifiable', 'ai_assisted')],
      [R('A', 'passed'), R('CQ-007', 'passed', 'ai_assisted'), R('CQ-008', 'warning', 'ai_assisted'), R('CQ-009', 'not_verifiable', 'ai_assisted')],
    );
    expect(d.improved.map((x) => x.ruleId)).toEqual(['A']);
    expect(d.regressed).toEqual([]);
    expect(d.editorial.map((x) => [x.ruleId, x.before, x.after])).toEqual([['CQ-007', 'warning', 'passed'], ['CQ-008', 'passed', 'warning']]);
    expect(d.unchanged).toBe(1);
  });

  it('does not let editorial rules decide recommendation verdicts', () => {
    const applied = [{ changeId: 'C1', recommendationId: 'REC-1', type: 't', applied: true, reason: null, placement: 'exact' as const }];
    const v = judgeRecommendations([{ id: 'REC-1', title: 't', sourceRuleIds: ['CQ-007'] }], applied, [R('CQ-007', 'warning', 'ai_assisted')], [R('CQ-007', 'passed', 'ai_assisted')]);
    expect(v[0]!.outcome).toBe('not_measurable');
  });

  it('omits the not_measured item when the AI ran, keeps it otherwise', () => {
    const base = { after: [], regressed: [], applied: [], notDrafted: [] };
    expect(stillNeedsWork({ ...base, aiRulesNotRun: 0 }).some((i) => i.kind === 'not_measured')).toBe(false);
    expect(stillNeedsWork({ ...base, aiRulesNotRun: 3 }).some((i) => i.kind === 'not_measured')).toBe(true);
  });

  it('defaults aiAssist to false and prints the editorial section', () => {
    expect(createReauditBody.parse({ draftId: 'a'.repeat(24) }).aiAssist).toBe(false);
    const snap = { seo: 50, aio: 50, coveragePct: 50, words: 100 };
    const report: ReauditReport = {
      schemaVersion: '1.0', engineVersion: 't', draft: { id: 'd', planId: 'p', url: 'https://x.test' }, include: 'accepted',
      pages: [{ pageUrl: 'https://x.test/', status: 'completed', error: null, before: snap, after: snap, applied: [], improved: [], regressed: [], verdicts: [], stillNeedsWork: [], unchangedRules: 0, editorial: [{ ruleId: 'CQ-007', ruleName: 'Depth', severity: 'medium', before: 'warning', after: 'passed' }], ai: { requested: true, ran: true, provider: 'fake', model: 'm', inputTokens: 10, outputTokens: 5, estimatedCostUsd: null, note: null } }],
      summary: { pages: 1, changesApplied: 0, changesNotApplied: 0, improvedRules: 0, regressedRules: 0, outcomes: { improved: 0, partly_improved: 0, no_change: 0, worse: 0, not_measurable: 0, not_applied: 0, confirmed_in_copy: 0, check_failed: 0 } },
      notes: [],
    };
    const md = reauditToMarkdown(report);
    expect(md).toContain('Depth: warning → passed');
    expect(md).toContain('Editorial checks are judged by a language model and can vary between runs; treat them as a second opinion.');
  });
});
