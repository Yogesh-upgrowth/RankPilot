import { describe, expect, it } from 'vitest';
import { trendRecommendations } from '../../../src/modules/autopilot/services/trendRecs';
import { allowedTypes, draftDeterministic } from '../../../src/modules/page-draft-generator/engine/deterministic';
import { recommendationSchema, type Recommendation } from '../../../src/modules/seo-improvement-strategist/types';

const focus = { topic: 'Sector 56 Gurgaon', phrases: ['sector 56 gurgaon metro', 'sector 56 gurgaon market'], questions: ['is sector 56 gurgaon a posh area', 'how to reach sector 56 gurgaon by metro'] };
const PAGE = 'https://www.homzrealtor.com/project-listing/gurgaon/sectors/sector-56';

describe('trendRecommendations', () => {
  it('gives a page the audit found nothing wrong with a title, description and answers recommendation', () => {
    const recs = trendRecommendations([], [PAGE], focus);
    expect(recs.map((r) => r.affectedComponent ?? r.category)).toEqual(['<title>', '<meta name="description">', 'content_addition']);
    for (const r of recs) expect(recommendationSchema.safeParse(r).success).toBe(true);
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
});
