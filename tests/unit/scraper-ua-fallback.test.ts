import { describe, expect, it } from 'vitest';
import { propertyHost, uaFallbackDeps, mayUseBrowserUa, resetUaFallbackCache } from '../../src/modules/scraper/services/browserUaFallback';
import { selectAcrossSections, chooseSiteSample, siteDeps } from '../../src/modules/seo-auditor/services/pageSelection';

describe('browser UA fallback host check', () => {
  it('parses property forms', () => {
    expect(propertyHost('sc-domain:Example.com')).toBe('example.com');
    expect(propertyHost('https://www.example.com/')).toBe('example.com');
  });
  it('allows verified hosts (www agnostic) and not others; lookup failure is non-fatal', async () => {
    resetUaFallbackCache();
    uaFallbackDeps.loadVerifiedHosts = async () => ['homzrealtor.com'];
    expect(await mayUseBrowserUa('https://www.homzrealtor.com/x')).toBe(true);
    expect(await mayUseBrowserUa('https://other.com/x')).toBe(false);
    resetUaFallbackCache();
    uaFallbackDeps.loadVerifiedHosts = async () => {
      throw new Error('boom');
    };
    expect(await mayUseBrowserUa('https://www.homzrealtor.com/x')).toBe(false);
    resetUaFallbackCache();
  });
});

describe('sitemap section sampling', () => {
  const sections = ['projects', 'sectors', 'buy'].map((n) => ({ name: n, urls: [1, 2, 3].map((i) => `https://www.h.com/${n}/p${i}`) }));
  it('round-robins, starts with the start page, is capped and deterministic', () => {
    const a = selectAcrossSections('https://www.h.com/', sections, 5);
    expect(a.urls).toEqual(['https://www.h.com/', 'https://www.h.com/projects/p1', 'https://www.h.com/sectors/p1', 'https://www.h.com/buy/p1', 'https://www.h.com/projects/p2']);
    expect(a.sampled).toEqual(['projects', 'sectors', 'buy']);
    expect(selectAcrossSections('https://www.h.com/', sections, 5)).toEqual(a);
  });
  it('reports sections in the note; flat sitemap keeps old behaviour', async () => {
    siteDeps.discover = async () => ({ urls: sections.flatMap((s) => s.urls), sections, sitemapUrl: 's', method: 'sitemap', note: 'n.' });
    const r = await chooseSiteSample('https://www.h.com/', 4);
    expect(r.urls).toHaveLength(4);
    expect(r.selection.note).toContain('3 sections');
    siteDeps.discover = async () => ({ urls: ['https://www.h.com/a/1'], sitemapUrl: 's', method: 'sitemap', note: 'n.' });
    const f = await chooseSiteSample('https://www.h.com/', 3);
    expect(f.urls).toEqual(['https://www.h.com/', 'https://www.h.com/a/1']);
    expect(f.selection.note).not.toContain('round-robin');
  });
});
