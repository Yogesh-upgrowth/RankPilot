import { describe, expect, it } from 'vitest';
import { extractPage } from '../../src/modules/scraper/extractors';
import { extractFixture, HTML_FIXTURES } from '../helpers';

describe('generic extraction across fixtures', () => {
  it('standard page: all fields extracted', () => {
    const p = extractFixture('standard.html', 'https://example.com/standard');
    expect(p.seo.title).toBe('A Practical Guide to On-Page SEO Fundamentals');
    expect(p.seo.metaDescription).toMatch(/^Learn the on-page SEO/);
    expect(p.seo.canonical).toBe('https://example.com/standard'); // relative canonical resolved
    expect(p.seo.lang).toBe('en');
    expect(p.seo.viewport).toContain('width=device-width');
    expect(p.seo.isHttps).toBe(true);
    expect(p.seo.hreflang).toEqual([{ lang: 'de', href: 'https://example.com/de/standard' }]);
    expect(p.headings.counts).toMatchObject({ h1: 1, h2: 4, h3: 1 });
    expect(p.headings.skippedLevels).toEqual([]);
    expect(p.content.article.method).toBe('readability');
    expect(p.content.article.wordCount).toBeGreaterThan(300);
    expect(p.content.article.paragraphCount).toBeGreaterThanOrEqual(6);
    expect(p.content.article.lists[0].items).toHaveLength(3);
    expect(p.content.page.tables[0]).toMatchObject({ hasHeader: true, caption: 'Checklist' });
    expect(p.structuredData.openGraph.title).toBeDefined();
    expect(p.structuredData.twitterCard.card).toBe('summary_large_image');
    expect(p.links.internalCount).toBeGreaterThanOrEqual(5);
    expect(p.links.items.find((l) => l.href === 'https://www.w3.org/')).toMatchObject({ isInternal: false, isNofollow: true, target: '_blank' });
    expect(p.images[0]).toMatchObject({ src: 'https://example.com/img/diagram.webp', format: 'webp', width: 800, height: 450, loading: 'lazy' });
  });

  it('computes heading sections inside Readability output (regression: root node was skipped)', () => {
    const p = extractFixture('standard.html');
    expect(p.content.structure.headingCount).toBeGreaterThanOrEqual(4);
    expect(p.content.structure.wordsPerHeading).not.toBeNull();
    expect(p.content.structure.sections.map((s) => s.heading)).toContain('Technical Foundations');
    expect(p.content.structure.sections.reduce((n, s) => n + s.wordCount, 0)).toBeGreaterThan(250);
  });

  it('works without site-specific selectors (different ids/classes)', () => {
    const p = extractFixture('different-ids-classes.html');
    expect(p.seo.title).toMatch(/Alternate Markup/);
    expect(p.headings.counts.h1).toBe(1);
    expect(p.content.article.wordCount).toBeGreaterThan(300);
    expect(p.content.article.text).toContain('Search engine optimization starts');
    // navigation/footer chrome must not dominate the cleaned article
    expect(p.content.article.text).not.toContain('Footer text that is not content');
    expect(p.coverage.mainContent).toBe(true);
  });

  it('missing meta description is null, not an error', () => {
    const p = extractFixture('no-meta-description.html');
    expect(p.seo.metaDescription).toBeNull();
    expect(p.coverage.description).toBe(false);
    expect(p.coverage.title).toBe(true);
  });

  it('counts multiple H1s', () => {
    const p = extractFixture('multiple-h1.html');
    expect(p.headings.counts.h1).toBe(2);
  });

  it('distinguishes missing alt, empty alt, lazy data-src, picture/srcset', () => {
    const p = extractFixture('missing-alt.html', 'https://example.com/gallery');
    const bySrc = (s: string) => p.images.find((i) => i.src.endsWith(s))!;
    expect(bySrc('/a.jpg')).toMatchObject({ alt: 'A described image', hasAltAttribute: true });
    expect(bySrc('/b.png').hasAltAttribute).toBe(false);
    expect(bySrc('/c.jpg')).toMatchObject({ alt: '', hasAltAttribute: true });
    const lazy = bySrc('/lazy-d.webp');
    expect(lazy.dataSrc).toBe('https://example.com/lazy-d.webp');
    expect(lazy.format).toBe('webp');
    const pic = bySrc('/e.jpg');
    expect(pic.inPicture).toBe(true);
    expect(pic.srcset.map((s) => s.url)).toContain('https://example.com/e@2x.avif');
    const f = bySrc('/f.jpg');
    expect(f.srcset).toHaveLength(2);
    expect(f.title).toBe('Image title');
    expect(p.images.filter((i) => !i.hasAltAttribute)).toHaveLength(4);
  });

  it('normalizes relative links and classifies them', () => {
    const p = extractFixture('relative-links.html', 'https://example.com/a/b/page');
    const hrefs = p.links.items.map((l) => l.href);
    expect(hrefs).toContain('https://example.com/a/b/child/page');
    expect(hrefs).toContain('https://example.com/a/up/page');
    expect(hrefs).toContain('https://example.com/root/page?utm_source=x&b=2&a=1'); // raw href preserved; normalization is the crawler's job
    expect(hrefs).toContain('https://cdn.other.com/x');
    expect(p.links.items.find((l) => l.href === 'https://cdn.other.com/x')!.isInternal).toBe(false);
    expect(p.links.items.find((l) => l.anchorText === 'External nofollow')!.isNofollow).toBe(true);
    // fragment-only and mailto links are not crawlable links
    expect(p.links.items.some((l) => l.anchorText === 'Fragment only' || l.anchorText === 'Mail')).toBe(false);
    expect(p.links.brokenCandidateCount).toBe(2); // "#" and javascript:
    expect(p.links.nofollowCount).toBe(1);
  });

  it('extracts JSON-LD, schema types, OG and Twitter, counting parse errors', () => {
    const p = extractFixture('jsonld.html');
    expect(p.structuredData.jsonLd).toHaveLength(1);
    expect(p.structuredData.jsonLdParseErrors).toBe(1);
    expect(p.structuredData.schemaTypes.sort()).toEqual(['Article', 'LocalBusiness', 'Organization', 'Person']);
    expect(p.structuredData.openGraph).toMatchObject({ title: 'OG Title', type: 'article' });
    expect(p.structuredData.twitterCard.card).toBe('summary');
  });

  it('empty page: no crash, fields clearly missing', () => {
    const p = extractFixture('empty-content.html');
    expect(p.seo.title).toBe('');
    expect(p.seo.metaDescription).toBeNull();
    expect(p.headings.items).toEqual([]);
    expect(p.content.article.method).toBe('none');
    expect(p.content.article.wordCount).toBe(0);
    expect(p.images).toEqual([]);
    expect(p.links.items).toEqual([]);
    expect(p.coverage).toEqual({ title: false, description: false, headings: false, images: false, links: false, mainContent: false, structuredData: false });
  });

  it('JS-dependent shell yields thin content', () => {
    const p = extractFixture('js-dependent.html');
    expect(p.seo.title).toBe('App Shell');
    expect(p.content.article.wordCount).toBeLessThan(20);
  });

  it('malformed HTML is recovered', () => {
    const p = extractFixture('malformed.html');
    expect(p.headings.items.length).toBeGreaterThanOrEqual(2);
    expect(p.content.article.wordCount).toBeGreaterThan(100);
    expect(p.links.items.some((l) => l.href === 'https://example.com/ok')).toBe(true);
    expect(p.content.page.lists[0]?.items).toEqual(['One', 'Two', 'Three']);
  });

  it('unclosed <title> (browser swallows the document into the title) does not crash', () => {
    const html = '<html><head><title>Oops never closed<body><h1>Hi</h1><p>text here</p>';
    const p = extractPage({ html, requestedUrl: 'https://e.com/', finalUrl: 'https://e.com/', statusCode: 200, contentType: 'text/html', xRobotsTag: null, redirectChain: [] });
    expect(p.seo.title).toContain('Oops never closed');
    expect(p.content.article.method).toBeDefined();
  });

  it('content hash is stable and changes with content', () => {
    const a = extractFixture('standard.html');
    const b = extractFixture('standard.html');
    expect(a.contentHash).toBe(b.contentHash);
    expect(a.textHash).toBe(b.textHash);
    expect(extractFixture('multiple-h1.html').contentHash).not.toBe(a.contentHash);
  });
});

describe('extraction coverage report', () => {
  it('measures per-element coverage across all fixtures (documented in docs, not claimed as accuracy)', () => {
    const rows = HTML_FIXTURES.map((f) => ({ fixture: f, ...extractFixture(f).coverage }));
    const total = rows.length;
    const pct = (k: keyof (typeof rows)[0]) => Math.round((rows.filter((r) => r[k] === true).length / total) * 100);
    const summary = { title: pct('title'), description: pct('description'), headings: pct('headings'), images: pct('images'), links: pct('links'), mainContent: pct('mainContent'), structuredData: pct('structuredData') };
    console.log('COVERAGE (% of fixtures where element was extracted, fixtures intentionally omit some elements):', JSON.stringify(summary));
    console.table(rows);
    // Every fixture that actually contains an element must have it extracted; check the ones we know contain each.
    expect(extractFixture('standard.html').coverage).toEqual({ title: true, description: true, headings: true, images: true, links: true, mainContent: true, structuredData: true });
    expect(rows.find((r) => r.fixture === 'jsonld.html')!.structuredData).toBe(true);
    expect(rows.find((r) => r.fixture === 'missing-alt.html')!.images).toBe(true);
    expect(rows.find((r) => r.fixture === 'relative-links.html')!.links).toBe(true);
  });
});
