import { describe, expect, it } from 'vitest';
import { baseLexicon, budgetBand, corridorOf, hubSpec, localityOf, normalizeFacets, parentOf, pathFor, rowMatches, sectorTokenOf } from '../../../src/modules/site-model/adapters/homzrealtor/grammar';
import { adapterFor } from '../../../src/modules/site-model/adapters';
import { parseQuery } from '../../../src/modules/site-model/engine/queryParser';
import type { SupplyRow } from '../../../src/modules/site-model/adapters/types';

const lex = baseLexicon();
const f = (q: string) => normalizeFacets(parseQuery(q, lex).facets, 'sale');

describe('HomzRealtor page shapes (mirrors lib/listings/facets.ts)', () => {
  it('knows the pages the site already has', () => {
    expect(pathFor(f('3 bhk flats in sector 65 gurgaon'))).toBe('/buy-property/gurgaon/3-bhk-in-sector-65');
    expect(pathFor(f('flats in sector 65'))).toBe('/buy-property/gurgaon/sector-65');
    expect(pathFor(f('2 bhk flats in gurgaon'))).toBe('/buy-property/gurgaon/2-bhk');
    expect(pathFor(f('flats under 1 crore in gurgaon'))).toBe('/buy-property/gurgaon/under-1-crore');
    expect(pathFor(f('ready to move flats gurgaon'))).toBe('/buy-property/gurgaon/ready-to-move');
    expect(pathFor(f('plots in gurgaon'))).toBe('/buy-property/gurgaon/plots');
    expect(pathFor(normalizeFacets(parseQuery('furnished flats for rent gurgaon').facets, 'sale'))).toBe('/rent-property/gurgaon/furnished-flats');
    expect(pathFor(normalizeFacets(parseQuery('flats for rent under 25000 gurgaon').facets, 'sale'))).toBe('/rent-property/gurgaon/under-25000');
  });
  it('has no page for the combinations it may still need', () => {
    expect(pathFor(f('ready to move flats in sector 65'))).toBeNull();
    expect(pathFor(f('2 bhk flats under 50 lakh gurgaon'))).toBeNull();
    expect(pathFor(f('builder floor in sector 57'))).toBeNull();
  });
  it('maps budgets to the site\'s own bands, and refuses one it cannot express', () => {
    expect(budgetBand({ min: null, max: 1e7 }, false)).toBe('under-1cr');
    expect(budgetBand({ min: null, max: 9e6 }, false)).toBe('under-1cr');
    expect(budgetBand({ min: null, max: 5e6, approx: true }, false)).toBe('under-50l');
    expect(budgetBand({ min: 5e6, max: 1e7 }, false)).toBe('50l-1cr');
    expect(budgetBand({ min: null, max: 3e6 }, false)).toBeNull(); // no "under 30 lakh" band on the site
    expect(budgetBand({ min: null, max: 15000 }, true)).toBe('under-15k');
  });
  it('writes a new hub in the site\'s conventions, narrowing exactly one parent', () => {
    const rtm = hubSpec(f('ready to move flats in sector 65'))!;
    expect(rtm).toMatchObject({ category: 'Sale', slug: 'ready-to-move-flats-in-sector-65', path: '/buy-property/gurgaon/ready-to-move-flats-in-sector-65', label: 'Ready to Move Flats for Sale in Sector 65, Gurgaon', filters: { sector: '65', possession: 'ready-to-move' }, parent: 'sector-65' });
    const floors = hubSpec(f('builder floors in sector 57'))!;
    expect(floors).toMatchObject({ slug: 'builder-floors-in-sector-57', label: 'Builder Floors for Sale in Sector 57, Gurgaon', filters: { sector: '57', propertyType: 'builder_floor' } });
    const bud = hubSpec(f('2 bhk flats under 50 lakh gurgaon'))!;
    expect(bud).toMatchObject({ slug: '2-bhk-flats-under-50-lakh', filters: { bedrooms: '2', budget: 'under-50l' }, parent: '2-bhk', label: '2 BHK Flats Under ₹50 Lakh for Sale in Gurgaon' });
    expect(bud.description).toBe("2 BHK Flats Under ₹50 Lakh for sale in Gurgaon: current asking prices, the range and the live listings from HomzRealtor's catalogue.");
    const road = hubSpec(f('ready to move flats on dwarka expressway'))!;
    expect(road).toMatchObject({ slug: 'ready-to-move-flats-on-dwarka-expressway', label: 'Ready to Move Flats for Sale on Dwarka Expressway', filters: { corridor: 'dwarka-expressway', possession: 'ready-to-move' }, parent: 'dwarka-expressway' });
    const rent = hubSpec(normalizeFacets(parseQuery('semi furnished flats for rent in sector 56').facets, 'sale'))!;
    expect(rent).toMatchObject({ category: 'Rent', slug: 'semi-furnished-flats-in-sector-56', filters: { sector: '56', furnishing: 'Semi-furnished' } });
  });
  it('never proposes what the site has, three refinements, commercial or a budget it cannot express', () => {
    expect(hubSpec(f('3 bhk flats in sector 65'))).toBeNull();
    expect(hubSpec(f('ready to move 3 bhk flats in sector 65'))).toBeNull();
    expect(hubSpec(f('office space in sector 44'))).toBeNull();
    expect(hubSpec(f('flats under 30 lakh in sector 65'))).toBeNull();
  });
  it('links one refinement up', () => {
    expect(parentOf(f('ready to move flats in sector 65'))).toMatchObject({ location: { slug: 'sector-65' } });
    expect(parentOf(f('flats in sector 65'))).toEqual({ transaction: 'sale' });
  });
});

describe('HomzRealtor supply (mirrors lib/listings/listingLocation.ts and filters.ts)', () => {
  it('reads sector, corridor and locality from a listing\'s own text', () => {
    expect(sectorTokenOf('Sector-65, Golf Course Ext Road, Gurgaon', '')).toBe('65');
    expect(sectorTokenOf('Sec 82A Gurgaon', '')).toBe('82a');
    expect(sectorTokenOf('Sector 62, Noida', '')).toBeNull();
    expect(corridorOf('Sector 65, Golf Course Ext. Road', '')).toBe('golf-course-extension-road');
    expect(corridorOf('M.G. Road, Gurgaon', '')).toBe('mg-road');
    expect(localityOf('DLF City Phase-II, Gurgaon', '')).toBe('dlf-phase-2');
  });
  it('counts a listing the way the site filters it', () => {
    const r: SupplyRow = { s: '65', c: null, l: null, b: 3, p: 1.5e7, st: 'Ready to Move', t: 'apartment', f: null };
    const rtm = f('ready to move flats in sector 65');
    expect(rowMatches(r, rtm, null)).toBe(true);
    expect(rowMatches({ ...r, st: 'Under Construction' }, rtm, null)).toBe(false);
    expect(rowMatches(r, f('flats under 1 crore in sector 65'), 'under-1cr')).toBe(false);
    expect(rowMatches({ ...r, p: 9e6 }, f('flats under 1 crore in sector 65'), 'under-1cr')).toBe(true);
  });
  it('is chosen for the HomzRealtor property only', () => {
    expect(adapterFor('sc-domain:homzrealtor.com').id).toBe('homzrealtor');
    expect(adapterFor('https://www.homzrealtor.com/').id).toBe('homzrealtor');
    expect(adapterFor('sc-domain:example.com').id).toBe('generic');
  });
});
