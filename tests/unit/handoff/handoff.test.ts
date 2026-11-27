import { describe, expect, it } from 'vitest';
import { buildPack } from '../../../src/modules/handoff/services/handoffService';
import { buildHtml, buildInstructions, mapVerdict } from '../../../src/modules/handoff/services/snippets';
import { handoffToHtml, handoffToMarkdown } from '../../../src/modules/handoff/report/render';

describe('handoff snippets', () => {
  it('builds escaped HTML for each change type', () => {
    expect(buildHtml('replace_title', 'A "b" <i>')).toBe('<title>A &quot;b&quot; &lt;i&gt;</title>');
    expect(buildHtml('replace_meta_description', 'x" onload="y')).toBe('<meta name="description" content="x&quot; onload=&quot;y">');
    expect(buildHtml('replace_h1', '<script>')).toBe('<h1>&lt;script&gt;</h1>');
    expect(buildHtml('rename_heading', 'New')).toBe('<h2>New</h2>');
    expect(buildHtml('insert_section', '## Head\n\nSome **bold** <b>x</b>')).toContain('<h2>Head</h2>');
    expect(buildHtml('insert_section', 'a <b>x</b>')).toContain('&lt;b&gt;');
    expect(buildHtml('add_table', '| a | b |\n|---|---|\n| 1 | 2 |')).toContain('<table>');
    expect(buildHtml('insert_link', 'see [guide](https://e.com/a?x=1&y=2)')).toBe('<a href="https://e.com/a?x=1&amp;y=2">guide</a>');
    expect(buildHtml('insert_link', '[bad](javascript:alert(1))')).toBeNull();
    expect(buildHtml('developer_task', 'x')).toBeNull();
    expect(buildInstructions('replace_title', { before: null, after: 'New', target: null })).toBe('Replace the page title (the SEO title) with: "New"');
  });

  it('maps re-audit outcomes to verified, unverified and worse', () => {
    expect(mapVerdict({ outcome: 'improved' }).status).toBe('verified');
    expect(mapVerdict({ outcome: 'partly_improved' }).status).toBe('verified');
    const nc = mapVerdict({ outcome: 'no_change' });
    expect(nc.status).toBe('unverified');
    expect(nc.explanation).toMatch(/no measurable change/);
    expect(mapVerdict({ outcome: 'not_measurable' }).status).toBe('unverified');
    expect(mapVerdict({ outcome: 'confirmed_in_copy' })).toMatchObject({ status: 'verified', doNotPublish: false });
    expect(mapVerdict({ outcome: 'check_failed' }).status).toBe('unverified');
    expect(mapVerdict({ outcome: 'worse' })).toMatchObject({ status: 'worse', doNotPublish: true });
    expect(mapVerdict(undefined).status).toBe('unverified');
  });

  it('builds a pack with only applied changes, filters by verdict, and escapes the rendered report', () => {
    const reaudit = {
      id: 'r1', draftId: 'd1', planId: 'p1', url: 'https://e.com/',
      report: { pages: [
        { pageUrl: 'https://e.com/', status: 'completed', before: { seo: 50, aio: 40 }, after: { seo: 60, aio: 40 }, stillNeedsWork: [{ kind: 'failing_rule', text: 'Fix <b>this</b>' }],
          applied: [{ changeId: 'CHG-1', recommendationId: 'R1', type: 'replace_title', applied: true }, { changeId: 'CHG-2', recommendationId: 'R2', type: 'replace_h1', applied: true }, { changeId: 'CHG-3', recommendationId: 'R1', type: 'rename_heading', applied: false }],
          verdicts: [{ recommendationId: 'R1', title: 'T', outcome: 'improved', explanation: 'ok' }, { recommendationId: 'R2', title: 'H', outcome: 'no_change', explanation: '' }] },
        { pageUrl: 'https://e.com/x', status: 'failed', applied: [], verdicts: [] },
      ] },
    };
    const draft = { pages: [{ pageUrl: 'https://e.com/', changes: [
      { id: 'CHG-1', recommendationId: 'R1', type: 'replace_title', after: '<img src=x onerror=1>', before: 'Old', status: 'accepted' },
      { id: 'CHG-2', recommendationId: 'R2', type: 'replace_h1', after: 'H', status: 'accepted' },
      { id: 'CHG-3', recommendationId: 'R1', type: 'rename_heading', after: 'Z', status: 'accepted' },
      { id: 'CHG-4', recommendationId: 'R3', type: 'developer_task', after: 'Do it', status: 'accepted' },
    ] }] };
    const all = buildPack(reaudit, draft, false);
    expect(all.pages).toHaveLength(1);
    expect(all.pages[0]!.changes.map((c) => c.changeId)).toEqual(['CHG-1', 'CHG-2']);
    expect(all.pages[0]!.needsAPerson.map((c) => c.changeId)).toEqual(['CHG-4']);
    const only = buildPack(reaudit, draft, true);
    expect(only.pages[0]!.changes.map((c) => c.changeId)).toEqual(['CHG-1']);
    const html = handoffToHtml(all);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>this</b>');
    expect(html).toContain('&lt;img');
    expect(handoffToMarkdown(all)).toContain('Needs a person');
  });
});
