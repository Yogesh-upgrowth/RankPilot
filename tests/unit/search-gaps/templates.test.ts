import { describe, expect, it } from 'vitest';
import { isSearcherIntent } from '../../../src/modules/seo-improvement-strategist/engine/searchAware';
import { groupTemplates, templatePattern } from '../../../src/modules/search-gaps/services/templates';
import type { ScanPage } from '../../../src/modules/search-gaps/types';

const H = 'https://www.homzrealtor.com';
const page = (path: string, status: ScanPage['status'], impressions: number, gaps: ScanPage['gaps'] = []): ScanPage => ({ url: H + path, impressions, clicks: 0, ctr: 0, position: 10, status, gaps, error: null });
const gap = (kind: 'description' | 'title' | 'answer_block', term: string, proposed: string | null = 'Pin code 1.') => ({ kind, term, proposed, basis: 'b' });

describe('isSearcherIntent: only specific answers are acted on', () => {
  it('accepts the kinds of information searchers ask a page for', () => {
    for (const t of ['pin code', 'pincode', 'nearest metro', 'metro', 'circle rate', 'floor plan', 'rera', 'distance']) expect(isSearcherIntent(t), t).toBe(true);
  });
  it('rejects generic words and place names that only stuff a title', () => {
    for (const t of ['price', 'real estate', 'properties', 'square feet', 'gurugram', 'kanhai', 'resale', 'luxury']) expect(isSearcherIntent(t), t).toBe(false);
  });
});

describe('templatePattern', () => {
  it('replaces the page-specific segment with *', () => {
    expect(templatePattern(`${H}/project-listing/gurgaon/sectors/sector-21`)).toBe('/project-listing/gurgaon/sectors/*');
    expect(templatePattern(`${H}/project-listing/gurgaon/spaze-itech-park`)).toBe('/project-listing/gurgaon/*');
    expect(templatePattern(`${H}/developer/adani/luxury/`)).toBe('/developer/*/luxury');
    expect(templatePattern(`${H}/project-listing/gurgaon/dlf-the-aralias/flat`)).toBe('/project-listing/gurgaon/*/flat');
    expect(templatePattern(`${H}/buy-property`)).toBe('/buy-property');
  });
});

describe('groupTemplates', () => {
  const pages = [
    page('/project-listing/gurgaon/sectors/sector-21', 'gap', 152, [gap('answer_block', 'pin code', 'Sector 21 pin code: 122016.')]),
    page('/project-listing/gurgaon/sectors/sector-45', 'gap', 53, [gap('answer_block', 'pin code', 'Sector 45 pin code: 122003.')]),
    page('/project-listing/gurgaon/sectors/sector-104', 'no_gap', 20),
    page('/project-listing/gurgaon/spaze-itech-park', 'gap', 70, [gap('answer_block', 'pin code')]),
    page('/project-listing/gurgaon/sewa-tower', 'gap', 62, [gap('title', 'nearest metro')]),
    page('/project-listing/gurgaon/m3m-crown', 'unreachable', 48),
  ];
  it('groups a gap that repeats on one pattern and says how many of the scanned pages have it', () => {
    const t = groupTemplates(pages);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ pattern: '/project-listing/gurgaon/sectors/*', kind: 'answer_block', term: 'pin code', pagesWithGap: 2, pagesScanned: 3, impressions: 205 });
    expect(t[0]!.example).toEqual({ url: `${H}/project-listing/gurgaon/sectors/sector-21`, proposed: 'Sector 21 pin code: 122016.' });
    expect(t[0]!.rule).toContain('/project-listing/gurgaon/sectors/*');
  });
  it('does not group a single page, and ignores unreachable pages', () => {
    expect(groupTemplates(pages.slice(3))).toEqual([]);
  });
  it('can require more pages', () => {
    expect(groupTemplates(pages, 3)).toEqual([]);
  });
});
