import { describe, expect, it } from 'vitest';
import { brandTokens, isBranded, keywordFromText, resolveKeyword } from '../../../src/modules/competitor-benchmark/engine/keyword';

const q = (query: string, impressions: number, position = 8) => ({ query, impressions, clicks: Math.round(impressions / 50), ctr: 0.02, position });

describe('brand tokens', () => {
  it('takes the registrable label of the host and the words of og:site_name', () => {
    expect(brandTokens('www.homzrealtor.co.in', 'Homz Realtor')).toEqual(expect.arrayContaining(['homzrealtor', 'homz', 'realtor']));
    expect(brandTokens('blog.example.com')).toEqual(['example']);
  });
  it('recognises the brand inside a query or title segment', () => {
    const b = brandTokens('homzrealtor.com', 'Homz Realtor');
    expect(isBranded('Homz Realtor', b)).toBe(true);
    expect(isBranded('homzrealtor reviews', b)).toBe(true);
    expect(isBranded('2 bhk flats in baner', b)).toBe(false);
  });
});

describe('keyword from a title', () => {
  const brand = brandTokens('homzrealtor.com', 'Homz Realtor');
  it('drops the brand segment', () => {
    expect(keywordFromText('2 BHK Flats in Baner, Pune | Homz Realtor', brand)).toBe('2 bhk flats in baner pune');
    expect(keywordFromText('Homz Realtor - Flats for sale in Wakad', brand)).toBe('flats for sale in wakad');
  });
  it('returns null for a title that is only the brand or a page label', () => {
    expect(keywordFromText('Homz Realtor', brand)).toBeNull();
    expect(keywordFromText('Contact us | Homz Realtor', brand)).toBeNull();
    expect(keywordFromText(null, brand)).toBeNull();
  });
});

describe('resolveKeyword', () => {
  const base = { title: '2 BHK Flats in Baner | Homz Realtor', h1: 'Flats in Baner', host: 'homzrealtor.com', siteName: 'Homz Realtor' };

  it('prefers what the user typed', () => {
    const r = resolveKeyword({ ...base, userKeyword: '  3 BHK Flats Baner ', gscQueries: [q('flats in baner', 900)] });
    expect(r).toMatchObject({ keyword: '3 bhk flats baner', source: 'user' });
    expect(r.alternatives.map((a) => a.keyword)).toContain('flats in baner');
  });

  it('then the top Search Console query by impressions, skipping branded and one-word queries', () => {
    const r = resolveKeyword({ ...base, gscQueries: [q('homz realtor baner', 5000), q('baner', 3000), q('flats in baner', 900), q('2 bhk baner', 1200)], gscDays: 28 });
    expect(r.keyword).toBe('2 bhk baner');
    expect(r.source).toBe('search_console');
    expect(r.basis).toMatch(/1,200 impressions in the last 28 days/);
    expect(r.alternatives[0]).toMatchObject({ keyword: 'flats in baner', source: 'search_console', impressions: 900 });
  });

  it('then the title without the brand, then the H1', () => {
    expect(resolveKeyword(base)).toMatchObject({ keyword: '2 bhk flats in baner', source: 'title' });
    expect(resolveKeyword({ ...base, title: 'Homz Realtor' })).toMatchObject({ keyword: 'flats in baner', source: 'h1' });
  });

  it('never invents a keyword', () => {
    const r = resolveKeyword({ title: 'Home', h1: null, host: 'example.com' });
    expect(r.keyword).toBeNull();
    expect(r.source).toBeNull();
    expect(r.basis).toMatch(/No keyword/);
  });
});
