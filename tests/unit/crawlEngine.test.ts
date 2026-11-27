import { describe, expect, it } from 'vitest';
import { CrawlEngine, type CrawlDeps } from '../../src/modules/scraper/services/crawlEngine';
import { FetchError } from '../../src/shared/errors';
import type { CrawlConfig, ScrapeResult } from '../../src/modules/scraper/types';
import { extractPage } from '../../src/modules/scraper/extractors';

const cfg = (o: Partial<CrawlConfig> = {}): CrawlConfig => ({
  maxPages: 100, maxDepth: 5, concurrency: 3, requestTimeoutMs: 1000, retryAttempts: 2, retryBaseDelayMs: 100, minDelayMs: 0,
  respectRobots: true, includeSubdomains: false, excludePatterns: [], ...o,
});

/** Site graph: url -> hrefs. Builds real ExtractedPage objects through the real extractor. */
function fakeScrape(graph: Record<string, string[]>, opts: { status?: Record<string, number>; provider?: 'fetch' | 'playwright' | 'firecrawl'; redirects?: Record<string, string> } = {}) {
  const calls: string[] = [];
  const scrape: CrawlDeps['scrape'] = async (url) => {
    calls.push(url);
    const path = new URL(url).pathname.replace(/\/$/, '') || '/';
    const finalUrl = opts.redirects?.[url] ?? url;
    const links = (graph[path] ?? []).map((h) => `<a href="${h}">link ${h}</a>`).join('');
    const html = `<html lang="en"><head><title>T ${path}</title></head><body><main><h1>${path}</h1><p>${'word '.repeat(80)}</p>${links}</main></body></html>`;
    const page = extractPage({ html, requestedUrl: url, finalUrl, statusCode: opts.status?.[path] ?? 200, contentType: 'text/html', xRobotsTag: null, redirectChain: [] });
    const r: ScrapeResult = { page, provider: opts.provider ?? 'fetch', status: 'good', qualityReasons: [], providerTrail: [], estimatedCredits: opts.provider === 'firecrawl' ? 1 : 0, estimatedCostUsd: opts.provider === 'firecrawl' ? 0.001 : 0 };
    return r;
  };
  return { scrape, calls };
}

const robotsAllow = { get: async () => ({ isAllowed: () => true, crawlDelayMs: null, sitemaps: [] }) };

function engine(scrape: CrawlDeps['scrape'], extra: Partial<CrawlDeps> = {}) {
  const saved: string[] = [];
  const sleeps: number[] = [];
  const e = new CrawlEngine({
    scrape,
    robots: robotsAllow,
    onPage: async ({ url }) => { saved.push(url); },
    sleep: async (ms) => { sleeps.push(ms); },
    ...extra,
  });
  return { e, saved, sleeps };
}

describe('CrawlEngine', () => {
  const graph = {
    '/': ['/a', '/b', '/a?utm_source=x', '/a#frag', 'https://other.com/x', '/file.pdf'],
    '/a': ['/a/deep', '/'],
    '/b': ['/a', '/b/'],
    '/a/deep': ['/a/deep/deeper'],
    '/a/deep/deeper': ['/a/deep/deeper/deepest'],
  };

  it('discovers internal links, dedupes, ignores external/non-HTML/fragments/tracking params', async () => {
    const f = fakeScrape(graph);
    const { e, saved } = engine(f.scrape);
    const stats = await e.run(['https://example.com/'], cfg(), 'example.com');
    expect(new Set(saved)).toEqual(new Set(['https://example.com/', 'https://example.com/a', 'https://example.com/b', 'https://example.com/a/deep', 'https://example.com/a/deep/deeper', 'https://example.com/a/deep/deeper/deepest']));
    expect(f.calls.length).toBe(saved.length); // every URL fetched exactly once
    expect(stats.successful).toBe(6);
    expect(stats.discovered).toBe(6);
  });

  it('respects maxDepth', async () => {
    const { e, saved } = engine(fakeScrape(graph).scrape);
    await e.run(['https://example.com/'], cfg({ maxDepth: 2 }), 'example.com');
    expect(saved).toContain('https://example.com/a/deep');
    expect(saved).not.toContain('https://example.com/a/deep/deeper');
  });

  it('respects maxPages', async () => {
    const { e, saved } = engine(fakeScrape(graph).scrape);
    const stats = await e.run(['https://example.com/'], cfg({ maxPages: 3 }), 'example.com');
    expect(saved).toHaveLength(3);
    expect(stats.discovered).toBe(3);
  });

  it('does not follow links when followLinks=false (sitemap / list mode)', async () => {
    const { e, saved } = engine(fakeScrape(graph).scrape);
    await e.run(['https://example.com/', 'https://example.com/b'], cfg(), 'example.com', { followLinks: false });
    expect(saved.sort()).toEqual(['https://example.com/', 'https://example.com/b']);
  });

  it('restricts to the configured domain (www ignored; subdomains opt-in)', async () => {
    const g = { '/': ['https://www.example.com/w', 'https://blog.example.com/s', 'https://evil.com/x'] };
    const a = engine(fakeScrape(g).scrape);
    await a.e.run(['https://example.com/'], cfg(), 'example.com');
    expect(a.saved).toContain('https://www.example.com/w');
    expect(a.saved).not.toContain('https://blog.example.com/s');
    const b = engine(fakeScrape(g).scrape);
    await b.e.run(['https://example.com/'], cfg({ includeSubdomains: true }), 'example.com');
    expect(b.saved).toContain('https://blog.example.com/s');
    expect(b.saved.some((u) => u.includes('evil.com'))).toBe(false);
  });

  it('honours excludePatterns', async () => {
    const { e, saved } = engine(fakeScrape(graph).scrape);
    await e.run(['https://example.com/'], cfg({ excludePatterns: ['/b$'] }), 'example.com');
    expect(saved).not.toContain('https://example.com/b');
  });

  it('honours robots.txt disallow rules and counts them as skipped, not failed', async () => {
    const f = fakeScrape(graph);
    const { e, saved } = engine(f.scrape, { robots: { get: async () => ({ isAllowed: (u: string) => !u.endsWith('/a'), crawlDelayMs: null, sitemaps: [] }) } });
    const stats = await e.run(['https://example.com/'], cfg(), 'example.com');
    expect(saved).not.toContain('https://example.com/a');
    expect(f.calls).not.toContain('https://example.com/a');
    expect(stats.skipped).toBe(1);
    expect(stats.failed).toBe(0);
  });

  it('can ignore robots when configured', async () => {
    const f = fakeScrape(graph);
    const { e, saved } = engine(f.scrape, { robots: { get: async () => ({ isAllowed: () => false, crawlDelayMs: null, sitemaps: [] }) } });
    await e.run(['https://example.com/'], cfg({ respectRobots: false }), 'example.com');
    expect(saved).toContain('https://example.com/a');
  });

  it('spaces requests per host using the larger of minDelay and robots Crawl-delay', async () => {
    let t = 0;
    const sleeps: number[] = [];
    const f = fakeScrape({ '/': ['/a', '/b'] });
    const e = new CrawlEngine({
      scrape: f.scrape,
      robots: { get: async () => ({ isAllowed: () => true, crawlDelayMs: 2000, sitemaps: [] }) },
      onPage: async () => {},
      now: () => t,
      sleep: async (ms) => { sleeps.push(ms); t += ms; },
    });
    await e.run(['https://example.com/'], cfg({ minDelayMs: 500, concurrency: 3 }), 'example.com');
    // 3 requests to one host: first immediate, then each waits for the 2000ms Crawl-delay slot (not the 500ms minimum)
    expect(sleeps.filter((s) => s > 0)).toEqual([2000, 2000]);
  });

  it('retries retryable failures with exponential backoff, then succeeds', async () => {
    let n = 0;
    const base = fakeScrape({ '/': [] });
    const { e, saved, sleeps } = engine(async (u, o) => {
      if (++n <= 2) throw new FetchError('ECONNRESET', true);
      return base.scrape(u, o);
    });
    const stats = await e.run(['https://example.com/'], cfg({ retryBaseDelayMs: 100, retryAttempts: 2 }), 'example.com');
    expect(saved).toEqual(['https://example.com/']);
    expect(stats.retries).toBe(2);
    expect(stats.successful).toBe(1);
    const backoff = sleeps.filter((s) => s >= 100);
    expect(backoff[0]).toBeGreaterThanOrEqual(100); // 100 * 2^0 (+ jitter < 100)
    expect(backoff[0]).toBeLessThan(200);
    expect(backoff[1]).toBeGreaterThanOrEqual(200); // 100 * 2^1
    expect(backoff[1]).toBeLessThan(300);
  });

  it('records a failure after exhausting retries, and never retries non-retryable errors', async () => {
    let calls = 0;
    const retryable = engine(async () => { calls++; throw new FetchError('timeout', true, 'timeout'); });
    const s1 = await retryable.e.run(['https://example.com/'], cfg({ retryAttempts: 2 }), 'example.com');
    expect(calls).toBe(3);
    expect(s1.failed).toBe(1);
    expect(s1.failures[0]).toMatchObject({ url: 'https://example.com/', error: 'timeout' });

    calls = 0;
    const fatal = engine(async () => { calls++; throw new FetchError('bad content type', false, 'content_type'); });
    const s2 = await fatal.e.run(['https://example.com/'], cfg({ retryAttempts: 2 }), 'example.com');
    expect(calls).toBe(1);
    expect(s2.failed).toBe(1);
  });

  it('retries HTTP 5xx responses and stores the final one; 404 counts as failed without retry', async () => {
    const f5 = fakeScrape({ '/': [] }, { status: { '/': 503 } });
    const a = engine(f5.scrape);
    const s = await a.e.run(['https://example.com/'], cfg({ retryAttempts: 2 }), 'example.com');
    expect(f5.calls).toHaveLength(3);
    expect(s.failed).toBe(1);

    const f4 = fakeScrape({ '/': ['/gone'] }, { status: { '/gone': 404 } });
    const b = engine(f4.scrape);
    const s4 = await b.e.run(['https://example.com/'], cfg(), 'example.com');
    expect(f4.calls.filter((c) => c.endsWith('/gone'))).toHaveLength(1);
    expect(s4.failures).toEqual([{ url: 'https://example.com/gone', error: 'HTTP 404' }]);
    expect(b.saved).toContain('https://example.com/gone'); // 404 pages are kept as findings
  });

  it('never exceeds configured concurrency', async () => {
    let active = 0;
    let peak = 0;
    const links = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    const base = fakeScrape({ '/': links });
    const { e } = engine(async (u, o) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return base.scrape(u, o);
    });
    await e.run(['https://example.com/'], cfg({ concurrency: 3 }), 'example.com');
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });

  it('handles redirects: off-site redirect targets are skipped; already-visited targets are not stored twice', async () => {
    const f = fakeScrape({ '/': ['/old', '/new'], '/new': [] }, { redirects: { 'https://example.com/old': 'https://example.com/new', 'https://example.com/ext': 'https://evil.com/' } });
    const { e, saved } = engine(f.scrape);
    const stats = await e.run(['https://example.com/', 'https://example.com/ext'], cfg(), 'example.com');
    expect(saved).not.toContain('https://example.com/ext');
    expect(stats.skipped).toBeGreaterThanOrEqual(1);
    expect(saved.filter((s) => s.endsWith('/new') || s.endsWith('/old')).length).toBe(1);
  });

  it('records every skipped URL with its reason, and separates pages fetched from pages stored', async () => {
    const f = fakeScrape(
      { '/': ['/old', '/new', '/blocked'], '/new': [] },
      { provider: 'playwright', redirects: { 'https://example.com/old': 'https://example.com/new', 'https://example.com/ext': 'https://evil.com/' } },
    );
    const { e, saved } = engine(f.scrape, { robots: { get: async () => ({ isAllowed: (u: string) => !u.endsWith('/blocked'), crawlDelayMs: null, sitemaps: [] }) } });
    const stats = await e.run(['https://example.com/', 'https://example.com/ext'], cfg(), 'example.com');
    const by = (r: string) => stats.skippedDetails.filter((d) => d.reason === r);
    expect(by('robots_blocked').map((d) => d.url)).toEqual(['https://example.com/blocked']);
    expect(by('redirect_off_site')[0]).toMatchObject({ url: 'https://example.com/ext', finalUrl: 'https://evil.com/', provider: 'playwright' });
    expect(by('redirect_to_crawled_page').length + saved.filter((u) => u.endsWith('/old')).length).toBe(1);
    expect(stats.skippedDetails.length).toBe(stats.skipped);
    // fetched >= stored: skipped redirects were fetched (work done) but not stored
    expect(stats.providerUsage.playwright).toBeGreaterThan(stats.storedByProvider.playwright);
    expect(stats.storedByProvider.playwright).toBe(stats.successful);
  });

  it('aggregates provider usage and estimated Firecrawl credits', async () => {
    const f = fakeScrape({ '/': ['/a'] }, { provider: 'firecrawl' });
    const { e } = engine(f.scrape);
    const stats = await e.run(['https://example.com/'], cfg(), 'example.com');
    expect(stats.providerUsage).toEqual({ fetch: 0, playwright: 0, firecrawl: 2 });
    expect(stats.estimatedCredits).toBe(2);
    expect(stats.estimatedCostUsd).toBeCloseTo(0.002, 6);
  });

  it('reports progress and can be aborted', async () => {
    const ac = new AbortController();
    const progress: number[] = [];
    const links = Array.from({ length: 20 }, (_, i) => `/p${i}`);
    const f = fakeScrape({ '/': links });
    const { e, saved } = engine(f.scrape, { onProgress: (s) => { progress.push(s.processed); if (s.processed === 4) ac.abort(); } });
    await e.run(['https://example.com/'], cfg({ concurrency: 1 }), 'example.com', { followLinks: true, signal: ac.signal });
    expect(progress.length).toBeGreaterThan(0);
    expect(saved.length).toBeLessThan(21);
  });
});
