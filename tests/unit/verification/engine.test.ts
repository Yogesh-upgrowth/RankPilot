import { describe, expect, it } from 'vitest';
import { detectBlock } from '../../../src/modules/seo-auditor/scanner/pageScanner';
import { checkChange, checkPageRead, checkSerp, checkVolume, compareSerps, type ChangeFacts } from '../../../src/modules/verification/engine';

const byId = (rs: { checkId: string; status: string }[]) => Object.fromEntries(rs.map((x) => [x.checkId, x.status]));
const page = 'Wakad 2 BHK flats for sale. Prices from ₹78 lakh at Kalpataru Exquisite, Wakad, Pune. MahaRERA P52100012345. 1.5 km from Hinjewadi Phase 1. Possession December 2027. Gated society with clubhouse and pool.';
const base: ChangeFacts = {
  type: 'replace_title',
  before: 'Home | Homz Realtor',
  after: '2 BHK Flats for Sale in Wakad, Pune | Homz Realtor',
  origin: 'deterministic',
  basis: null,
  verdict: { status: 'verified', explanation: 'The title rules improved.' },
  sources: [{ name: 'page text', text: page }, { name: "page's current title and description", text: 'Home | Homz Realtor' }],
};

describe('proposed changes', () => {
  it('a good title passes every check', () => {
    const rs = checkChange(base);
    expect(byId(rs)).toEqual({ 'change.reaudit': 'pass', 'change.changed': 'pass', 'change.grounded': 'pass', 'change.on_topic': 'pass', 'change.spam': 'pass', 'change.length': 'pass', 'change.unique': 'pass' });
  });

  it('a figure the page does not state fails; one it does passes', () => {
    expect(byId(checkChange({ ...base, after: '2 BHK Flats in Wakad from ₹78 Lakh | Homz Realtor' }))['change.grounded']).toBe('pass');
    const bad = checkChange({ ...base, after: '2 BHK Flats in Wakad from ₹55 Lakh | Homz Realtor' });
    expect(byId(bad)['change.grounded']).toBe('fail');
    expect(bad.find((x) => x.checkId === 'change.grounded')!.detail).toContain('55');
  });

  it('text about something the page does not cover fails', () => {
    const r = checkChange({ ...base, after: 'Luxury Villas in Goa Beachfront Bungalows Resort' });
    expect(byId(r)['change.on_topic']).toBe('fail');
  });

  it('keyword stuffing fails; hype words and capitals warn', () => {
    expect(byId(checkChange({ ...base, after: 'Flats Wakad, Flats in Wakad, Wakad Flats, Cheap Flats Wakad' }))['change.spam']).toBe('fail');
    expect(byId(checkChange({ ...base, after: '2 BHK Flats in Wakad, Pune: Best Price Guaranteed' }))['change.spam']).toBe('warn');
    expect(byId(checkChange({ ...base, after: 'AMAZING 2 BHK FLATS in Wakad Pune' }))['change.spam']).toBe('warn');
    // RERA, BHK and similar are words in capitals by nature
    expect(byId(checkChange({ ...base, after: '2 BHK Flats in Wakad with RERA approval | Homz Realtor' }))['change.spam']).toBe('pass');
  });

  it('no actual change, the re-audit finding it worse, or the same title for two pages fail', () => {
    expect(byId(checkChange({ ...base, after: 'home |  homz realtor' }))['change.changed']).toBe('fail');
    expect(byId(checkChange({ ...base, verdict: { status: 'worse', explanation: 'x' } }))['change.reaudit']).toBe('fail');
    expect(byId(checkChange({ ...base, verdict: { status: 'unverified', explanation: 'x' } }))['change.reaudit']).toBe('warn');
    expect(byId(checkChange({ ...base, duplicateOf: 'https://homzrealtor.com/other' }))['change.unique']).toBe('fail');
  });

  it("lengths follow what Google shows; AI text must say what it rests on; no page text means it can't be checked", () => {
    expect(byId(checkChange({ ...base, after: '2 BHK Flats for Sale in Wakad, Pune, Near Hinjewadi Phase 1, Gated Society with Pool | Homz Realtor' }))['change.length']).toBe('warn');
    expect(byId(checkChange({ ...base, type: 'replace_meta_description', after: 'Flats in Wakad.' }))['change.length']).toBe('warn');
    expect(byId(checkChange({ ...base, origin: 'ai', basis: null }))['change.basis']).toBe('warn');
    expect(byId(checkChange({ ...base, origin: 'ai', basis: 'Page: "Wakad 2 BHK flats for sale"' }))['change.basis']).toBe('pass');
    expect(byId(checkChange({ ...base, before: null, sources: [] }))['change.on_topic']).toBe('unverified');
  });
});

describe('pages as read', () => {
  const ok = { submittedUrl: 'https://homzrealtor.com/wakad', finalUrl: 'https://www.homzrealtor.com/wakad', httpStatus: 200, pageTitle: 'Flats in Wakad', wordCount: 900 };
  it('the real page passes', () => {
    expect(Object.values(byId(checkPageRead(ok)))).toEqual(['pass', 'pass', 'pass', 'pass']);
  });
  it("a bot wall (Vercel's included), another site, an error or an empty shell fail", () => {
    expect(byId(checkPageRead({ ...ok, pageTitle: 'Vercel Security Checkpoint', wordCount: 20 }))['page.real_content']).toBe('fail');
    expect(detectBlock(200, 'Vercel Security Checkpoint', 'https://homzrealtor.com/', 12)).toMatch(/bot-protection/);
    expect(byId(checkPageRead({ ...ok, finalUrl: 'https://parked-domains.example/' }))['page.same_site']).toBe('fail');
    expect(byId(checkPageRead({ ...ok, httpStatus: 503 }))['page.status']).toBe('fail');
    expect(byId(checkPageRead({ ...ok, wordCount: 12 }))['page.enough_text']).toBe('fail');
  });
});

describe('keyword volumes', () => {
  const obs = (source: string, value: number, measuredAt = new Date().toISOString()) => ({ source, value, low: null, high: null, measuredAt });
  it('agreement, freshness and Search Console', () => {
    const v = { kind: 'measured' as const, low: 1000, high: 1000, agreement: 'agree' as const, detail: 'd', observations: [obs('googleads', 1000), obs('dataforseo', 1100)] };
    expect(byId(checkVolume(v, { ttlDays: 60 }))).toEqual({ 'volume.cross_check': 'pass', 'volume.fresh': 'pass' });
    // we were shown 9,000 times in 90 days at position 3 (3,000 a month): a volume of 1,000 is too low
    expect(byId(checkVolume(v, { ttlDays: 60, owned: { impressions: 9000, position: 3, days: 90 } }))['volume.search_console']).toBe('fail');
    expect(byId(checkVolume(v, { ttlDays: 60, owned: { impressions: 1500, position: 3, days: 90 } }))['volume.search_console']).toBe('pass');
    // on page 3 our impressions say nothing about the volume
    expect(byId(checkVolume(v, { ttlDays: 60, owned: { impressions: 90000, position: 25, days: 90 } }))['volume.search_console']).toBeUndefined();
    const old = { ...v, agreement: 'single' as const, observations: [obs('googleads', 1000, '2026-01-01T00:00:00Z')] };
    expect(byId(checkVolume(old, { ttlDays: 60, now: Date.parse('2026-12-01') }))).toEqual({ 'volume.cross_check': 'unverified', 'volume.fresh': 'warn' });
    expect(byId(checkVolume({ ...v, agreement: 'disagree' }, { ttlDays: 60 }))['volume.cross_check']).toBe('fail');
  });
});

describe('search results', () => {
  const res = (source: string, domains: string[]) => ({ source, searchEngine: 'google', retrievedAt: '', results: domains.map((d, i) => ({ url: `https://${d}/x`, position: i + 1 })) });
  it('structure and engine', () => {
    expect(byId(checkSerp(res('serper', ['a.in', 'b.in', 'c.in', 'd.in', 'e.in', 'f.in'])))).toEqual({ 'serp.engine': 'pass', 'serp.results': 'pass' });
    expect(byId(checkSerp(res('searxng', [])))['serp.results']).toBe('fail');
    expect(byId(checkSerp({ ...res('brave', ['a.in']), searchEngine: 'brave' }))['serp.engine']).toBe('warn');
  });
  it('two services agree when they share most top-10 sites', () => {
    expect(compareSerps(res('serper', ['a.in', 'b.in', 'c.in', 'd.in']), res('serpapi', ['b.in', 'a.in', 'c.in', 'x.in'])).status).toBe('pass');
    expect(compareSerps(res('serper', ['a.in', 'b.in', 'c.in', 'd.in']), res('searxng', ['w.in', 'x.in', 'y.in', 'z.in'])).status).toBe('fail');
  });
});
