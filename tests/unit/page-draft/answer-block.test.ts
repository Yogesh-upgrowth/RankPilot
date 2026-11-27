import { describe, expect, it } from 'vitest';
import { buildPreview } from '../../../src/modules/page-draft-generator/engine/assemble';
import { allowedTypes, draftDeterministic } from '../../../src/modules/page-draft-generator/engine/deterministic';
import type { PageChange } from '../../../src/modules/page-draft-generator/types';
import type { Recommendation } from '../../../src/modules/seo-improvement-strategist/types';
import { doc, pageFor, prose } from '../../strategist-helpers';

const rec = (o: Partial<Recommendation> & { proposedValue?: string | null } = {}) =>
  ({
    id: 'REC-9', pageUrl: 'https://example.test/p', title: 'Answer "pin code" at the top of the page', category: 'content_addition', requiresResearch: false, developerAction: false, scope: 'page', confidence: 0.6, affectedUrls: [],
    affectedComponent: null, evidence: { sourceRuleIds: [], observed: '', affectedSection: 'top of page', quotes: [] },
    guidance: { currentValue: null, proposedValue: o.proposedValue === undefined ? 'Sector 21, Gurgaon pin code: 122016.' : o.proposedValue, proposalBasis: 'Built from the heading and "Pin code 122016".', links: [], requiredPoints: [] },
    verification: { howToVerify: 'x' }, ...o,
  }) as unknown as Recommendation;

describe('answer block drafting', () => {
  it('turns the recommendation into an insert_section under the H1', () => {
    const out = draftDeterministic(rec(), []);
    expect(out.needsAi).toBeUndefined();
    expect(out.changes).toHaveLength(1);
    expect(out.changes[0]).toMatchObject({ type: 'insert_section', target: '<h1>', before: null, after: 'Sector 21, Gurgaon pin code: 122016.', placement: 'Directly after the main heading', origin: 'deterministic', confidence: 0.6 });
    expect(out.changes[0]!.basis).toContain('Pin code 122016');
  });

  it('without a proposed value it is not drafted by the answer-block branch', () => {
    const out = draftDeterministic(rec({ proposedValue: null }), []);
    expect(out.changes.some((c) => c.target === '<h1>')).toBe(false);
    expect(allowedTypes(rec())).toEqual(['insert_section']);
  });

  it('the preview shows the line right after the main heading', () => {
    const page = pageFor(doc({ h1: 'Sector 21, Gurgaon', body: `<p>${prose(5)}</p>` }), 'https://example.test/p');
    const c = { ...draftDeterministic(rec(), []).changes[0]!, id: 'c1', status: 'proposed', review: null } as unknown as PageChange;
    const md = buildPreview(page, [c]);
    expect(md.indexOf('Main heading (H1)')).toBeLessThan(md.indexOf('Sector 21, Gurgaon pin code: 122016.'));
    expect(md.indexOf('Sector 21, Gurgaon pin code: 122016.')).toBeLessThan(md.indexOf(prose(5).slice(0, 20)));
  });
});
