import { describe, expect, it } from 'vitest';
import { containsTerm, foldText, termsOf, tokens } from '../../../src/shared/text/terms';
import { conflicts, facetKey, parseQuery, refinementCount } from '../../../src/modules/site-model/engine/queryParser';

describe('terms', () => {
  it('folds the many spellings of one thing', () => {
    expect(foldText('3BHK Flats in Sec-65, Gurugram')).toBe('3 bhk flat in sector 65 gurgaon');
    expect(foldText('Pincode of Sector 21 GGN')).toBe('pin code of sector 21 gurgaon');
    expect(foldText('Ready-to-move apartments under 1.5 Cr')).toBe('ready to move flat under 1.5 crore');
  });
  it('keeps numbers attached to the noun they belong to', () => {
    expect(tokens('3 BHK flats in Sector 65 Gurugram')).toEqual(['3-bhk', 'flat', 'sector-65', 'gurgaon']);
    expect(tokens('DLF Phase 2 builder floors under 2 crore')).toEqual(['dlf', 'phase-2', 'builder', 'floor', 'under', '2-crore']);
    expect(termsOf('sector 21 pin code')).toEqual(expect.arrayContaining(['sector-21', 'pin', 'code', 'pin code']));
    expect(containsTerm(tokens('Sector 21 Gurgaon | Pin Code 122016'), 'pin code')).toBe(true);
    expect(containsTerm(tokens('Sector 21 Gurgaon'), 'pin code')).toBe(false);
  });
});

describe('parseQuery', () => {
  it('reads configuration, location, transaction, status and budget', () => {
    const q = parseQuery('ready to move 3 bhk flats for sale in sector 65 gurgaon under 2 crore');
    expect(q.facets).toMatchObject({ transaction: 'sale', bhk: '3', location: { kind: 'sector', slug: 'sector-65', label: 'Sector 65' }, status: 'ready-to-move', budget: { min: null, max: 2e7 }, propertyType: 'apartment' });
    expect(refinementCount(q.facets)).toBe(5);
  });
  it('never reads a sector number or a BHK count as a budget', () => {
    expect(parseQuery('sector 65 gurgaon').facets.budget).toBeUndefined();
    expect(parseQuery('2 bhk sector 50').facets.budget).toBeUndefined();
    expect(parseQuery('2 bhk flats 50 lakh gurgaon').facets.budget).toEqual({ min: null, max: 5e6, approx: true });
  });
  it('reads rents, ranges and lower bounds', () => {
    expect(parseQuery('flats for rent under 15000 in gurgaon').facets).toMatchObject({ transaction: 'rent', budget: { max: 15000 } });
    expect(parseQuery('flats between 50 lakh to 1 crore').facets.budget).toEqual({ min: 5e6, max: 1e7 });
    expect(parseQuery('luxury apartments above 5 crore').facets.budget).toEqual({ min: 5e7, max: null });
  });
  it('tells builder floors from floor plans', () => {
    expect(parseQuery('builder floor in sector 57').facets.propertyType).toBe('builder_floor');
    expect(parseQuery('m3m golf estate floor plan').facets.propertyType).toBeUndefined();
    expect(parseQuery('m3m golf estate floor plan').info).toContain('floor plan');
    expect(parseQuery('4th floor flat sector 50').facets.propertyType).toBe('apartment');
  });
  it('lists the information asked for, and furnishing', () => {
    expect(parseQuery('sector 21 gurgaon pin code').info).toEqual(['pin code']);
    expect(parseQuery('semi furnished 2bhk for rent sector 56').facets).toMatchObject({ furnishing: 'semi-furnished', bhk: '2', transaction: 'rent' });
  });
  it('keys facets stably and finds conflicts between a page and a query', () => {
    const page = parseQuery('3 bhk flats in sector 65').facets;
    expect(facetKey(page)).toBe('any|loc:sector-65|bhk:3|pt:apartment');
    expect(conflicts(page, parseQuery('3 bhk sector 66').facets)).toEqual(['location (Sector 66 vs Sector 65)']);
    expect(conflicts(page, parseQuery('flats sector 65 gurgaon').facets)).toEqual([]);
  });
});
