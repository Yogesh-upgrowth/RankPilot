import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverDeps } from '../../../src/modules/trends/discover';
import { gather, redditWeight, trendDeps } from '../../../src/modules/trends/sources';

const orig = { ...trendDeps };
const origDiscover = { ...discoverDeps };
afterEach(() => {
  Object.assign(trendDeps, orig);
  Object.assign(discoverDeps, origDiscover);
});

const serpOf = (byQuery: Record<string, { title: string; url: string; domain: string; snippet?: string }[]>) =>
  ({
    getSearchResults: async (r: { keyword: string }) => {
      const key = Object.keys(byQuery).find((k) => r.keyword.startsWith(k));
      return { results: (byQuery[key ?? ''] ?? []).map((x, i) => ({ position: i + 1, snippet: null, type: 'organic', ...x })) };
    },
  }) as never;

const snap = { id: 'snap1', source: 'serper', results: [{ position: 1, title: 'Sector 56 Gurgaon guide', url: 'https://a.com/x', domain: 'a.com', snippet: 'price and possession' }], featuredSnippet: null, relatedQuestions: ['Is Sector 56 good?'], relatedSearches: ['sector 56 gurgaon flats'], ownRank: { domain: 'homzrealtor.com', position: null, url: null } };

describe('redditWeight', () => {
  it('counts votes, comments and freshness', () => {
    expect(redditWeight(0, 0, 400)).toBe(1);
    expect(redditWeight(100, 50, 30)).toBeGreaterThan(redditWeight(100, 50, 400));
    expect(redditWeight(1000, 200, 10)).toBeGreaterThan(redditWeight(10, 2, 10));
  });
});

describe('gather', () => {
  beforeEach(() => {
    discoverDeps.suggest = async () => [];
    discoverDeps.sleep = async () => undefined;
    discoverDeps.volumes = async () => ({ rows: new Map(), notes: [] });
    trendDeps.googleTop = (async () => snap) as never;
    trendDeps.now = () => Date.UTC(2026, 11, 14);
  });

  it('reads Google, Reddit directly, and Quora through Google', async () => {
    trendDeps.fetchJson = async () => ({ data: { children: [{ data: { title: 'M3M possession in Sector 56', selftext: 'long wait', score: 120, num_comments: 40, created_utc: Date.UTC(2026, 10, 1) / 1000, permalink: '/r/gurgaon/comments/1' } }, { data: { title: 'nsfw', over_18: true } }] } });
    trendDeps.serp = () => serpOf({ 'site:quora.com': [{ title: 'Is Sector 56 good to buy? - Quora', url: 'https://www.quora.com/q1', domain: 'www.quora.com', snippet: 'Yes because' }, { title: 'unrelated', url: 'https://x.com', domain: 'x.com' }] });
    const g = await gather('Sector 56 Gurgaon', 'homzrealtor.com');
    expect(g.report.google).toMatchObject({ ok: true, snapshotId: 'snap1' });
    expect(g.report.reddit).toMatchObject({ ok: true, via: "Reddit's own search" });
    expect(g.report.reddit.count).toBe(1);
    expect(g.report.quora.ok).toBe(true);
    expect(g.report.quora.count).toBe(1);
    const q = g.signals.find((s) => s.source === 'quora')!;
    expect(q.label).toBe('Is Sector 56 good to buy?');
    expect(g.signals.filter((s) => s.source === 'google').length).toBe(3);
    expect(g.titles).toEqual(['Sector 56 Gurgaon guide']);
  });

  it('reads Reddit through Google when Reddit refuses, and says so', async () => {
    trendDeps.fetchJson = async () => {
      throw new Error('HTTP 403');
    };
    trendDeps.serp = () => serpOf({ 'site:reddit.com': [{ title: 'r/gurgaon - Sector 56 water problem', url: 'https://www.reddit.com/r/gurgaon/c/1', domain: 'www.reddit.com' }], 'site:quora.com': [] });
    const g = await gather('Sector 56 Gurgaon');
    expect(g.report.reddit.ok).toBe(true);
    expect(g.report.reddit.via).toContain('site:reddit.com');
    expect(g.report.reddit.note).toMatch(/403/);
    expect(g.report.quora.ok).toBe(false);
    expect(g.report.quora.note).toMatch(/No Quora questions/);
  });

  it('keeps going when a source fails, with the reason', async () => {
    trendDeps.googleTop = (async () => {
      throw new Error('Google results need a search service');
    }) as never;
    trendDeps.fetchJson = async () => {
      throw new Error('HTTP 429');
    };
    trendDeps.serp = () => null;
    const g = await gather('Sector 56 Gurgaon');
    expect(g.report.google).toMatchObject({ ok: false });
    expect(g.report.google.note).toMatch(/search service/);
    expect(g.report.reddit.ok).toBe(false);
    expect(g.report.quora.note).toMatch(/no Google results service/);
    expect(g.signals).toEqual([]);
  });
});
