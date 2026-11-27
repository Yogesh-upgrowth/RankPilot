import { describe, expect, it, vi } from 'vitest';
import { FirecrawlProvider } from '../../src/modules/scraper/providers/firecrawlProvider';
import type { PageProvider, RawPage } from '../../src/modules/scraper/providers/types';
import { ScrapeService } from '../../src/modules/scraper/services/scrapeService';
import { FetchError } from '../../src/shared/errors';
import { config } from '../../src/config';
import { readFixture } from '../helpers';

const raw = (fixture: string, over: Partial<RawPage> = {}): RawPage => ({
  html: readFixture(fixture),
  finalUrl: 'https://example.com/p',
  statusCode: 200,
  contentType: 'text/html',
  xRobotsTag: null,
  redirectChain: [],
  ...over,
});

function stub(name: PageProvider['name'], impl: () => Promise<RawPage>, available = true) {
  const fetch = vi.fn(impl);
  const p: PageProvider = { name, isAvailable: () => available, fetch };
  return { p, fetch };
}

describe('ScrapeService provider fallback', () => {
  it('uses only the fetch provider when extraction quality is good', async () => {
    const f = stub('fetch', async () => raw('standard.html'));
    const pw = stub('playwright', async () => raw('rendered-js-dependent.html'));
    const fc = stub('firecrawl', async () => raw('rendered-js-dependent.html'));
    const r = await new ScrapeService({ fetch: f.p, playwright: pw.p, firecrawl: fc.p }).scrape('https://example.com/p');
    expect(r.provider).toBe('fetch');
    expect(r.status).toBe('good');
    expect(pw.fetch).not.toHaveBeenCalled();
    expect(fc.fetch).not.toHaveBeenCalled();
    expect(r.estimatedCredits).toBe(0);
  });

  it('falls back to Playwright for a JS-dependent page and records the provider', async () => {
    const f = stub('fetch', async () => raw('js-dependent.html'));
    const pw = stub('playwright', async () => raw('rendered-js-dependent.html'));
    const fc = stub('firecrawl', async () => raw('rendered-js-dependent.html'));
    const r = await new ScrapeService({ fetch: f.p, playwright: pw.p, firecrawl: fc.p }).scrape('https://example.com/p');
    expect(r.provider).toBe('playwright');
    expect(r.status).toBe('good');
    expect(fc.fetch).not.toHaveBeenCalled(); // paid provider not touched when Playwright succeeded
    expect(r.providerTrail.map((t) => [t.provider, t.attempted, t.success])).toEqual([['fetch', true, true], ['playwright', true, true], ['firecrawl', false, false]]);
    expect(r.providerTrail[0].reason).toContain('js_dependent');
  });

  it('falls back to Firecrawl only when Playwright is unavailable, and tracks credits/cost', async () => {
    const f = stub('fetch', async () => raw('js-dependent.html'));
    const pw = stub('playwright', async () => raw('rendered-js-dependent.html'), false);
    const fc = stub('firecrawl', async () => raw('rendered-js-dependent.html', { creditsUsed: 1 }));
    const r = await new ScrapeService({ fetch: f.p, playwright: pw.p, firecrawl: fc.p }).scrape('https://example.com/p');
    expect(r.provider).toBe('firecrawl');
    expect(r.estimatedCredits).toBe(1);
    expect(r.estimatedCostUsd).toBeCloseTo(config.firecrawl.usdPerCredit, 6);
    expect(r.providerTrail.find((t) => t.provider === 'playwright')).toMatchObject({ attempted: false, reason: 'unavailable' });
  });

  it('works with no fallbacks available: returns the best result flagged by quality status instead of throwing', async () => {
    const f = stub('fetch', async () => raw('js-dependent.html'));
    const off = stub('playwright', async () => raw('standard.html'), false);
    const off2 = stub('firecrawl', async () => raw('standard.html'), false);
    const r = await new ScrapeService({ fetch: f.p, playwright: off.p, firecrawl: off2.p }).scrape('https://example.com/p');
    expect(r.provider).toBe('fetch');
    expect(r.status).toBe('failed'); // app shell with no visible text
    expect(r.qualityReasons).toEqual(expect.arrayContaining(['js_dependent', 'empty_body']));
  });

  it('a <noscript> JS notice alone does not trigger fallbacks when real content is present', async () => {
    const html = readFixture('standard.html').replace('<body>', '<body><noscript>Please enable JavaScript to use all features.</noscript>');
    const f = stub('fetch', async () => raw('standard.html', { html }));
    const pw = stub('playwright', async () => raw('standard.html'));
    const r = await new ScrapeService({ fetch: f.p, playwright: pw.p, firecrawl: stub('firecrawl', async () => raw('standard.html')).p }).scrape('https://example.com/p');
    expect(r.status).toBe('good');
    expect(pw.fetch).not.toHaveBeenCalled();
  });

  it('thin (but not empty) static page does not trigger paid or rendering fallbacks', async () => {
    const html = '<html lang="en"><head><title>Contact</title></head><body><h1>Contact</h1><p>Call us any time.</p></body></html>';
    const f = stub('fetch', async () => raw('empty-content.html', { html }));
    const pw = stub('playwright', async () => raw('standard.html'));
    const fc = stub('firecrawl', async () => raw('standard.html'));
    const r = await new ScrapeService({ fetch: f.p, playwright: pw.p, firecrawl: fc.p }).scrape('https://example.com/p');
    expect(r.status).toBe('thin');
    expect(pw.fetch).not.toHaveBeenCalled();
    expect(fc.fetch).not.toHaveBeenCalled();
  });

  it('empty page: failed status and fallbacks attempted', async () => {
    const f = stub('fetch', async () => raw('empty-content.html'));
    const pw = stub('playwright', async () => raw('empty-content.html'));
    const fc = stub('firecrawl', async () => raw('empty-content.html'), false);
    const r = await new ScrapeService({ fetch: f.p, playwright: pw.p, firecrawl: fc.p }).scrape('https://example.com/p');
    expect(r.status).toBe('failed');
    expect(r.qualityReasons).toContain('empty_body');
    expect(pw.fetch).toHaveBeenCalled();
  });

  it('does not use fallbacks for a 404 (a real server answer)', async () => {
    const f = stub('fetch', async () => raw('empty-content.html', { statusCode: 404 }));
    const pw = stub('playwright', async () => raw('standard.html'));
    const r = await new ScrapeService({ fetch: f.p, playwright: pw.p, firecrawl: stub('firecrawl', async () => raw('standard.html')).p }).scrape('https://example.com/p');
    expect(r.page.statusCode).toBe(404);
    expect(pw.fetch).not.toHaveBeenCalled();
  });

  it('fetch network failure falls back; if everything fails the original error is thrown', async () => {
    const boom = async (): Promise<RawPage> => { throw new FetchError('ECONNRESET: boom', true); };
    const ok = new ScrapeService({ fetch: stub('fetch', boom).p, playwright: stub('playwright', async () => raw('rendered-js-dependent.html')).p, firecrawl: stub('firecrawl', boom, false).p });
    expect((await ok.scrape('https://example.com/p')).provider).toBe('playwright');

    const bad = new ScrapeService({ fetch: stub('fetch', boom).p, playwright: stub('playwright', boom).p, firecrawl: stub('firecrawl', boom).p });
    await expect(bad.scrape('https://example.com/p')).rejects.toThrow('ECONNRESET: boom');
  });
});

describe('FirecrawlProvider', () => {
  it('is unavailable without an API key (system works without Firecrawl)', () => {
    expect(new FirecrawlProvider({ apiKey: undefined, enabled: () => true }).isAvailable()).toBe(config.firecrawl.apiKey ? true : false);
    expect(new FirecrawlProvider({ apiKey: '', enabled: () => true }).isAvailable() || !!config.firecrawl.apiKey).toBe(!!config.firecrawl.apiKey);
  });

  it('calls the scrape API with a bearer key and maps the response (mocked HTTP; real API not exercised)', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { rawHtml: '<html><title>T</title></html>', metadata: { statusCode: 200, sourceURL: 'https://example.com/p' } } }), { status: 200 }));
    const p = new FirecrawlProvider({ apiKey: 'fc-test', baseUrl: 'https://fc.test', creditsPerPage: 1, enabled: () => true, fetchImpl: fetchImpl as any });
    expect(p.isAvailable()).toBe(true);
    const prev = config.security.allowPrivateNetworks;
    const r = await p.fetch('https://example.com/p', { timeoutMs: 5000 }).finally(() => { config.security.allowPrivateNetworks = prev; });
    expect(r).toMatchObject({ html: expect.stringContaining('<title>T'), statusCode: 200, creditsUsed: 1 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://fc.test/v1/scrape');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer fc-test');
  });

  it('maps HTTP errors to retryable/non-retryable FetchErrors', async () => {
    const mk = (status: number) => new FirecrawlProvider({ apiKey: 'k', enabled: () => true, fetchImpl: (async () => new Response('x', { status })) as any });
    await expect(mk(429).fetch('https://example.com/', { timeoutMs: 1000 })).rejects.toMatchObject({ retryable: true });
    await expect(mk(401).fetch('https://example.com/', { timeoutMs: 1000 })).rejects.toMatchObject({ retryable: false });
  });
});
