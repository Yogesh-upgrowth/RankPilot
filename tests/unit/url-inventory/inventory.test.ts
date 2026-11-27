import { describe, expect, it } from 'vitest';
import { classify } from '../../../src/modules/url-inventory/engine/classify';
import { inProperty, normalizeUrl, parseSitemap } from '../../../src/modules/url-inventory/engine/sitemap';
import type { UrlInspection } from '../../../src/modules/search-console/client/googleClient';

const ins = (o: Partial<UrlInspection>): UrlInspection => ({ verdict: 'NEUTRAL', coverageState: null, indexingState: null, robotsTxtState: null, pageFetchState: null, googleCanonical: null, userCanonical: null, lastCrawlTime: null, ...o });

describe('parseSitemap', () => {
  it('reads page URLs and decodes entities', () => {
    const xml = '<urlset><url><loc>https://a.com/x?a=1&amp;b=2</loc></url><url><loc> https://a.com/y </loc></url></urlset>';
    expect(parseSitemap(xml)).toEqual({ urls: ['https://a.com/x?a=1&b=2', 'https://a.com/y'], sitemaps: [] });
  });
  it('tells a sitemap index apart and returns the child sitemaps', () => {
    const xml = '<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap><sitemap><loc><![CDATA[https://a.com/s2.xml]]></loc></sitemap></sitemapindex>';
    expect(parseSitemap(xml)).toEqual({ urls: [], sitemaps: ['https://a.com/s1.xml', 'https://a.com/s2.xml'] });
  });
  it('ignores non-http entries', () => {
    expect(parseSitemap('<urlset><url><loc>javascript:alert(1)</loc></url></urlset>').urls).toEqual([]);
  });
});

describe('normalizeUrl and inProperty', () => {
  it('makes a sitemap URL and a Search Console URL match', () => {
    expect(normalizeUrl('https://WWW.Example.com/a/b/#top')).toBe('https://www.example.com/a/b');
    expect(normalizeUrl('https://www.example.com/')).toBe('https://www.example.com/');
    expect(normalizeUrl('ftp://x.com/a')).toBeNull();
  });
  it('checks domain and URL-prefix properties', () => {
    expect(inProperty('https://www.example.com/a', 'sc-domain:example.com')).toBe(true);
    expect(inProperty('https://example.com.evil.io/a', 'sc-domain:example.com')).toBe(false);
    expect(inProperty('https://www.example.com/a', 'https://www.example.com/')).toBe(true);
    expect(inProperty('https://other.com/a', 'https://www.example.com/')).toBe(false);
  });
});

describe('classify', () => {
  it('uses impressions alone when the URL was not inspected', () => {
    expect(classify(null, 40).bucket).toBe('A');
    expect(classify(null, 0).bucket).toBe('unknown');
    expect(classify(null, 0).indexed).toBeNull();
  });
  it('splits indexed pages by whether they get impressions', () => {
    const indexed = ins({ verdict: 'PASS', coverageState: 'Submitted and indexed' });
    expect(classify(indexed, 10).bucket).toBe('A');
    expect(classify(indexed, 0).bucket).toBe('B');
  });
  it('puts technical causes in C', () => {
    expect(classify(ins({ coverageState: "Excluded by 'noindex' tag", indexingState: 'BLOCKED_BY_META_TAG' }), 0)).toMatchObject({ bucket: 'C', indexed: false });
    expect(classify(ins({ coverageState: 'Blocked by robots.txt', indexingState: 'BLOCKED_BY_ROBOTS_TXT' }), 0).bucket).toBe('C');
    expect(classify(ins({ coverageState: 'Not found (404)', pageFetchState: 'NOT_FOUND' }), 0).bucket).toBe('C');
    expect(classify(ins({ coverageState: 'Page with redirect' }), 0).bucket).toBe('C');
    expect(classify(ins({ coverageState: 'Alternate page with proper canonical tag', googleCanonical: 'https://a.com/main' }), 0).reason).toContain('https://a.com/main');
  });
  it('puts quality decisions in D', () => {
    expect(classify(ins({ coverageState: 'Crawled - currently not indexed' }), 0).bucket).toBe('D');
    expect(classify(ins({ coverageState: 'Discovered - currently not indexed' }), 0).bucket).toBe('D');
    expect(classify(ins({ coverageState: 'URL is unknown to Google' }), 0).reason).toContain('does not know');
    expect(classify(ins({ coverageState: 'Something new Google added' }), 0).reason).toContain('Something new Google added');
  });
});
