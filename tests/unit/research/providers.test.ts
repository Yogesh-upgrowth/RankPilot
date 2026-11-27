import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../../src/config';
import { ServiceUnavailableError } from '../../../src/shared/errors';
import { DataForSeoCompetitorProvider, DataForSeoKeywordProvider, DataForSeoSerpProvider, locationName } from '../../../src/modules/seo-research/providers/dataForSeoProvider';
import { createProviders } from '../../../src/modules/seo-research/providers/factory';
import { requestJson, type FetchLike } from '../../../src/modules/seo-research/providers/http';
import { instrumentProviders, MemoryCacheStore, UsageTracker } from '../../../src/modules/seo-research/providers/instrument';
import { ProviderError, type KeywordProvider, type ResearchProviders } from '../../../src/modules/seo-research/providers/interfaces';
import { MockCompetitorProvider, MockKeywordProvider, MockSerpProvider, mockMetrics } from '../../../src/modules/seo-research/providers/mockProvider';
import { SearchConsoleProvider } from '../../../src/modules/seo-research/providers/searchConsoleProvider';
import { defaultFetchCompetitorPage } from '../../../src/modules/seo-research/services/researchRunner';
import type { KeywordMetricResult } from '../../../src/modules/seo-research/types';

const target = { country: 'US', language: 'en' };
const ctx = { targetDomain: 'mysite.com', competitors: ['rival.com'], seeds: ['running shoes'], useSearchConsole: false };
const snapshot = JSON.parse(JSON.stringify(config.research));
afterEach(() => {
  Object.assign(config.research.dataforseo, snapshot.dataforseo);
  Object.assign(config.research.google, snapshot.google);
  (config.research as any).provider = snapshot.provider;
});

describe('provider factory / selection', () => {
  it('defaults to the mock provider and labels everything as mock', async () => {
    (config.research as any).provider = 'mock';
    const p = createProviders(ctx);
    expect(p.keyword!.name).toBe('mock');
    expect(p.serp!.name).toBe('mock');
    expect(p.competitor!.name).toBe('mock');
    expect(p.ownedSite).toBeUndefined();
    const sug = await p.keyword!.getKeywordSuggestions({ seeds: ['running shoes'], target, limit: 5 });
    expect(sug.every((s) => s.source === 'mock')).toBe(true);
  });

  it('dataforseo selected without credentials fails fast with a clear error and never silently falls back to mock', () => {
    (config.research as any).provider = 'dataforseo';
    config.research.dataforseo.username = undefined;
    config.research.dataforseo.password = undefined;
    expect(() => createProviders(ctx)).toThrow(ServiceUnavailableError);
    expect(() => createProviders(ctx)).toThrow(/DATAFORSEO_USERNAME/);
  });

  it('dataforseo selected with credentials builds the real adapters', () => {
    (config.research as any).provider = 'dataforseo';
    config.research.dataforseo.username = 'u';
    config.research.dataforseo.password = 'p';
    const p = createProviders(ctx);
    expect(p.keyword!.name).toBe('dataforseo');
    expect(p.serp!.name).toBe('dataforseo');
    expect(p.competitor!.name).toBe('dataforseo');
  });

  it('Search Console is only added when configured AND requested', () => {
    (config.research as any).provider = 'mock';
    expect(createProviders({ ...ctx, useSearchConsole: true }).ownedSite).toBeUndefined(); // requested but no credentials
    config.research.google.clientId = 'id';
    config.research.google.clientSecret = 's';
    config.research.google.refreshToken = 'r';
    expect(createProviders({ ...ctx, useSearchConsole: false }).ownedSite).toBeUndefined(); // configured but not requested
    expect(createProviders({ ...ctx, useSearchConsole: true }).ownedSite?.name).toBe('google_search_console');
  });

  it('explicit overrides win (used by tests)', () => {
    const o: ResearchProviders = { keyword: new MockKeywordProvider() };
    expect(createProviders(ctx, o)).toBe(o);
  });
});

describe('mock provider', () => {
  it('is deterministic and clearly labelled; some keywords deliberately have NO metrics (null, never 0)', () => {
    expect(mockMetrics('best running shoes')).toEqual({ ...mockMetrics('best running shoes'), retrievedAt: expect.any(String) });
    const many = Array.from({ length: 60 }, (_, i) => mockMetrics(`mock keyword ${i}`));
    const empty = many.filter((m) => m.source === null);
    const full = many.filter((m) => m.source === 'mock');
    expect(empty.length).toBeGreaterThan(0);
    expect(full.length).toBeGreaterThan(0);
    for (const m of empty) expect([m.searchVolume, m.keywordDifficulty, m.cpc, m.competition, m.retrievedAt]).toEqual([null, null, null, null, null]);
    for (const m of full) {
      expect(m.searchVolume).toBeGreaterThan(0);
      expect(m.keywordDifficulty).toBeGreaterThanOrEqual(0);
      expect(m.keywordDifficulty).toBeLessThanOrEqual(100);
      expect(m.retrievedAt).not.toBeNull();
    }
  });

  it('SERP mock is deterministic, labelled, positioned 1..n and includes configured domains for overlap testing', async () => {
    const s = new MockSerpProvider({ domains: ['mysite.com', 'rival.com'] });
    const a = await s.getSearchResults({ keyword: 'best running shoes', target, depth: 10 });
    const b = await s.getSearchResults({ keyword: 'best running shoes', target, depth: 10 });
    expect(a.source).toBe('mock');
    expect(a.results.map((r) => r.url)).toEqual(b.results.map((r) => r.url));
    expect(a.results.map((r) => r.position)).toEqual(a.results.map((_, i) => i + 1));
    const seen = new Set<string>();
    for (const kw of ['a b', 'c d', 'e f', 'g h', 'i j', 'k l']) (await s.getSearchResults({ keyword: kw, target, depth: 10 })).results.forEach((r) => seen.add(r.domain));
    expect(seen.has('rival.com') || seen.has('mysite.com')).toBe(true);
    expect([...seen].some((d) => d.endsWith('.example'))).toBe(true); // synthetic domains use the reserved .example TLD
  });

  it('competitor mock is labelled mock and returns plausible shapes', async () => {
    const list = await new MockCompetitorProvider({ seeds: ['running shoes'] }).getCompetitorKeywords({ domain: 'rival.com', target, limit: 20 });
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((k) => k.source === 'mock' && k.domain === 'rival.com' && k.url!.startsWith('https://rival.com/'))).toBe(true);
  });
});

/** A counting, cacheable fake provider (stands in for a paid API). */
function fakeKeywordProvider(over: Partial<{ cost: number | null; fail: boolean }> = {}) {
  const calls = { metrics: [] as string[][], suggestions: 0 };
  const p: KeywordProvider = {
    name: 'dataforseo',
    cacheable: true,
    costPerRequestUsd: over.cost === undefined ? 0.01 : over.cost,
    async getKeywordSuggestions({ seeds }) {
      calls.suggestions += 1;
      if (over.fail) throw new Error('boom');
      return seeds.map((s) => ({ keyword: `best ${s}`, source: 'dataforseo' as const, seed: s }));
    },
    async getKeywordMetrics(keywords) {
      calls.metrics.push(keywords);
      if (over.fail) throw new Error('boom');
      return keywords.map((k): KeywordMetricResult => ({ keyword: k, searchVolume: 100, keywordDifficulty: 20, cpc: 1, competition: 0.5, trend: [], source: 'dataforseo', retrievedAt: new Date().toISOString() }));
    },
  };
  return { p, calls };
}

describe('caching, batching and cost control', () => {
  it('serves repeated keyword metrics from the cache and only requests what is missing', async () => {
    const { p, calls } = fakeKeywordProvider();
    const tracker = new UsageTracker();
    const cache = new MemoryCacheStore();
    const wrapped = instrumentProviders({ keyword: p }, { tracker, cache }).keyword!;

    await wrapped.getKeywordMetrics(['running shoes', 'trail shoes'], { target });
    expect(calls.metrics).toHaveLength(1);
    const again = await wrapped.getKeywordMetrics(['Running  Shoes', 'trail shoes', 'new keyword'], { target });
    expect(calls.metrics).toHaveLength(2);
    expect(calls.metrics[1]).toEqual(['new keyword']); // only the miss was requested
    expect(again.map((r) => r.keyword)).toEqual(['Running  Shoes', 'trail shoes', 'new keyword']);
    expect(again.every((r) => r.searchVolume === 100)).toBe(true);
    const u = tracker.summary().find((e) => e.kind === 'keyword_metrics')!;
    expect(u).toMatchObject({ requests: 2, cacheHits: 2 });
  });

  it('deduplicates keywords within a single call and batches large requests', async () => {
    const { p, calls } = fakeKeywordProvider();
    const wrapped = instrumentProviders({ keyword: p }, { tracker: new UsageTracker(), cache: new MemoryCacheStore() }).keyword!;
    const kws = Array.from({ length: 1200 }, (_, i) => `keyword number ${i % 1100}`);
    await wrapped.getKeywordMetrics(kws, { target });
    expect(calls.metrics.flat()).toHaveLength(1100); // duplicates never sent
    expect(calls.metrics.length).toBe(3); // 500 + 500 + 100
  });

  it('force bypasses the cache (refresh endpoints)', async () => {
    const { p, calls } = fakeKeywordProvider();
    const wrapped = instrumentProviders({ keyword: p }, { tracker: new UsageTracker(), cache: new MemoryCacheStore() }).keyword!;
    await wrapped.getKeywordMetrics(['a b'], { target });
    await wrapped.getKeywordMetrics(['a b'], { target, force: true });
    expect(calls.metrics).toHaveLength(2);
  });

  it('does not cache "provider returned nothing", so a later run can retry', async () => {
    const calls: string[][] = [];
    const p: KeywordProvider = { name: 'dataforseo', cacheable: true, costPerRequestUsd: null, getKeywordSuggestions: async () => [], getKeywordMetrics: async (k) => (calls.push(k), k.map((keyword) => mockEmpty(keyword))) };
    const wrapped = instrumentProviders({ keyword: p }, { tracker: new UsageTracker(), cache: new MemoryCacheStore() }).keyword!;
    await wrapped.getKeywordMetrics(['x y'], { target });
    await wrapped.getKeywordMetrics(['x y'], { target });
    expect(calls).toHaveLength(2);
  });

  it('non-cacheable (mock) results never touch the cache', async () => {
    const cache = new MemoryCacheStore();
    const wrapped = instrumentProviders({ keyword: new MockKeywordProvider() }, { tracker: new UsageTracker(), cache }).keyword!;
    await wrapped.getKeywordMetrics(['a b', 'c d'], { target });
    expect(cache.size).toBe(0);
  });

  it('enforces the SERP request budget; cache hits do not consume it', async () => {
    let calls = 0;
    const serp = { name: 'dataforseo' as const, cacheable: true, costPerRequestUsd: 0.002, getSearchResults: async (r: any) => (calls++, { ...(await new MockSerpProvider().getSearchResults(r)), source: 'dataforseo' as const }) };
    const cache = new MemoryCacheStore();
    const tracker = new UsageTracker();
    const w = instrumentProviders({ serp }, { tracker, cache, maxSerpRequests: 2 }).serp!;
    await w.getSearchResults({ keyword: 'one two', target, depth: 10 });
    await w.getSearchResults({ keyword: 'three four', target, depth: 10 });
    await w.getSearchResults({ keyword: 'one two', target, depth: 10 }); // cache hit, free
    await expect(w.getSearchResults({ keyword: 'five six', target, depth: 10 })).rejects.toThrow(/budget exhausted/);
    expect(calls).toBe(2);
    expect(tracker.summary().find((e) => e.kind === 'serp')).toMatchObject({ requests: 2, cacheHits: 1 });
  });

  it('estimates cost only from a configured price; unknown price => null total, never a guess', async () => {
    const priced = new UsageTracker();
    const unpriced = new UsageTracker();
    await instrumentProviders({ keyword: fakeKeywordProvider({ cost: 0.01 }).p }, { tracker: priced, cache: new MemoryCacheStore() }).keyword!.getKeywordMetrics(['a b'], { target });
    await instrumentProviders({ keyword: fakeKeywordProvider({ cost: null }).p }, { tracker: unpriced, cache: new MemoryCacheStore() }).keyword!.getKeywordMetrics(['a b'], { target });
    expect(priced.totalCostUsd()).toBeCloseTo(0.01);
    expect(unpriced.totalCostUsd()).toBeNull();
    expect(unpriced.summary()[0].estimatedCostUsd).toBeNull();
    expect(unpriced.totalRequests()).toBe(1);
  });

  it('counts failures and rethrows', async () => {
    const tracker = new UsageTracker();
    const w = instrumentProviders({ keyword: fakeKeywordProvider({ fail: true }).p }, { tracker, cache: new MemoryCacheStore() }).keyword!;
    await expect(w.getKeywordMetrics(['a b'], { target })).rejects.toThrow('boom');
    await expect(w.getKeywordSuggestions({ seeds: ['a'], target, limit: 3 })).rejects.toThrow('boom');
    expect(tracker.summary().reduce((s, e) => s + e.failures, 0)).toBe(2);
  });
});

const mockEmpty = (keyword: string): KeywordMetricResult => ({ keyword, searchVolume: null, keywordDifficulty: null, cpc: null, competition: null, trend: [], source: null, retrievedAt: null });

describe('HTTP helper: timeouts and bounded retries', () => {
  const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const sleeps: number[] = [];
  const sleep = async (ms: number) => void sleeps.push(ms);
  beforeEach(() => (sleeps.length = 0));

  it('retries 5xx/429 with exponential backoff, then succeeds', async () => {
    const f: FetchLike = vi.fn().mockResolvedValueOnce(res(503, '')).mockResolvedValueOnce(res(429, '')).mockResolvedValueOnce(res(200, { ok: 1 }));
    const out = await requestJson('p', 'https://x.test', { method: 'POST', body: {} }, { fetchImpl: f, sleep, retries: 2, baseDelayMs: 100 });
    expect(out).toEqual({ ok: 1 });
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([100, 200]);
  });

  it('gives up after the retry limit and reports a retryable ProviderError without leaking the response body', async () => {
    const f: FetchLike = vi.fn().mockResolvedValue(res(500, 'secret-token-in-body'));
    const err: any = await requestJson('p', 'https://x.test', {}, { fetchImpl: f, sleep, retries: 2, baseDelayMs: 1 }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(3);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).not.toMatch(/secret-token/);
    expect(err.retryable).toBe(true);
  });

  it('does not retry 4xx or invalid JSON', async () => {
    const f4: FetchLike = vi.fn().mockResolvedValue(res(401, ''));
    await expect(requestJson('p', 'https://x.test', {}, { fetchImpl: f4, sleep, retries: 3 })).rejects.toThrow(/HTTP 401/);
    expect(f4).toHaveBeenCalledTimes(1);
    const fj: FetchLike = vi.fn().mockResolvedValue(res(200, 'not json'));
    await expect(requestJson('p', 'https://x.test', {}, { fetchImpl: fj, sleep, retries: 3 })).rejects.toThrow(/invalid JSON/);
    expect(fj).toHaveBeenCalledTimes(1);
  });

  it('times out hung requests', async () => {
    const hang: FetchLike = (_u, init) => new Promise((_r, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
    const err: any = await requestJson('p', 'https://x.test', {}, { fetchImpl: hang, sleep, retries: 0, timeoutMs: 30 }).catch((e) => e);
    expect(err.message).toMatch(/timeout/);
  });
});

describe('DataForSEO adapter (mocked HTTP; response shapes are constructed from the documented format, not captured from the live API)', () => {
  beforeEach(() => {
    config.research.dataforseo.username = 'user';
    config.research.dataforseo.password = 'pass';
  });
  const ok = (result: unknown[]) => ({ ok: true, status: 200, text: async () => JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result }] }) });
  const http = (f: FetchLike) => ({ fetchImpl: f, sleep: async () => undefined, retries: 0 });

  it('sends basic auth from env credentials and parses volume + difficulty; absent fields become null, not 0', async () => {
    const seen: { url: string; auth: string; body: any }[] = [];
    const f: FetchLike = async (url, init) => {
      seen.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body!) });
      if (url.includes('search_volume')) {
        return ok([
          { keyword: 'best running shoes', search_volume: 12000, cpc: 1.25, competition: 0.72, monthly_searches: [{ search_volume: 11000 }, { search_volume: 13000 }] },
          { keyword: 'obscure term', search_volume: null, cpc: null, competition: 'LOW' },
        ]);
      }
      return ok([{ items: [{ keyword: 'best running shoes', keyword_difficulty: 45 }] }]);
    };
    const out = await new DataForSeoKeywordProvider(http(f)).getKeywordMetrics(['best running shoes', 'obscure term', 'never returned'], { target });
    expect(seen[0].auth).toBe(`Basic ${Buffer.from('user:pass').toString('base64')}`);
    expect(seen[0].body[0]).toMatchObject({ location_name: 'United States', language_code: 'en' });
    expect(out[0]).toMatchObject({ searchVolume: 12000, keywordDifficulty: 45, cpc: 1.25, competition: 0.72, trend: [11000, 13000], source: 'dataforseo' });
    expect(out[1]).toMatchObject({ searchVolume: null, keywordDifficulty: null, cpc: null, competition: null, source: 'dataforseo' }); // categorical "LOW" is not converted to a number
    expect(out[2]).toMatchObject({ searchVolume: null, keywordDifficulty: null, source: null, retrievedAt: null });
  });

  it('keeps volume data when the difficulty endpoint fails', async () => {
    const f: FetchLike = async (url) => (url.includes('search_volume') ? ok([{ keyword: 'a b', search_volume: 50, cpc: 0.2, competition: 0.1 }]) : { ok: false, status: 500, text: async () => '' });
    const [r] = await new DataForSeoKeywordProvider(http(f)).getKeywordMetrics(['a b'], { target });
    expect(r.searchVolume).toBe(50);
    expect(r.keywordDifficulty).toBeNull();
  });

  it('parses suggestions, SERP (organic, PAA, related, featured snippet) and competitor ranked keywords', async () => {
    const f: FetchLike = async (url) => {
      if (url.includes('keyword_suggestions')) return ok([{ items: [{ keyword: 'running shoes for flat feet' }, { keyword: 'trail running shoes' }, {}] }]);
      if (url.includes('serp/google')) {
        return ok([
          {
            items: [
              { type: 'organic', rank_group: 1, title: 'Best Running Shoes', url: 'https://www.a.test/x', domain: 'www.a.test', description: 'desc' },
              { type: 'organic', rank_group: 2, title: 'No Snippet', url: 'https://b.test/y' },
              { type: 'people_also_ask', items: [{ title: 'Are running shoes worth it?' }, { nope: 1 }] },
              { type: 'related_searches', items: ['running shoes sale', 42] },
              { type: 'featured_snippet', url: 'https://a.test/x', title: 'FS', description: 'text' },
              { type: 'unknown_future_type', whatever: true },
            ],
          },
        ]);
      }
      return ok([{ items: [{ keyword_data: { keyword: 'trail shoes', keyword_info: { search_volume: 900 } }, ranked_serp_element: { serp_item: { rank_group: 4, url: 'https://rival.com/trail' } } }, { keyword_data: {} }] }]);
    };
    const sug = await new DataForSeoKeywordProvider(http(f)).getKeywordSuggestions({ seeds: ['running shoes'], target, limit: 10 });
    expect(sug.map((s) => s.keyword)).toEqual(['running shoes for flat feet', 'trail running shoes']);
    expect(sug.every((s) => s.source === 'dataforseo')).toBe(true);

    const serp = await new DataForSeoSerpProvider(http(f)).getSearchResults({ keyword: 'running shoes', target, depth: 10 });
    expect(serp.results).toEqual([
      { position: 1, title: 'Best Running Shoes', url: 'https://www.a.test/x', domain: 'a.test', snippet: 'desc', type: 'organic' },
      { position: 2, title: 'No Snippet', url: 'https://b.test/y', domain: 'b.test', snippet: null, type: 'organic' },
    ]);
    expect(serp.relatedQuestions).toEqual(['Are running shoes worth it?']);
    expect(serp.relatedSearches).toEqual(['running shoes sale']);
    expect(serp.featuredSnippet?.url).toBe('https://a.test/x');
    expect(serp.source).toBe('dataforseo');

    const comp = await new DataForSeoCompetitorProvider(http(f)).getCompetitorKeywords({ domain: 'rival.com', target, limit: 10 });
    expect(comp).toEqual([expect.objectContaining({ domain: 'rival.com', keyword: 'trail shoes', position: 4, url: 'https://rival.com/trail', searchVolume: 900, source: 'dataforseo' })]);
  });

  it('rejects malformed provider responses instead of trusting them', async () => {
    const bad: FetchLike = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ unexpected: true }) });
    await expect(new DataForSeoKeywordProvider(http(bad)).getKeywordSuggestions({ seeds: ['a'], target, limit: 3 })).rejects.toThrow(/no tasks|unexpected/);
    const failedTask: FetchLike = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ tasks: [{ status_code: 40501, status_message: 'Invalid Field' }] }) });
    await expect(new DataForSeoSerpProvider(http(failedTask)).getSearchResults({ keyword: 'a b', target, depth: 10 })).rejects.toThrow(/Invalid Field/);
  });

  it('never calls the network without credentials, and needs a location for unknown countries', async () => {
    config.research.dataforseo.password = undefined;
    const f = vi.fn();
    await expect(new DataForSeoKeywordProvider(http(f as any)).getKeywordMetrics(['a b'], { target })).rejects.toThrow(/credentials/);
    expect(f).not.toHaveBeenCalled();
    expect(() => locationName({ country: 'ZZ', language: 'en' })).toThrow(/Unsupported country/);
    expect(locationName({ country: 'ZZ', language: 'en', location: 'Zedland' })).toBe('Zedland');
  });

  it('reports a configured per-request price, or null when none is set', () => {
    config.research.dataforseo.usdPerRequest = undefined;
    expect(new DataForSeoKeywordProvider().costPerRequestUsd).toBeNull();
    config.research.dataforseo.usdPerRequest = 0.0006;
    expect(new DataForSeoKeywordProvider().costPerRequestUsd).toBe(0.0006);
    config.research.dataforseo.usdPerRequest = undefined;
  });
});

describe('Google Search Console adapter (owned sites only; mocked HTTP)', () => {
  it('exchanges the refresh token, queries searchAnalytics, and never logs/echoes secrets', async () => {
    config.research.google.clientId = 'cid';
    config.research.google.clientSecret = 'csecret';
    config.research.google.refreshToken = 'rtoken';
    const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
    const f: FetchLike = async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body!) });
      if (url.includes('oauth2')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'at', expires_in: 3600 }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ rows: [{ keys: ['running shoes', 'https://mysite.com/rs'], clicks: 10, impressions: 200, ctr: 0.05, position: 7.2 }, { keys: [] }] }) };
    };
    const p = new SearchConsoleProvider({ fetchImpl: f, sleep: async () => undefined, retries: 0 });
    const rows = await p.getOwnedSiteQueries({ siteUrl: 'https://mysite.com/', target, limit: 100 });
    expect(rows).toEqual([{ query: 'running shoes', page: 'https://mysite.com/rs', clicks: 10, impressions: 200, ctr: 0.05, position: 7.2 }]);
    expect(calls[1].headers.authorization).toBe('Bearer at');
    expect(calls[1].url).toContain(encodeURIComponent('https://mysite.com/'));
    expect(calls[1].body.dimensions).toEqual(['query', 'page']);
    await p.getOwnedSiteQueries({ siteUrl: 'https://mysite.com/', target, limit: 100 });
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1); // access token reused
  });

  it('fails clearly without credentials', async () => {
    config.research.google.refreshToken = undefined;
    await expect(new SearchConsoleProvider().getOwnedSiteQueries({ siteUrl: 'https://x.test/', target, limit: 1 })).rejects.toThrow(/not configured/);
  });
});

describe('competitor page fetching is SSRF-protected', () => {
  it.each(['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/admin', 'http://10.0.0.5/', 'ftp://example.com/', 'http://[::1]/'])('blocks %s', async (url) => {
    expect(config.security.allowPrivateNetworks).toBe(false);
    const err: any = await defaultFetchCompetitorPage(url).then(() => null, (e) => e);
    expect(err, `expected ${url} to be rejected`).not.toBeNull();
    expect(err.code ?? err.name).toBe('UNSAFE_URL'); // blocked by the SSRF policy, not by an incidental network error
  });
});
