import { describe, expect, it } from 'vitest';
import { blindedTokens, overlap, shingleSet, stockPhrases, subjectOf } from '../../../src/modules/content-intel/engine/originality';
import { peerOf, scorePageQuality } from '../../../src/modules/content-intel/engine/quality';
import { qualityRecommendations } from '../../../src/modules/content-intel/engine/recommendations';
import type { PageMetrics } from '../../../src/modules/search-console/engine/opportunities';
import { queryTermReport, siteTermStats } from '../../../src/modules/seo-improvement-strategist/engine/searchAware';
import { doc, pageFor } from '../../strategist-helpers';

const H = 'https://www.homzrealtor.com/project-listing/gurgaon/sectors';
const templated = (n: number) =>
  `<p>Sector ${n} is a well planned residential sector of Gurgaon with good roads, schools, parks and markets close to every society.</p>` +
  `<p>Buyers in Sector ${n} can choose from many apartments and builder floors, and the area has seen steady demand from families and working professionals.</p>` +
  `<p>The sector is connected to the rest of the city by main roads and public transport, and offers a calm environment for living with family.</p>` +
  `<p>Many societies here have gated entries, power backup, parking for residents and visitors, and open green areas where children can play safely in the evening.</p>` +
  `<p>Shops for daily needs, clinics and coaching centres are found along the main roads, so most errands can be done without a long drive across the city.</p>` +
  `<p>People who want to live here usually visit a few societies first, compare the layouts and the condition of the buildings, and then speak to the owners or agents.</p>`;
const page = (n: number, body = templated(n), head = '') => pageFor(doc({ title: `Sector ${n} Gurgaon projects`, h1: `Sector ${n}, Gurgaon`, body, head }), `${H}/sector-${n}`);

describe('originality', () => {
  it('sees templated wording through the names and numbers that change', () => {
    const a = shingleSet(blindedTokens('Sector 21 is a well planned residential sector of Gurgaon with 12 projects and good schools nearby.', subjectOf(`${H}/sector-21`, 'Sector 21', 'Sector 21')));
    const b = shingleSet(blindedTokens('Sector 45 is a well planned residential sector of Gurgaon with 30 projects and good schools nearby.', subjectOf(`${H}/sector-45`, 'Sector 45', 'Sector 45')));
    expect(overlap(a, b)).toBe(1);
  });
  it('finds stock phrases', () => {
    expect(stockPhrases('Nestled in the heart of Gurgaon, with world-class amenities and a prime location.')).toEqual(['nestled in', 'world-class amenities', 'prime location']);
    expect(stockPhrases('Located in the heart of the city.')).toEqual(['in the heart of']);
  });
});

describe('page quality model', () => {
  it('scores a templated page with no data below one that states its own facts, and says why', () => {
    const peers = [page(21), page(45), page(56)];
    const weak = scorePageQuality({ url: peers[0]!.url, report: peers[0]!.report, peers: peers.map((p) => peerOf(p.url, p.report)) });
    expect(weak.findings.map((f) => f.id)).toEqual(expect.arrayContaining(['templated-wording', 'few-facts']));
    expect(weak.findings.find((f) => f.id === 'templated-wording')!.detail).toContain(`${H}/sector-`);
    const rich = page(65, '<p>Sector 65 lists 143 flats for sale; asking prices run from ₹1.2 crore to ₹6.5 crore, a median of ₹14,200 per sq ft across 18 projects.</p><p>M3M Golf Estate, Emaar Palm Heights and Ireo Victory Valley hold 61 of the listings. 3 BHK homes of 1,650 to 2,100 sq ft are the most listed configuration.</p><p>Golf Course Extension Road runs along its north edge; Rapid Metro Sector 55-56 is the nearest station.</p>');
    const good = scorePageQuality({ url: rich.url, report: rich.report, peers: peers.map((p) => peerOf(p.url, p.report)) });
    expect(good.score).toBeGreaterThan(weak.score);
    expect(good.dimensions.find((d) => d.id === 'specificity')!.score).toBeGreaterThan(weak.dimensions.find((d) => d.id === 'specificity')!.score);
    expect(good.findings.some((f) => f.id === 'templated-wording')).toBe(false);
  });
  it('flags a forbidden RERA status claim and unsourced figures', () => {
    const p = page(70, '<p>The project is RERA approved and priced from ₹2.1 crore for a 3 BHK apartment in this sector.</p>');
    const q = scorePageQuality({ url: p.url, report: p.report });
    expect(q.findings.find((f) => f.id === 'forbidden-claims')).toMatchObject({ severity: 'high', dimension: 'trust' });
    expect(q.findings.some((f) => f.id === 'no-sources')).toBe(true);
  });
  it('judges images on what they are, not that they exist', () => {
    const imgs = '<img src="/img/a.jpg" alt="IMG_2041.jpg"><img src="/img/b.jpg" alt=""><img src="/img/c.webp" alt="Club house and pool at a society in Sector 80" width="800" height="600">';
    const q = scorePageQuality({ url: `${H}/sector-80`, report: page(80, `${templated(80)}${imgs}`).report });
    expect(q.findings.find((f) => f.id === 'weak-alt-text')!.title).toMatch(/2 of 3 images/);
    expect(q.signals.images).toBe(3);
  });
  it('reads intent from the page\'s own queries when Search Console data is given', () => {
    const p = page(21, `${templated(21)}<p>Pin code 122016 covers the sector.</p>`);
    const m: PageMetrics = { url: p.url, clicks: 0, impressions: 300, ctr: 0, position: 6, prev: null, queries: [{ query: 'sector 21 gurgaon pin code', impressions: 150, clicks: 0, ctr: 0, position: 5 }, { query: 'sector 21 floor plan', impressions: 120, clicks: 0, ctr: 0, position: 7 }, { query: 'floor plan sector 21 gurgaon', impressions: 30, clicks: 0, ctr: 0, position: 8 }] };
    const q = scorePageQuality({ url: p.url, report: p.report, gsc: m });
    const intent = q.dimensions.find((d) => d.id === 'intent')!;
    expect(intent.assessed).toBe(true);
    expect(q.findings.find((f) => f.id === 'unanswered-queries')!.title).toMatch(/floor plan/);
  });
  it('turns content findings into plan items for a person, only figures advice for market pages', () => {
    const peers = [page(21), page(45), page(56)];
    const recs = qualityRecommendations(peers[0]!, peers);
    expect(recs.map((r) => r.category)).toEqual(expect.arrayContaining(['content_rewrite', 'content_update']));
    expect(recs.every((r) => r.guidance?.proposedValue === null)).toBe(true);
    const explainer = pageFor(doc({ title: 'What is a carpet area', h1: 'Carpet area explained', body: '<p>Carpet area is the floor area inside the walls of a home that a buyer can actually use and cover with a carpet, measured wall to wall.</p>'.repeat(3) }), 'https://www.homzrealtor.com/blog/what-is-carpet-area');
    expect(qualityRecommendations(explainer, [explainer]).some((r) => r.title.startsWith('Few concrete facts'))).toBe(false);
  });
});

describe('the general query-term check', () => {
  const p = page(21, `${templated(21)}<p>Pin code 122016 covers the sector. Kanhai village lies on its east side.</p>`);
  const metrics = (queries: [string, number][]): PageMetrics => ({ url: p.url, clicks: 0, impressions: queries.reduce((n, q) => n + q[1], 0), ctr: 0, position: 6, prev: null, queries: queries.map(([query, impressions]) => ({ query, impressions, clicks: 0, ctr: 0, position: 6 })) });

  it('finds searchers\' words missing from the title and H1 (beyond any fixed list), and ignores the page\'s own subject', () => {
    const r = queryTermReport(p, metrics([['sector 21 gurgaon pin code', 50], ['pin code of sector 21', 30], ['sector 21 kanhai', 40], ['kanhai sector 21 gurgaon', 20]]));
    const words = r.missingFromTitleAndH1.map((t) => t.term);
    expect(words).toEqual(expect.arrayContaining(['pin code', 'kanhai']));
    expect(words.some((w) => w.includes('sector') || w === 'gurgaon')).toBe(false);
    expect(r.terms.find((t) => t.term === 'kanhai')).toMatchObject({ onPage: true, info: false });
    expect(r.terms.find((t) => t.term === 'pin code')).toMatchObject({ onPage: true, info: true });
  });
  it('sends searches for another place or a narrower page elsewhere, never into this page\'s title', () => {
    const r = queryTermReport(p, metrics([['sector 22 gurgaon flats', 80], ['3 bhk flats in sector 21', 60], ['sector 21 pin code', 40]]));
    expect(r.mismatched.map((x) => x.query)).toEqual(['sector 22 gurgaon flats']);
    expect(r.narrower.map((x) => x.query)).toEqual(['3 bhk flats in sector 21']);
    expect(r.terms.some((t) => /bhk|22/.test(t.term))).toBe(false);
  });
  it('weighs words by how specific they are on this site', () => {
    const site = siteTermStats([
      { queries: [{ query: 'sector 21 metro', impressions: 1, clicks: 0, ctr: 0, position: 1 }] },
      ...Array.from({ length: 9 }, (_, i) => ({ queries: [{ query: `sector ${30 + i} metro`, impressions: 1, clicks: 0, ctr: 0, position: 1 }] })),
    ]);
    const r = queryTermReport(p, metrics([['sector 21 metro', 60], ['metro near sector 21', 40], ['sector 21 pin code', 50], ['pin code sector 21 gurgaon', 30]]), site);
    const metro = r.terms.find((t) => t.term === 'metro');
    const pin = r.terms.find((t) => t.term === 'pin code')!;
    expect(metro === undefined || metro.specificity < pin.specificity).toBe(true);
  });
});
