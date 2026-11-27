import { describe, expect, it } from 'vitest';
import { validateAiChange } from '../../../src/modules/page-draft-generator/ai/draftAi';
import { draftDeterministic } from '../../../src/modules/page-draft-generator/engine/deterministic';
import { findComparableTable } from '../../../src/modules/page-draft-generator/engine/table';
import { PROMPT_VERSION } from '../../../src/modules/page-draft-generator/types';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import type { PageInput } from '../../../src/modules/seo-improvement-strategist/engine/util';
import type { Recommendation } from '../../../src/modules/seo-improvement-strategist/types';
import { doc, pageFor, prose } from '../../strategist-helpers';

const kb = getKnowledgeBase();
const source = { auditId: 'a1', siteAuditId: null, knowledgeBaseVersion: kb.version, scoringVersion: null, auditedAt: null };
const plan = (pages: PageInput[]) => buildImprovementPlan({ mode: 'page', pages, siteSummary: null, source, userContext: {} as any, options: { useAi: false, research: false }, now: Date.parse('2026-11-18T00:00:00Z') });
const U = (p: string) => `https://example.test${p}`;

const thin = pageFor(doc({ h1: 'Registration guide', body: `<h2>Registration process</h2><p>${prose(3)}</p><h2>Overview</h2><p>Short.</p>` }), U('/guide'));
const item = (o: Record<string, unknown>, target = 'Overview', basis = 'Short.') => ({ type: 'insert_section', target, after: 'Explain what this part covers, using the steps above. [ADD: your fee schedule]', basis, placeholders: [], confidence: 0.9, ...o }) as never;
let rec: Recommendation;
const getRec = async () => { rec ??= (await plan([thin])).recommendations.find((x) => x.category === 'content_addition')!; return rec; };

describe('prompt version', () => {
  it('is page-draft-1.1', () => expect(PROMPT_VERSION).toBe('page-draft-1.1'));
});

describe('AI quality gate', () => {
  it.each([
    ['filler that states an absence and offers a service', 'No additional description is provided for photos and plans on this page. To view the latest images, request the current version from the developer, an advisor can send it to you.', /lacks|promises/],
    ['a problem description', 'No projects are currently listed under this heading. The page shows "No projects found".', /lacks/],
    ['coming soon', 'Details are coming soon for the registration process.', /lacks/],
    ['a promised callback', 'Registration process steps are explained here. Request a callback and our team will call you.', /promises/],
    ['a promised brochure', 'Registration process steps are explained below. A brochure can be shared with you on request.', /promises/],
    ['promotional wording not on the page', 'The registration process is highlighted as a premium option for every reader.', /promotional.*"premium"/],
    ['sentences the page does not support', 'Cheese bakeries produce wonderful sourdough loaves daily. Mountains contain glaciers across continents.', /not supported/],
  ])('refuses %s', async (_n, after, why) => {
    const v = validateAiChange(item({ after }), await getRec(), thin, undefined);
    expect('reason' in v && v.reason).toMatch(why);
  });
  it('still refuses an invented figure first (31)', async () => {
    const v = validateAiChange(item({ after: 'Registration process covers 31 steps.' }), await getRec(), thin, undefined);
    expect('reason' in v && v.reason).toMatch(/figure "31"/);
  });
  it('accepts a grounded section that restates the page', async () => {
    const v = validateAiChange(item({ after: 'The registration process is explained in plain words, with one practical detail in each sentence.' }), await getRec(), thin, undefined);
    expect('change' in v).toBe(true);
  });
  it('treats numbers in the business context as allowed, and still refuses them without it', async () => {
    const after = 'The registration process is explained here, and the office handles 40 registrations a week.';
    expect('change' in validateAiChange(item({ after }), await getRec(), thin, 'The office handles 40 registrations a week.')).toBe(true);
    const v = validateAiChange(item({ after }), await getRec(), thin, undefined);
    expect('reason' in v && v.reason).toMatch(/figure "40"/);
  });
});

const row = (n: string, price: string) => `<li>${n} ${price}</li>
`;
const projects = pageFor(
  doc({ h1: 'Gurgaon projects', body: `<h2>Project comparison</h2><p>${prose(14)} Project Alpha vs Project Beta is a common comparison.</p><ul>${row('Project Alpha', 'Rs 1.2 Cr')}${row('Project Beta', 'Rs 1.8 Cr')}${row('Project Gamma', 'Rs 2.4 Cr')}</ul><h2>Next steps</h2><p>${prose(4)}</p>` }),
  U('/projects'),
);
const noFigures = pageFor(doc({ h1: 'Gurgaon projects', body: `<h2>Project comparison</h2><p>${prose(14)} Project Alpha vs Project Beta is a common comparison.</p><h2>Next steps</h2><p>${prose(4)}</p>` }), U('/nofig'));

describe('tables from the pages own facts', () => {
  it('builds a Markdown table only from values present verbatim on the page', () => {
    const t = findComparableTable(projects, 'Project comparison');
    expect(t).not.toBeNull();
    expect(t!.rows.map((r) => r.value)).toEqual(['Rs 1.2 Cr', 'Rs 1.8 Cr', 'Rs 2.4 Cr']);
    expect(t!.markdown).toContain('| Project Alpha | Rs 1.2 Cr |');
    const text = projects.report.extracted.mainContent.text.replace(/\s+/g, ' ');
    for (const r of t!.rows) { expect(text).toContain(r.label); expect(text).toContain(r.value); }
  });
  it('finds no table when the page has no comparable figures', () => expect(findComparableTable(noFigures, 'Project comparison')).toBeNull());
  it('emits add_table for a table recommendation and keeps add_visual_spec as the fallback', async () => {
    const r = (await plan([projects])).recommendations.find((x) => x.category === 'table_addition');
    expect(r, 'a table recommendation should exist for the fixture').toBeTruthy();
    const out = draftDeterministic(r!, [projects]);
    expect(out.changes[0]).toMatchObject({ type: 'add_table', origin: 'deterministic' });
    expect(out.changes[0]!.after).toContain('Project Beta');
    expect(out.changes[0]!.basis).toContain('Project Alpha');
    const r2 = (await plan([noFigures])).recommendations.find((x) => x.category === 'table_addition');
    if (r2) expect(draftDeterministic(r2, [noFigures]).changes[0]!.type).toBe('add_visual_spec');
  });
});
