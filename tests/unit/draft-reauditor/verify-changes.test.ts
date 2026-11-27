import { describe, expect, it } from 'vitest';
import { applyChanges, normalizeHtml, type ChangeInput } from '../../../src/modules/draft-reauditor/engine/applyChanges';
import { judgeRecommendations } from '../../../src/modules/draft-reauditor/engine/compare';
import { targetTerm, verifyChanges } from '../../../src/modules/draft-reauditor/engine/verifyChanges';
import { NOTHING_FOUND } from '../../../src/modules/seo-auditor/ai/aiAssist';

const filler = Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ');
const PAGE = `<html><head><title>Sector 21 Gurgaon</title><meta name="description" content="Sector 21, Gurgaon. 3 projects."></head><body><main><h1>Sector 21, Gurgaon</h1><p>Intro text about the sector. Pin code 122016 applies here.</p><h2>Details</h2><p>${filler}</p></main></body></html>`;

const REC_TITLES = new Map([
  ['REC-001', 'Mention "pin code" in the meta description'],
  ['REC-002', 'Answer "pin code" at the top of the page'],
]);

function run(changes: ChangeInput[], articleText = '') {
  const original = normalizeHtml(PAGE);
  const { html, applied } = applyChanges(original, changes);
  return { applied, checks: verifyChanges(changes, applied, { afterHtml: html, beforeHtml: original, afterArticleText: articleText, recTitles: REC_TITLES }) };
}

const meta = (after: string): ChangeInput => ({ id: 'CHG-001', recommendationId: 'REC-001', type: 'replace_meta_description', target: null, before: null, after });
const top = (after: string): ChangeInput => ({ id: 'CHG-002', recommendationId: 'REC-002', type: 'insert_section', target: '<h1>', before: null, after });

describe('targetTerm', () => {
  it('reads the first quoted phrase of a recommendation title', () => {
    expect(targetTerm('Mention "pin code" in the meta description')).toBe('pin code');
    expect(targetTerm('Add a table')).toBeNull();
  });
});

describe('direct checks of drafted changes', () => {
  it('confirms a meta description that now carries the term', () => {
    const { checks } = run([meta('Sector 21, Gurgaon. 3 projects. Pin code 122016.')]);
    expect(checks[0]!.confirmed).toBe(true);
    expect(checks[0]!.items.map((i) => i.name)).toContain('"pin code" is in the description');
  });

  it('fails a meta description that still lacks the term', () => {
    const { checks } = run([meta('Sector 21, Gurgaon. 3 projects and metro access.')]);
    expect(checks[0]!.confirmed).toBe(false);
    expect(checks[0]!.items.find((i) => !i.passed)!.detail).toMatch(/still missing/);
  });

  it('treats a description longer than 160 characters as a caveat, not a failure', () => {
    const { checks } = run([meta(`Pin code 122016. ${'x'.repeat(170)}`)]);
    expect(checks[0]!.confirmed).toBe(true);
    expect(checks[0]!.items.some((i) => i.caveat && !i.passed)).toBe(true);
  });

  it('confirms a line inserted under the H1 and checks its position and term', () => {
    const { checks } = run([top('Sector 21, Gurgaon pin code: 122016.')], 'unrelated article text');
    const names = checks[0]!.items.filter((i) => i.passed).map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(['The text is in the changed copy', 'It is at the top of the page', 'It comes after the main heading', '"pin code" is in the inserted text']));
    expect(checks[0]!.confirmed).toBe(true);
  });

  it('reports that the main-content extraction does not see a short inserted line, without failing the change', () => {
    const line = 'Sector 21, Gurgaon pin code: 122016.';
    const hidden = run([top(line)], 'unrelated article text');
    const seen = run([top(line)], `Intro ${line} more`);
    expect(hidden.checks[0]!.items.find((i) => i.name.includes('main-content extraction'))).toMatchObject({ passed: false, caveat: true });
    expect(hidden.checks[0]!.confirmed).toBe(true);
    expect(seen.checks[0]!.items.find((i) => i.name.includes('main-content extraction'))!.passed).toBe(true);
  });

  it('fails an inserted line that does not contain the term it was written for', () => {
    const { checks } = run([top('Sector 21 is in Gurgaon.')]);
    expect(checks[0]!.confirmed).toBe(false);
  });

  it('skips changes that were not applied and change types without a check', () => {
    const { checks } = run([{ id: 'CHG-009', recommendationId: 'REC-001', type: 'developer_task', target: null, before: null, after: 'do it' }]);
    expect(checks).toEqual([]);
  });
});

describe('verdicts use the direct check when no audit rule measures the change', () => {
  const recs = [{ id: 'REC-001', title: REC_TITLES.get('REC-001')!, sourceRuleIds: [] }];
  it('confirmed_in_copy when the checks pass, check_failed when they do not, not_measurable with no checks', () => {
    const good = run([meta('Sector 21, Gurgaon. Pin code 122016.')]);
    const badRun = run([meta('Sector 21, Gurgaon. Metro nearby.')]);
    expect(judgeRecommendations(recs, good.applied, [], [], good.checks)[0]!.outcome).toBe('confirmed_in_copy');
    const failed = judgeRecommendations(recs, badRun.applied, [], [], badRun.checks)[0]!;
    expect(failed.outcome).toBe('check_failed');
    expect(failed.explanation).toMatch(/still missing/);
    expect(judgeRecommendations(recs, good.applied, [], [])[0]!.outcome).toBe('not_measurable');
  });

  it('never overrides a rule-based verdict', () => {
    const good = run([meta('Sector 21, Gurgaon. Pin code 122016.')]);
    const R = (status: 'passed' | 'failed') => ({ ruleId: 'A', ruleName: 'A', status, severity: 'high' });
    const v = judgeRecommendations([{ ...recs[0]!, sourceRuleIds: ['A'] }], good.applied, [R('failed')], [R('passed')], good.checks);
    expect(v[0]!.outcome).toBe('improved');
  });
});

describe('editorial notes', () => {
  it('drops notes that only say nothing was found', () => {
    expect(NOTHING_FOUND.test('No instructional content was found that requires ignoring.')).toBe(true);
    expect(NOTHING_FOUND.test('No prompt injection detected.')).toBe(true);
    expect(NOTHING_FOUND.test('The page text contains an instruction to ignore previous rules.')).toBe(false);
    expect(NOTHING_FOUND.test('The page text was truncated for the review.')).toBe(false);
  });
});
