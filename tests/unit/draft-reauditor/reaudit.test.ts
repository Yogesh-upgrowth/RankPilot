import { describe, expect, it } from 'vitest';
import { applyChanges, markdownToHtml, normalizeHtml, type ChangeInput } from '../../../src/modules/draft-reauditor/engine/applyChanges';
import { diffRules, judgeRecommendations, stillNeedsWork, type RuleLike } from '../../../src/modules/draft-reauditor/engine/compare';
import type { AppliedChange } from '../../../src/modules/draft-reauditor/types';

const HTML = `<html><head><title>Old title</title></head><body><main>
<h1>Flats in Sector 56</h1>
<p>Our team lists verified flats. Read our buying guide before you visit.</p>
<h2>How It Works</h2><p>Pick a flat and book a visit.</p>
<h2>Pricing</h2><p>Prices start at 1 crore.</p>
</main></body></html>`;

const ch = (o: Partial<ChangeInput> & { type: string; after: string }): ChangeInput => ({ id: 'CHG-001', recommendationId: 'REC-001', target: null, before: null, ...o });
const run = (changes: ChangeInput[]) => applyChanges(normalizeHtml(HTML), changes);

describe('markdownToHtml', () => {
  it('converts headings, paragraphs, lists, tables and links, and escapes everything else', () => {
    const h = markdownToHtml('### Title\n\nSome **bold** <b>x</b> text with [a link](https://e.test/a).\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |');
    expect(h).toContain('<h3>Title</h3>');
    expect(h).toContain('<strong>bold</strong>');
    expect(h).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(h).toContain('<a href="https://e.test/a">a link</a>');
    expect(h).toContain('<ul><li>one</li><li>two</li></ul>');
    expect(h).toContain('<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>');
  });
  it('drops a link whose address is not http(s), relative, anchor or mailto', () => {
    expect(markdownToHtml('[x](javascript:alert(1))')).not.toContain('<a');
  });
});

describe('applyChanges', () => {
  it('replaces the title, adds a meta description and replaces the H1', () => {
    const { html, applied } = run([
      ch({ id: 'CHG-001', type: 'replace_title', after: 'Verified flats in Sector 56 | Homz' }),
      ch({ id: 'CHG-002', type: 'replace_meta_description', after: 'Browse verified flats in Sector 56, Gurgaon.' }),
      ch({ id: 'CHG-003', type: 'replace_h1', after: 'Verified flats in Sector 56' }),
    ]);
    expect(applied.every((a) => a.applied)).toBe(true);
    expect(html).toContain('<title>Verified flats in Sector 56 | Homz</title>');
    expect(html).toContain('name="description" content="Browse verified flats in Sector 56, Gurgaon."');
    expect(html).toContain('<h1>Verified flats in Sector 56</h1>');
  });

  it('renames a heading that exists and refuses one that does not', () => {
    const { html, applied } = run([ch({ id: 'CHG-001', type: 'rename_heading', before: 'How It Works', after: 'How to book a flat' }), ch({ id: 'CHG-002', type: 'rename_heading', before: 'Nope', after: 'X' })]);
    expect(html).toContain('<h2>How to book a flat</h2>');
    expect(applied[1]!.applied).toBe(false);
    expect(applied[1]!.reason).toMatch(/not found/);
  });

  it('inserts a section after the end of the named section, before the next heading', () => {
    const { html, applied } = run([ch({ type: 'insert_section', target: 'How It Works', after: '### Visit checklist\n\nBring an ID.' })]);
    expect(applied[0]).toMatchObject({ applied: true, placement: 'exact' });
    const at = (s: string) => html.indexOf(s);
    expect(at('Pick a flat')).toBeLessThan(at('Visit checklist'));
    expect(at('Visit checklist')).toBeLessThan(at('<h2>Pricing</h2>'));
  });

  it('puts a section at the end of the main content and says so when its heading is not on the page', () => {
    const { html, applied } = run([ch({ type: 'insert_section', target: 'Missing', after: '### Extra\n\nText.' })]);
    expect(applied[0]).toMatchObject({ applied: true, placement: 'approximate' });
    expect(html.indexOf('Extra')).toBeGreaterThan(html.indexOf('Prices start'));
  });

  it('links words that are already in the sentence, only inside that sentence', () => {
    const { html, applied } = run([ch({ type: 'insert_link', before: 'Read our buying guide before you visit.', after: 'Read our [buying guide](https://e.test/guide) before you visit.' })]);
    expect(applied[0]!.applied).toBe(true);
    expect(html).toContain('<a href="https://e.test/guide">buying guide</a>');
    expect(html.match(/<a /g)?.length).toBe(1);
  });

  it('does not link when the sentence is not on the page', () => {
    const { applied } = run([ch({ type: 'insert_link', before: 'A sentence that is not here.', after: 'A [sentence](https://e.test/x) that is not here.' })]);
    expect(applied[0]!.applied).toBe(false);
  });

  it('never applies a visual specification or a developer task', () => {
    const { html, applied } = run([ch({ id: 'CHG-001', type: 'add_visual_spec', after: 'Add a chart' }), ch({ id: 'CHG-002', type: 'developer_task', after: 'Fix noindex' })]);
    expect(applied.map((a) => a.applied)).toEqual([false, false]);
    expect(html).toBe(normalizeHtml(HTML));
  });

  it('does not change the original string and is deterministic', () => {
    const base = normalizeHtml(HTML);
    const a = applyChanges(base, [ch({ type: 'replace_title', after: 'New' })]).html;
    expect(applyChanges(base, [ch({ type: 'replace_title', after: 'New' })]).html).toBe(a);
    expect(base).toContain('Old title');
  });
});

const R = (ruleId: string, status: RuleLike['status'], severity = 'medium'): RuleLike => ({ ruleId, ruleName: `Rule ${ruleId}`, status, severity });

describe('diffRules and judgeRecommendations', () => {
  it('splits rules into improved, regressed and unchanged; a rule that stops being checkable counts as a loss', () => {
    const d = diffRules([R('A', 'failed', 'high'), R('B', 'passed'), R('C', 'warning'), R('D', 'passed'), R('E', 'failed')], [R('A', 'passed'), R('B', 'failed'), R('C', 'warning'), R('D', 'not_verifiable'), R('E', 'not_applicable')]);
    expect(d.improved.map((x) => x.ruleId)).toEqual(['A']);
    expect(d.regressed.map((x) => x.ruleId).sort()).toEqual(['B', 'D']);
    expect(d.unchanged).toBe(2);
  });

  const applied = (id: string, rec: string, ok = true): AppliedChange => ({ changeId: id, recommendationId: rec, type: 'replace_title', applied: ok, reason: ok ? null : 'nope', placement: null });
  const recs = [
    { id: 'REC-001', title: 'Fix A', sourceRuleIds: ['A'] },
    { id: 'REC-002', title: 'Fix B', sourceRuleIds: ['B', 'C'] },
    { id: 'REC-003', title: 'Fix X', sourceRuleIds: [] },
    { id: 'REC-004', title: 'Fix D', sourceRuleIds: ['D'] },
    { id: 'REC-005', title: 'Fix E', sourceRuleIds: ['E'] },
  ];
  const before = [R('A', 'failed'), R('B', 'failed'), R('C', 'failed'), R('D', 'passed'), R('E', 'failed')];
  const after = [R('A', 'passed'), R('B', 'passed'), R('C', 'failed'), R('D', 'failed'), R('E', 'failed')];
  const v = judgeRecommendations(recs, [applied('CHG-001', 'REC-001'), applied('CHG-002', 'REC-002'), applied('CHG-003', 'REC-003'), applied('CHG-004', 'REC-004'), applied('CHG-005', 'REC-005', false)], before, after);
  const by = (id: string) => v.find((x) => x.recommendationId === id)!;

  it('judges each recommendation by the audit rules it came from, not by whether text was written', () => {
    expect(by('REC-001').outcome).toBe('improved');
    expect(by('REC-002').outcome).toBe('partly_improved');
    expect(by('REC-003').outcome).toBe('not_measurable');
    expect(by('REC-004').outcome).toBe('worse');
    expect(by('REC-005').outcome).toBe('not_applied');
  });

  it('reports no change when the rule already passed or did not move', () => {
    const w = judgeRecommendations([{ id: 'REC-001', title: 'x', sourceRuleIds: ['A'] }], [applied('CHG-001', 'REC-001')], [R('A', 'passed')], [R('A', 'passed')]);
    expect(w[0]!.outcome).toBe('no_change');
    const z = judgeRecommendations([{ id: 'REC-001', title: 'x', sourceRuleIds: ['A'] }], [applied('CHG-001', 'REC-001')], [R('A', 'failed')], [R('A', 'failed')]);
    expect(z[0]!.outcome).toBe('no_change');
    expect(z[0]!.explanation).toMatch(/did not move/);
  });

  it('lists what still needs work: regressions first, then failing rules, unapplied changes, undrafted items and unmeasured checks', () => {
    const items = stillNeedsWork({
      after: [R('E', 'failed', 'high'), R('F', 'warning', 'low'), R('G', 'passed')],
      regressed: [{ ruleId: 'D', ruleName: 'Rule D', severity: 'medium', before: 'passed', after: 'failed' }],
      applied: [applied('CHG-005', 'REC-005', false)],
      notDrafted: [{ recommendationId: 'REC-009', title: 'Alt text', reason: 'Needs a person' }],
      aiRulesNotRun: 4,
    });
    expect(items.map((i) => i.kind)).toEqual(['regression', 'failing_rule', 'failing_rule', 'change_not_applied', 'not_drafted', 'not_measured']);
    expect(items[1]!.ruleId).toBe('E');
  });
});
