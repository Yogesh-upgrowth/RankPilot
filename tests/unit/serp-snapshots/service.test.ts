import { describe, expect, it } from 'vitest';
import { keywordKey, ownRank, toSnapshot } from '../../../src/modules/serp-snapshots/service';
import type { SerpResearchResult } from '../../../src/modules/seo-research/types';

const res = (n: number, domains: string[] = []): SerpResearchResult => ({
  keyword: 'Flats in Gurgaon',
  searchEngine: 'google',
  country: 'IN',
  language: 'en',
  location: null,
  results: Array.from({ length: n }, (_, i) => ({ position: i + 1, title: `T${i + 1}`, url: `https://${domains[i] ?? `site${i + 1}.test`}/p`, domain: domains[i] ?? `site${i + 1}.test`, snippet: null, type: 'organic' as const })),
  featuredSnippet: null,
  relatedQuestions: ['q?'],
  relatedSearches: [],
  serpFeatures: ['organic'],
  source: 'serper',
  retrievedAt: '2026-12-11T00:00:00.000Z',
});

describe('serp snapshots', () => {
  it('groups searches that differ only by case and spaces', () => {
    expect(keywordKey('  Flats   in GURGAON ')).toBe('flats in gurgaon');
  });
  it("finds the site's best rank, ignoring www and subdomains", () => {
    const r = [{ position: 3, url: 'https://www.homzrealtor.com/a', domain: 'www.homzrealtor.com' }, { position: 1, url: 'https://x.test', domain: 'x.test' }, { position: 9, url: 'https://homzrealtor.com/b', domain: 'homzrealtor.com' }];
    expect(ownRank(r, 'https://homzrealtor.com/')).toEqual({ domain: 'homzrealtor.com', position: 3, url: 'https://www.homzrealtor.com/a' });
  });
  it('says so when the site is not in the results, and does nothing without a domain', () => {
    expect(ownRank([{ position: 1, url: 'https://x.test', domain: 'x.test' }], 'homzrealtor.com')).toEqual({ domain: 'homzrealtor.com', position: null, url: null });
    expect(ownRank([], undefined)).toBeNull();
  });
  it('stores all results and no note when the count matches', () => {
    const s = toSnapshot(res(50), 50, 'site7.test');
    expect(s.returned).toBe(50);
    expect(s.note).toBeNull();
    expect(s.ownRank?.position).toBe(7);
  });
  it('says in words when fewer results came back than asked for', () => {
    const s = toSnapshot(res(10), 50);
    expect(s.requested).toBe(50);
    expect(s.returned).toBe(10);
    expect(s.note).toMatch(/Asked for 50.*gave 10/);
  });
});
