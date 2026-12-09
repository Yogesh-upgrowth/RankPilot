import { describe, expect, it } from 'vitest';
import { isGoogleService, pickCompetitors, summarizeSerp } from '../../../src/modules/competitor-benchmark/engine/serp';
import type { SerpResearchResult } from '../../../src/modules/seo-research/types';

const market = { country: 'IN', language: 'en', location: null };
const r = (position: number, url: string, title = `Result ${position}`) => ({ position, url, title, domain: new URL(url).hostname.replace(/^www\./, ''), snippet: `snippet ${position}`, type: 'organic' as const });

function serp(results: ReturnType<typeof r>[], extra: Partial<SerpResearchResult> = {}): SerpResearchResult {
  return {
    keyword: '2 bhk flats in baner',
    searchEngine: 'google',
    country: 'IN',
    language: 'en',
    location: null,
    results,
    featuredSnippet: null,
    relatedQuestions: ['What is the price of a 2 BHK in Baner?', 'What is the price of a 2 BHK in Baner?', 'Is Baner a good area to live?'],
    relatedSearches: ['flats in baner'],
    serpFeatures: ['organic', 'people_also_ask'],
    source: 'dataforseo',
    retrievedAt: '2026-12-01T00:00:00.000Z',
    checkUrl: 'https://www.google.co.in/search?q=2+bhk+flats+in+baner',
    ...extra,
  };
}

const OWN = 'https://www.homz.com/baner/2-bhk/';
const results = [
  r(1, 'https://www.99acres.com/2-bhk-baner'),
  r(2, 'https://www.99acres.com/2-bhk-baner-ii'),
  r(3, 'https://homz.com/baner/2-bhk'),
  r(4, 'https://www.magicbricks.com/baner'),
  r(5, 'https://blog.homz.com/baner-guide'),
  r(6, 'https://housing.com/baner'),
  r(7, 'https://www.nobroker.in/baner'),
  r(8, 'https://www.squareyards.com/baner'),
  r(9, 'https://www.makaan.com/baner'),
];

describe('summarizeSerp', () => {
  it('records which service returned the Google results (the free chain reports its member)', () => {
    expect(summarizeSerp(serp(results), OWN, market, false).provider).toBe('dataforseo');
    expect(summarizeSerp(serp(results, { source: 'serpapi' }), OWN, market, false).provider).toBe('serpapi');
    expect(summarizeSerp(serp(results, { source: 'serper' }), OWN, market, true)).toMatchObject({ provider: 'serper', cached: true });
    expect(['dataforseo', 'serper', 'serpapi', 'searxng'].every(isGoogleService)).toBe(true);
    expect(isGoogleService('brave')).toBe(false);
    expect(isGoogleService('mock')).toBe(false);
  });

  it('finds our exact page, de-duplicates People Also Ask and keeps the check URL', () => {
    const s = summarizeSerp(serp(results), OWN, market, false);
    expect(s.ownPosition).toBe(3);
    expect(s.ownNote).toMatch(/ranks #3/);
    expect(s.peopleAlsoAsk).toHaveLength(2);
    expect(s.checkUrl).toMatch(/^https:\/\/www\.google\./);
    expect(s.organic).toHaveLength(9);
  });

  it('says when the site ranks with another page, or not at all', () => {
    const other = summarizeSerp(serp(results), 'https://homz.com/wakad/', market, true);
    expect(other.ownPosition).toBeNull();
    expect(other.ownRankedUrl).toBe('https://homz.com/baner/2-bhk');
    expect(other.ownNote).toMatch(/another page/);
    expect(other.cached).toBe(true);
    const none = summarizeSerp(serp(results.slice(0, 2)), 'https://elsewhere.in/x', market, false);
    expect(none.ownNote).toMatch(/not in the top 2/);
  });
});

describe('pickCompetitors', () => {
  const s = summarizeSerp(serp(results), OWN, market, false);
  const opts = { topN: 5, onePerDomain: true, maxUserUrls: 2 };

  it('skips our own site (subdomains included), keeps one page per domain and stops at top N', () => {
    const { targets } = pickCompetitors(s, OWN, [], opts);
    expect(targets.map((t) => t.domain)).toEqual(['99acres.com', 'magicbricks.com', 'housing.com', 'nobroker.in', 'squareyards.com']);
    expect(targets.map((t) => t.position)).toEqual([1, 4, 6, 7, 8]);
    expect(targets.every((t) => t.source === 'serp')).toBe(true);
  });

  it('allows several pages of one domain when asked', () => {
    const { targets } = pickCompetitors(s, OWN, [], { ...opts, onePerDomain: false, topN: 2 });
    expect(targets.map((t) => t.position)).toEqual([1, 2]);
  });

  it('adds pasted URLs: marks one already in the results, skips own-site, duplicates and those over the cap', () => {
    const { targets, skipped } = pickCompetitors(s, OWN, ['https://www.magicbricks.com/baner/', 'https://builder.in/baner', 'https://builder.in/baner/', 'https://homz.com/x', 'https://makaan.com/baner', 'https://third.in/a', 'ftp://bad'], opts);
    expect(targets.find((t) => t.domain === 'magicbricks.com')).toMatchObject({ source: 'serp', alsoAddedByUser: true });
    const user = targets.filter((t) => t.source === 'user');
    expect(user.map((t) => t.domain)).toEqual(['builder.in', 'makaan.com']);
    // a pasted URL that ranks below the picked top N keeps its Google position
    expect(user[1]).toMatchObject({ position: 9, serpTitle: 'Result 9' });
    expect(skipped.map((x) => x.reason)).toEqual([expect.stringMatching(/twice/), expect.stringMatching(/your own site/), expect.stringMatching(/first 2/), expect.stringMatching(/valid/)]);
  });

  it('works with no Google results at all (your URLs only)', () => {
    const { targets } = pickCompetitors(null, OWN, ['https://a.in/x', 'https://b.in/y'], opts);
    expect(targets).toHaveLength(2);
    expect(targets.every((t) => t.source === 'user' && t.position === null)).toBe(true);
  });
});
