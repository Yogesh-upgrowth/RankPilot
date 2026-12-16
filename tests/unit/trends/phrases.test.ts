import { describe, expect, it } from 'vitest';
import { addSighting, isTopicPhrase, rankPhrases, similar, takeDistinct, type Candidate } from '../../../src/modules/trends/phrases';

describe('isTopicPhrase', () => {
  it('keeps real estate searches about Gurgaon', () => {
    for (const k of ['flats in gurgaon', '3 bhk apartments in sector 65 gurgaon', 'new launch projects in gurugram', 'dlf villas gurgaon']) expect(isTopicPhrase(k), k).toBe(true);
  });
  it('drops noise, prices, RERA and places outside Gurgaon', () => {
    for (const k of ['gurgaon weather today', 'gurgaon sector 56 pin code', 'flats in gurgaon under 50 lakh', '2 bhk price in gurgaon', 'rera gurgaon projects', 'flats in noida', 'gurgaon jobs', 'x']) expect(isTopicPhrase(k), k).toBe(false);
  });
});

describe('similar and takeDistinct', () => {
  it('treats singular and plural forms as the same search', () => {
    expect(similar('flats in gurgaon', 'flat in gurgaon')).toBe(true);
    expect(similar('flats in gurgaon', 'villas in gurgaon')).toBe(false);
  });
  it('takes the strongest of each kind', () => {
    const rows = [{ keyword: 'flats in gurgaon' }, { keyword: 'flat in gurgaon' }, { keyword: 'villas in gurgaon' }];
    expect(takeDistinct(rows, 5).map((r) => r.keyword)).toEqual(['flats in gurgaon', 'villas in gurgaon']);
    expect(takeDistinct(rows, 1)).toHaveLength(1);
  });
});

describe('rankPhrases', () => {
  const map = new Map<string, Candidate>();
  addSighting(map, 'Villas in Gurgaon', 'suggest', 0);
  addSighting(map, 'villas in gurgaon', 'google', 2, 1.5);
  addSighting(map, 'plots in gurgaon', 'suggest', 3);
  addSighting(map, 'flats in gurgaon', 'suggest', 9);

  it('merges sightings from several sources and ranks them higher', () => {
    const r = rankPhrases([...map.values()]);
    expect(r[0]).toMatchObject({ keyword: 'villas in gurgaon', from: ['suggest', 'google'] });
  });
  it('raises a phrase with a known monthly figure, and never drops one without', () => {
    const r = rankPhrases([...map.values()], new Map([['flats in gurgaon', { volume: 40000, kind: 'measured' as const, source: 'googleads' }]]));
    const flats = r.find((x) => x.keyword === 'flats in gurgaon')!;
    expect(flats).toMatchObject({ volume: 40000, kind: 'measured', volumeSource: 'googleads' });
    expect(flats.score).toBeGreaterThan(rankPhrases([...map.values()]).find((x) => x.keyword === 'flats in gurgaon')!.score * 3);
    // two phrases the sources show equally: the one more people search comes first
    const eq = new Map<string, Candidate>();
    addSighting(eq, 'a gurgaon', 'suggest', 0);
    addSighting(eq, 'b gurgaon', 'suggest', 0);
    expect(rankPhrases([...eq.values()], new Map([['b gurgaon', { volume: 500, kind: 'measured' as const, source: 'import:keyword_planner' }]]))[0]!.keyword).toBe('b gurgaon');
    expect(r).toHaveLength(3);
    expect(r.find((x) => x.keyword === 'plots in gurgaon')).toMatchObject({ volume: null, kind: 'none' });
  });
});
