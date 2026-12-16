import { describe, expect, it } from 'vitest';
import { buildTrendBrief, extractTags, pageKind, pickTargets, sectorsIn, topicKind, type Signal } from '../../../src/modules/trends/engine';
import { chooseUrls, developersOf } from '../../../src/modules/trends/service';

const H = 'https://homzrealtor.com';

describe('pageKind', () => {
  it('reads the site address shapes', () => {
    expect(pageKind(`${H}/project-listing/gurgaon/sectors/sector-56`)).toBe('sector');
    expect(pageKind(`${H}/developer/signature-global`)).toBe('developer');
    expect(pageKind(`${H}/developer/signature-global/rent`)).toBe('other');
    expect(pageKind(`${H}/project-listing/gurgaon/dlf-the-camellias`)).toBe('project');
    expect(pageKind(`${H}/project-listing/gurgaon/status/ready-to-move`)).toBe('status');
    expect(pageKind(`${H}/buy-property/gurgaon/3-bhk-flat-sector-57-abc123`)).toBe('listing');
    expect(pageKind(`${H}/buy-property/page/2`)).toBe('other');
    expect(pageKind(`${H}/blog/what-is-carpet-area`)).toBe('blog');
    expect(pageKind(H)).toBe('other');
  });
});

describe('sectorsIn / topicKind', () => {
  it('finds every sector once', () => {
    expect(sectorsIn('Sector 56 vs sector-57, and SECTOR 56 again; sector 82a')).toEqual(['Sector 56', 'Sector 57', 'Sector 82A']);
  });
  it('tells what a topic is about', () => {
    expect(topicKind('Sector 56 Gurgaon')).toBe('sector');
    expect(topicKind('best builders in gurgaon')).toBe('developer');
    expect(topicKind('M3M projects')).toBe('developer');
    expect(topicKind('3 bhk flats gurgaon')).toBe('project');
  });
});

const sig = (source: Signal['source'], text: string, weight = 1): Signal => ({ source, text, weight });

describe('extractTags', () => {
  const signals: Signal[] = [
    sig('google', 'Sector 57 Gurgaon: 3 BHK flats price and possession', 3),
    sig('google', 'Is Sector 57 good for investment?', 3),
    sig('reddit', 'Thinking of buying in Sector 57, any DLF or M3M experience? Worried about possession delay', 4),
    sig('reddit', 'M3M possession delay in Sector 57?', 2),
    sig('quora', 'What is the price of a 3 BHK in Sector 57 Gurgaon?', 1.5),
    sig('quora', 'Which is the best builder for villas in Sector 56?', 1.5),
  ];
  const r = extractTags(signals, { topic: 'Sector 56 Gurgaon' });
  const by = (k: string) => [...r.tags, ...r.context].find((t) => t.key === k);

  it('counts tags and marks the searched sector as the topic itself', () => {
    expect(by('sector:sector-57')?.mentions).toEqual({ google: 2, suggest: 0, reddit: 2, quora: 1 });
    expect(by('sector:sector-57')?.sources).toBe(3);
    expect(r.context.map((t) => t.key)).toContain('sector:sector-56');
    expect(r.tags.map((t) => t.key)).not.toContain('sector:sector-56');
  });
  it('finds developers, kinds of property and worries', () => {
    expect(by('developer:m3m')?.mentions.reddit).toBe(2);
    expect(by('developer:dlf')?.sources).toBe(1);
    expect(by('property:3-bhk')?.sources).toBe(2);
    expect(by('topic:possession-and-delays')?.sources).toBe(2);
    expect(by('topic:price-and-rates')?.sources).toBe(2);
  });
  it('scores a tag higher when more sources mention it, and keeps evidence', () => {
    const s57 = by('sector:sector-57')!;
    const dlf = by('developer:dlf')!;
    expect(s57.score).toBeGreaterThan(dlf.score);
    expect(s57.examples.length).toBeGreaterThan(0);
    expect(s57.examples[0]!.text.length).toBeLessThanOrEqual(140);
    expect(r.tags[0]!.key).toBe('sector:sector-57');
  });
  it('collects the questions people ask once each', () => {
    const q = r.questions.map((x) => x.text);
    expect(q).toContain('Is Sector 57 good for investment?');
    expect(q).toContain('What is the price of a 3 BHK in Sector 57 Gurgaon?');
    expect(new Set(q).size).toBe(q.length);
  });
  it('adds developers the site already has pages for', () => {
    const t = extractTags([sig('reddit', 'Anyone bought from Zara Homes?', 2)], { extraDevelopers: ['Zara Homes'] });
    expect(t.tags.map((x) => x.label)).toContain('Zara Homes');
  });
});

describe('developersOf', () => {
  it('turns developer page addresses into names', () => {
    expect(developersOf([{ url: `${H}/developer/signature-global` }, { url: `${H}/developer/zara-homes-limited` }, { url: `${H}/sectors/x` }])).toEqual(['Signature Global', 'Zara Homes']);
  });
});

describe('pickTargets', () => {
  const pages = [
    { url: `${H}/project-listing/gurgaon/sectors/sector-56`, impressions: 500, clicks: 5 },
    { url: `${H}/project-listing/gurgaon/sectors/sector-57`, impressions: 900, clicks: 9 },
    { url: `${H}/project-listing/gurgaon/sectors/sector-90`, impressions: 50, clicks: 1 },
    { url: `${H}/developer/m3m`, impressions: 300, clicks: 3 },
    { url: `${H}/developer/dlf`, impressions: 800, clicks: 8 },
    { url: `${H}/project-listing/gurgaon/m3m-golf-estate`, impressions: 100, clicks: 1 },
    { url: `${H}/blog/what-is-carpet-area`, impressions: 10, clicks: 0 },
  ];
  const result = extractTags(
    [sig('google', 'Sector 57 Gurgaon 3 BHK', 3), sig('reddit', 'Sector 57 and M3M possession delay', 4), sig('quora', 'M3M or DLF for Sector 57?', 1.5)],
    { topic: 'Sector 56 Gurgaon' },
  );

  it('points a sector topic at the sector pages named, searched sector first', () => {
    const g = pickTargets(pages, result, 'sector');
    expect(g[0]!.kind).toBe('sector');
    expect(g[0]!.primary).toBe(true);
    expect(g[0]!.pages.map((p) => p.url)).toEqual([`${H}/project-listing/gurgaon/sectors/sector-56`, `${H}/project-listing/gurgaon/sectors/sector-57`]);
    expect(g[0]!.pages.every((p) => !p.fallback)).toBe(true);
    expect(g[0]!.pages[0]!.why[0]).toContain('the search');
  });
  it('offers developer and project pages the tags name, but only as extra groups', () => {
    const g = pickTargets(pages, result, 'sector');
    const dev = g.find((x) => x.kind === 'developer')!;
    expect(dev.primary).toBe(false);
    expect(dev.pages.map((p) => p.url).sort()).toEqual([`${H}/developer/dlf`, `${H}/developer/m3m`]);
    expect(g.find((x) => x.kind === 'project')!.pages[0]!.url).toContain('m3m-golf-estate');
  });
  it('does not touch blog or unrelated pages', () => {
    const urls = pickTargets(pages, result, 'sector').flatMap((x) => x.pages.map((p) => p.url));
    expect(urls).not.toContain(`${H}/blog/what-is-carpet-area`);
    expect(urls).not.toContain(`${H}/project-listing/gurgaon/sectors/sector-90`);
  });
  it('falls back, flagged, to the best pages of the kind when no tag names one', () => {
    const none = extractTags([sig('google', 'best flats in gurgaon', 3)], { topic: 'flats' });
    const g = pickTargets(pages, none, 'developer');
    expect(g[0]!.pages.length).toBeGreaterThan(0);
    expect(g[0]!.pages.every((p) => p.fallback)).toBe(true);
    expect(g[0]!.note).toMatch(/best developer pages/i);
    expect(g[0]!.pages[0]!.url).toBe(`${H}/developer/dlf`);
  });
  it('chooses pages by kind and leaves fallbacks out unless asked', () => {
    const g = pickTargets(pages, result, 'sector');
    expect(chooseUrls(g, {})).toHaveLength(2);
    expect(chooseUrls(g, { kinds: ['developer'] })).toHaveLength(2);
    expect(chooseUrls(g, { urls: [`${H}/developer/dlf`, 'https://other.com/x'] })).toEqual([`${H}/developer/dlf`]);
    const none = extractTags([sig('google', 'flats', 3)], { topic: 'flats' });
    const f = pickTargets(pages, none, 'developer');
    expect(chooseUrls(f, {})).toEqual([]);
    expect(chooseUrls(f, { includeFallback: true }).length).toBeGreaterThan(0);
  });
});

describe('buildTrendBrief', () => {
  it('says what is trending, never to copy, and never to touch prices or RERA', () => {
    const r = extractTags([sig('reddit', 'M3M possession delay in Sector 57?', 3), sig('google', 'Is Sector 57 good for investment?', 3)], { topic: 'Sector 56' });
    const b = buildTrendBrief({ topic: 'Sector 56 Gurgaon', kind: 'sector', tags: r.tags, questions: r.questions, titles: ['Sector 57 guide'], sourceNotes: ['quora had no data.'] });
    expect(b).toContain('Sector 56 Gurgaon');
    expect(b).toContain('sector pages');
    expect(b).toContain('Possession and delays');
    expect(b).toContain('Not available: quora had no data.');
    expect(b).toMatch(/original wording/i);
    expect(b).toMatch(/Do not change prices, RERA/);
    expect(b.length).toBeLessThanOrEqual(3800);
  });
});
