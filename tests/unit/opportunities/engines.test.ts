import { describe, expect, it } from 'vitest';
import { inventoryWorkItems } from '../../../src/modules/opportunities/engine/inventoryItems';
import { findNewPages, pairsOf, type DemandRow } from '../../../src/modules/opportunities/engine/newPages';
import { homzrealtorAdapter } from '../../../src/modules/site-model/adapters/homzrealtor';
import { baseLexicon } from '../../../src/modules/site-model/adapters/homzrealtor/grammar';
import type { Facets } from '../../../src/modules/site-model/types';

const H = 'https://www.homzrealtor.com';
const row = (query: string, impressions: number, page = `${H}/buy-property/gurgaon/sector-65`, position = 14, clicks = 0): DemandRow => ({ query, page, impressions, clicks, position });
const live = new Set(['/buy-property/gurgaon/sector-65', '/buy-property/gurgaon/3-bhk-in-sector-65', '/buy-property/gurgaon/2-bhk', '/buy-property/gurgaon/sector-57']);

/** Supply by key: what the fake feed has for each facet set. */
function supplyOf(table: Record<string, number>) {
  return async (sets: Facets[]) => new Map(sets.map((f) => [homzrealtorAdapter.keyOf(f), table[homzrealtorAdapter.keyOf(f)] ?? 0]));
}

const run = (rows: DemandRow[], table: Record<string, number>, extra: Partial<Parameters<typeof findNewPages>[0]> = {}) =>
  findNewPages({ rows, adapter: homzrealtorAdapter, lexicon: baseLexicon(), livePaths: live, known: new Set(), maxNew: 5, minImpressions: 30, supply: supplyOf(table), ...extra });

describe('new pages from demand, supply and coverage', () => {
  it('proposes a combination people search for, with inventory, that no page serves', async () => {
    const r = await run([row('ready to move flats in sector 65 gurgaon', 120), row('sector 65 ready to move flats', 40), row('ready to move 3 bhk flats sector 65', 30)], { 'sale|loc:sector-65|st:ready-to-move': 40, 'sale|loc:sector-65': 150 });
    expect(r.proposals).toHaveLength(1);
    const p = r.proposals[0]!;
    expect(p.spec).toMatchObject({ slug: 'ready-to-move-flats-in-sector-65', parent: 'sector-65' });
    expect(p.demand.exact).toBe(160);
    expect(p.demand.related).toBe(30); // the 3-refinement search supports it at half weight
    expect(p.supply).toBe(40);
    expect(p.parentShare).toBeCloseTo(40 / 150);
    expect(p.demand.servedBy[0]!.path).toBe('/buy-property/gurgaon/sector-65');
    expect(p.estimatedClicks).toBeGreaterThan(0);
  });
  it('never proposes a page the site already has, nor one without enough listings', async () => {
    const r = await run([row('3 bhk flats in sector 65', 300), row('builder floor in sector 57', 90, `${H}/buy-property/gurgaon/sector-57`)], { 'sale|loc:sector-57|pt:builder_floor': 5, 'sale|loc:sector-57': 60 });
    expect(r.proposals).toEqual([]);
    expect(r.rejected.find((x) => x.label.startsWith('Builder Floors'))!.reason).toMatch(/Only 5 listings/);
  });
  it('turns down a near-copy of its parent page', async () => {
    const r = await run([row('ready to move flats in sector 65', 200)], { 'sale|loc:sector-65|st:ready-to-move': 95, 'sale|loc:sector-65': 100 });
    expect(r.proposals).toEqual([]);
    expect(r.rejected[0]!.reason).toMatch(/95% of its parent/);
  });
  it('ignores the brand, projects, other cities and too little demand, and keeps known keys out', async () => {
    const r = await run([row('homzrealtor sector 65 ready to move', 500), row('ready to move flats in sector 65 noida', 500), row('ready to move flats in sector 70', 10)], { 'sale|loc:sector-65|st:ready-to-move': 40, 'sale|loc:sector-65': 150, 'sale|loc:sector-70|st:ready-to-move': 40 });
    expect(r.proposals).toEqual([]);
    const known = await run([row('ready to move flats in sector 65', 200)], { 'sale|loc:sector-65|st:ready-to-move': 40, 'sale|loc:sector-65': 150 }, { known: new Set(['sale|loc:sector-65|st:ready-to-move']) });
    expect(known.proposals).toEqual([]);
  });
  it('caps proposals per refresh, strongest first, and says why the rest wait', async () => {
    const rows = [65, 66, 67, 68].map((n) => row(`ready to move flats in sector ${n}`, 100 + n));
    const table = Object.fromEntries([65, 66, 67, 68].flatMap((n) => [[`sale|loc:sector-${n}|st:ready-to-move`, 30], [`sale|loc:sector-${n}`, 120]]));
    const r = await run(rows, table, { maxNew: 2 });
    expect(r.proposals.map((p) => p.spec.slug)).toEqual(['ready-to-move-flats-in-sector-68', 'ready-to-move-flats-in-sector-67']);
    expect(r.rejected.filter((x) => /strongest proposals/.test(x.reason))).toHaveLength(2);
  });
  it('splits a narrower search into the pairs it contains', () => {
    expect(pairsOf({ transaction: 'sale', bhk: '3', status: 'ready-to-move', location: { kind: 'sector', slug: 'sector-65', label: 'Sector 65' } })).toHaveLength(3);
  });
});

describe('inventory work items', () => {
  const templates = [
    { template: '/buy-property/gurgaon/*', total: 1000, impressions: 50, A: 20, B: 30, C: 10, D: 900, unknown: 40 },
    { template: '/blog/*', total: 40, impressions: 900, A: 38, B: 1, C: 0, D: 1, unknown: 0 },
  ];
  it('groups by template: one item per technical cause, per not-indexed and per unseen template', () => {
    const items = inventoryWorkItems(templates, [{ template: '/buy-property/gurgaon/*', reason: 'The page tells Google not to index it (noindex).', n: 10 }], () => [{ url: `${H}/buy-property/gurgaon/x`, reason: 'r', impressions: 0 }]);
    expect(items.map((i) => i.kind).sort()).toEqual(['indexing', 'no_impressions', 'technical']);
    const tech = items.find((i) => i.kind === 'technical')!;
    expect(tech.developerTask).toBe(true);
    expect(tech.summary).toMatch(/sitemap/);
    expect(items.find((i) => i.kind === 'indexing')!.title).toMatch(/900 URLs/);
    expect(items.every((i) => i.template !== '/blog/*')).toBe(true);
  });
});
