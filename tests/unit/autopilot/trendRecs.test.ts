import { describe, expect, it } from 'vitest';
import { focusRecommendations, trendRecommendations } from '../../../src/modules/autopilot/services/trendRecs';
import { allowedTypes, draftDeterministic } from '../../../src/modules/page-draft-generator/engine/deterministic';
import { recommendationSchema, type Recommendation } from '../../../src/modules/seo-improvement-strategist/types';

const focus = { topic: 'Sector 56 Gurgaon', phrases: ['sector 56 gurgaon metro', 'sector 56 gurgaon market'], questions: ['is sector 56 gurgaon a posh area', 'how to reach sector 56 gurgaon by metro'] };
const PAGE = 'https://www.homzrealtor.com/project-listing/gurgaon/sectors/sector-56';

describe('trendRecommendations', () => {
  it('gives a page the audit found nothing wrong with a title, description and answers recommendation', () => {
    const recs = trendRecommendations([], [PAGE], focus);
    expect(recs.map((r) => r.affectedComponent ?? r.category)).toEqual(['<title>', '<meta name="description">', 'content_addition']);
    for (const r of recs) expect(recommendationSchema.safeParse(r).success).toBe(true);
    // the wording's evidence goes with it, so a later check knows why these words are there
    expect(recs[0]!.searches).toEqual(focus.phrases);
    expect(recs.map((r) => r.id)).toEqual(['REC-001', 'REC-002', 'REC-003']);
  });

  it('leaves them for the AI stage to write, as title, description and a new section', () => {
    const [t, m, c] = trendRecommendations([], [PAGE], focus) as [Recommendation, Recommendation, Recommendation];
    expect(allowedTypes(t)).toEqual(['replace_title']);
    expect(allowedTypes(m)).toEqual(['replace_meta_description']);
    expect(allowedTypes(c)).toEqual(['insert_section']);
    for (const r of [t, m, c]) expect(draftDeterministic(r, []).needsAi).toBe(true);
    expect(c.guidance.requiredPoints).toEqual(focus.questions);
  });

  it('does not repeat what the audit already recommends for that page, and numbers after the existing ones', () => {
    const [t] = trendRecommendations([], [PAGE], focus) as [Recommendation];
    const existing = [{ ...t, id: 'REC-007' }];
    const more = trendRecommendations(existing, [PAGE], focus);
    expect(more.map((r) => r.affectedComponent ?? r.category)).toEqual(['<meta name="description">', 'content_addition']);
    expect(more[0]!.id).toBe('REC-008');
  });

  it('skips the answers recommendation when no questions were found', () => {
    expect(trendRecommendations([], [PAGE], { ...focus, questions: [] }).map((r) => r.category)).toEqual(['metadata_improvement', 'metadata_improvement']);
  });

  it('leaves a page alone that the trend is not about, and a title that already says it', () => {
    const other = PAGE.replace('sector-56', 'sector-57');
    expect(trendRecommendations([], [other], focus)).toEqual([]);
    const fine = { url: PAGE, title: 'Sector 56 Gurgaon: Metro, Market & Homes', description: null };
    const recs = trendRecommendations([], [fine], { ...focus, phrases: ['sector 56 gurgaon metro'] });
    expect(recs.map((r) => r.affectedComponent ?? r.category)).toEqual(['<meta name="description">', 'content_addition']);
  });
});

describe('focusRecommendations', () => {
  const page = { url: PAGE, title: 'Sector 56 Gurgaon: Metro, Market & Homes', description: 'Sector 56 Gurgaon at a glance: metro, market, schools and homes for sale, with what living there is like.' };
  const f = { url: PAGE, name: 'Sector 56', why: '', query: 'sector 56 gurgaon metro', searches: ['sector 56 gurgaon'], questions: [], add: [] };
  const parts = (over: object) => focusRecommendations([], [page], [{ ...f, ...over }]).map((r) => r.affectedComponent);
  it('rewords a title that already names what people type only when nobody clicks it', () => {
    expect(parts({})).not.toContain('<title>');
    expect(parts({ reword: true })).toContain('<title>');
  });
});
