import { describe, expect, it } from 'vitest';
import { articleHtml, evaluate } from '../../auditor-helpers';
import { analyzeSitemapXml } from '../../../src/modules/seo-auditor/scanner/sitemapAnalysis';

const page = (o: Parameters<typeof articleHtml>[0] = {}) => articleHtml(o);

describe('rules added from Google documentation', () => {
  it('TECH-016 viewport', () => {
    expect(evaluate(page()).by('TECH-016').status).toBe('passed');
    expect(evaluate(page().replace(/<meta name="viewport"[^>]*>/, '')).by('TECH-016').status).toBe('warning');
  });

  it('TECH-017 meta refresh: instant is read as permanent, delayed as temporary', () => {
    expect(evaluate(page()).by('TECH-017').status).toBe('passed');
    const instant = evaluate(page({ head: '<meta http-equiv="refresh" content="0; url=https://example.test/new">' })).by('TECH-017');
    expect(instant.status).toBe('warning');
    expect(instant.reason).toMatch(/permanent/);
    expect(evaluate(page({ head: '<meta http-equiv="refresh" content="5; url=https://example.test/new">' })).by('TECH-017').reason).toMatch(/temporary/);
  });

  it('TECH-018 an invalid element in <head> displaces later metadata', () => {
    expect(evaluate(page()).by('TECH-018').status).toBe('passed');
    const broken = page().replace('<meta charset="utf-8">', '<meta charset="utf-8"><img src="/pixel.gif" alt="">');
    const r = evaluate(broken).by('TECH-018');
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/meta description|link canonical/);
  });

  it('TECH-019 temporary redirect for an http to https move', () => {
    const http = 'http://example.test/blog/seo-guide';
    const https = 'https://example.test/blog/seo-guide';
    expect(evaluate(page(), { redirectChain: [{ url: http, status: 302, location: https }] }).by('TECH-019').status).toBe('warning');
    expect(evaluate(page(), { redirectChain: [{ url: http, status: 301, location: https }] }).by('TECH-019').status).toBe('passed');
    expect(evaluate(page()).by('TECH-019').status).toBe('not_applicable');
  });

  it('TECH-020 JavaScript that changes meta tags (only when a separate raw HTML exists)', () => {
    expect(evaluate(page()).by('TECH-020').status).toBe('not_applicable');
    const raw = page().replace(/<meta name="description"[^>]*>/, '');
    expect(evaluate(page(), { rawHtml: raw }).by('TECH-020').status).toBe('warning');
    expect(evaluate(page(), { rawHtml: page() + ' ' }).by('TECH-020').status).toBe('passed');
  });

  it('TECH-021 charset', () => {
    expect(evaluate(page()).by('TECH-021').status).toBe('passed');
    expect(evaluate(page().replace('<meta charset="utf-8">', '<meta charset="iso-8859-1">'), { contentTypeHeader: 'text/html' }).by('TECH-021').status).toBe('warning');
  });

  it('TECH-022 favicon is judged on the home page only', () => {
    expect(evaluate(page()).by('TECH-022').status).toBe('not_applicable');
    expect(evaluate(page(), { url: 'https://example.test/' }).by('TECH-022').status).toBe('warning');
    expect(evaluate(page({ head: '<link rel="icon" href="/favicon.ico">' }), { url: 'https://example.test/' }).by('TECH-022').status).toBe('passed');
  });

  it('TECH-023 hreflang validity, self-reference and TECH-024 return links', () => {
    const url = 'https://example.test/blog/seo-guide';
    const good = `<link rel="alternate" hreflang="en" href="${url}"><link rel="alternate" hreflang="de" href="https://example.test/de/seo-guide"><link rel="alternate" hreflang="x-default" href="${url}">`;
    expect(evaluate(page()).by('TECH-023').status).toBe('not_applicable');
    expect(evaluate(page({ head: good })).by('TECH-023').status).toBe('passed');
    expect(evaluate(page({ head: '<link rel="alternate" hreflang="de" href="https://example.test/de/seo-guide">' })).by('TECH-023').status).toBe('warning');
    expect(evaluate(page({ head: '<link rel="alternate" hreflang="english" href="/en/"><link rel="alternate" hreflang="en" href="' + url + '">' })).by('TECH-023').status).toBe('failed');
    expect(evaluate(page({ head: good })).by('TECH-024').status).toBe('not_verifiable');
    const withReturn = (checked: { lang: string; url: string; status: 'returns' | 'missing' | 'unverified' }[]) => evaluate(page({ head: good }), { hreflangReturn: { checked, notChecked: 0 } }).by('TECH-024').status;
    expect(withReturn([{ lang: 'de', url: 'https://example.test/de/seo-guide', status: 'returns' }])).toBe('passed');
    expect(withReturn([{ lang: 'de', url: 'https://example.test/de/seo-guide', status: 'missing' }])).toBe('failed');
    expect(withReturn([{ lang: 'de', url: 'https://example.test/de/seo-guide', status: 'unverified' }])).toBe('not_verifiable');
  });

  it('TECH-025 page 2 must not canonicalise to page 1', () => {
    expect(evaluate(page()).by('TECH-025').status).toBe('not_applicable');
    const url = 'https://example.test/blog/seo-guide?page=2';
    const first = page().replace('https://example.test/blog/seo-guide"', 'https://example.test/blog/seo-guide"');
    expect(evaluate(first, { url }).by('TECH-025').status).toBe('failed');
    expect(evaluate(first.replace('rel="canonical" href="https://example.test/blog/seo-guide"', `rel="canonical" href="${url}"`), { url }).by('TECH-025').status).toBe('passed');
  });

  it('ONP-012 URL structure and LNK-006 fragment links', () => {
    expect(evaluate(page()).by('ONP-012').status).toBe('passed');
    expect(evaluate(page(), { url: 'https://example.test/blog/seo_guide' }).by('ONP-012').status).toBe('warning');
    expect(evaluate(page(), { url: 'https://example.test/blog/guide?PHPSESSID=abc' }).by('ONP-012').status).toBe('warning');
    expect(evaluate(page(), { url: 'https://example.test/#/products/1' }).by('ONP-012').status).toBe('failed');
    expect(evaluate(page()).by('LNK-006').status).toBe('passed');
    expect(evaluate(page({ body: '<p><a href="/#/pricing">Pricing</a></p>' })).by('LNK-006').status).toBe('warning');
  });

  it('LNK-007 UGC links and LNK-008 affiliate links', () => {
    expect(evaluate(page()).by('LNK-007').status).toBe('not_applicable');
    const comment = (rel: string) => `<div class="comment-list"><p>Nice <a href="https://spam.example.org/x" ${rel}>site</a></p></div>`;
    expect(evaluate(page({ body: comment('') })).by('LNK-007').status).toBe('warning');
    expect(evaluate(page({ body: comment('rel="ugc nofollow"') })).by('LNK-007').status).toBe('passed');
    expect(evaluate(page()).by('LNK-008').status).toBe('not_applicable');
    const aff = (rel: string) => `<p><a href="https://www.amazon.com/dp/B000?tag=site-20" ${rel}>Buy</a></p>`;
    expect(evaluate(page({ body: aff('') })).by('LNK-008').status).toBe('warning');
    expect(evaluate(page({ body: aff('rel="sponsored"') })).by('LNK-008').status).toBe('passed');
  });

  it('CQ-013 dates: future dates fail, visible vs structured mismatches warn', () => {
    const now = Date.parse('2026-11-16T00:00:00Z');
    const withDates = (jsonld: string, visible: string) => evaluate(page({ head: `<script type="application/ld+json">${jsonld}</script>`, body: `<p>${visible}</p>` }), { now });
    expect(withDates('{"@context":"https://schema.org","@type":"Article","headline":"x","datePublished":"2026-05-01"}', 'Published May 1, 2026').by('CQ-013').status).toBe('passed');
    expect(withDates('{"@context":"https://schema.org","@type":"Article","headline":"x","datePublished":"2026-05-01"}', 'Published June 9, 2026').by('CQ-013').status).toBe('warning');
    expect(withDates('{"@context":"https://schema.org","@type":"Article","headline":"x","datePublished":"2027-05-01"}', 'Published May 1, 2027').by('CQ-013').status).toBe('failed');
  });

  it('SD-008 site name markup is informational and home-page only', () => {
    expect(evaluate(page()).by('SD-008').status).toBe('not_applicable');
    const home = evaluate(page(), { url: 'https://example.test/' }).by('SD-008');
    expect(home.status).toBe('warning');
    expect(home.severity).toBe('informational');
    expect(evaluate(page({ head: '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Example","url":"https://example.test/"}</script>' }), { url: 'https://example.test/' }).by('SD-008').status).toBe('passed');
  });
});

describe('rules for video, images, AMP, Web Stories and Discover', () => {
  const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
  const video = { '@context': 'https://schema.org', '@type': 'VideoObject', name: 'Demo', thumbnailUrl: 'https://example.test/thumb.jpg', uploadDate: '2026-01-01', contentUrl: 'https://example.test/v.mp4' };

  it('TECH-026 video findability', () => {
    expect(evaluate(page()).by('TECH-026').status).toBe('not_applicable');
    expect(evaluate(page({ body: '<video src="/v.mp4" poster="/p.jpg"></video>' })).by('TECH-026').status).toBe('passed');
    expect(evaluate(page({ body: '<iframe src="https://www.youtube.com/embed/abc"></iframe>' })).by('TECH-026').status).toBe('passed');
    expect(evaluate(page({ body: '<iframe src="https://ads.example.org/frame"></iframe>' })).by('TECH-026').status).toBe('not_applicable');
    expect(evaluate(page({ head: ld(video) })).by('TECH-026').status).toBe('warning');
    expect(evaluate(page({ body: '<iframe src="https://player.vimeo.com/video/1#!/x"></iframe>' })).by('TECH-026').status).toBe('failed');
  });

  it('SD-009 video metadata', () => {
    expect(evaluate(page()).by('SD-009').status).toBe('not_applicable');
    expect(evaluate(page({ body: '<video src="/v.mp4"></video>' })).by('SD-009').status).toBe('warning');
    expect(evaluate(page({ head: ld(video), body: '<video src="/v.mp4"></video>' })).by('SD-009').status).toBe('passed');
    expect(evaluate(page({ head: '<meta property="og:video" content="https://example.test/v.mp4">', body: '<video src="/v.mp4"></video>' })).by('SD-009').status).toBe('passed');
  });

  it('TECH-027 media blocked by robots.txt', () => {
    expect(evaluate(page()).by('TECH-027').status).not.toBe('failed');
    const access = (blockedImages: string[], blockedVideos: string[] = []) => ({ robotsTxt: { status: 'ok' as const, httpStatus: 200, mediaAccess: { images: { checked: 3, blocked: blockedImages }, videos: { checked: blockedVideos.length ? 1 : 0, blocked: blockedVideos } } } });
    expect(evaluate(page(), access([])).by('TECH-027').status).toBe('passed');
    const bad = evaluate(page(), access(['https://example.test/img/a.png'])).by('TECH-027');
    expect(bad.status).toBe('failed');
    expect(bad.reason).toMatch(/Google Images/);
    expect(evaluate(page(), access([], ['https://example.test/v.mp4'])).by('TECH-027').status).toBe('failed');
  });

  it('TECH-028 AMP pairing', () => {
    expect(evaluate(page()).by('TECH-028').status).toBe('not_applicable');
    const amp = (extra: string) => page({ head: extra }).replace('<html', '<html amp');
    expect(evaluate(amp('')).by('TECH-028').status).toBe('passed');
    expect(evaluate(amp('').replace(/<link rel="canonical"[^>]*>/, '')).by('TECH-028').status).toBe('failed');
    expect(evaluate(amp('<meta name="robots" content="noindex">')).by('TECH-028').status).toBe('failed');
    expect(evaluate(page({ head: '<link rel="amphtml" href="https://example.test/blog/seo-guide/amp">' })).by('TECH-028').status).toBe('passed');
    expect(evaluate(page({ head: '<link rel="amphtml" href="https://other-site.example.org/amp">' })).by('TECH-028').status).toBe('warning');
    expect(evaluate(page({ head: '<link rel="amphtml" href="https://example.test/blog/seo-guide">' })).by('TECH-028').status).toBe('failed');
  });

  it('TECH-029 Web Story', () => {
    expect(evaluate(page()).by('TECH-029').status).toBe('not_applicable');
    const full = '<amp-story publisher-logo-src="/l.png" poster-portrait-src="/p.jpg" title="T" publisher="P"></amp-story>';
    expect(evaluate(page({ body: full })).by('TECH-029').status).toBe('passed');
    const missing = evaluate(page({ body: '<amp-story title="T" publisher="P"></amp-story>' })).by('TECH-029');
    expect(missing.status).toBe('failed');
    expect(missing.reason).toMatch(/publisher-logo-src/);
  });

  it('ONP-013 Discover large image preview', () => {
    const article = { '@context': 'https://schema.org', '@type': 'Article', headline: 'x', image: 'https://example.test/i.jpg' };
    expect(evaluate(page()).by('ONP-013').status).toBe('not_applicable');
    expect(evaluate(page({ head: ld(article) })).by('ONP-013').status).toBe('warning');
    expect(evaluate(page({ head: ld(article) + '<meta name="robots" content="max-image-preview:large">' })).by('ONP-013').status).toBe('passed');
    expect(evaluate(page({ head: ld(article) + '<meta name="robots" content="max-image-preview:standard">' })).by('ONP-013').reason).toMatch(/standard/);
    expect(evaluate(page({ head: ld(article) + '<meta name="robots" content="max-image-preview:large">' })).by('ONP-013').severity).toBe('informational');
  });
});

describe('sitemap contents (TECH-030, TECH-031)', () => {
  const urlset = (entries: string) => `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;
  const analysis = (xml: string, over: Partial<ReturnType<typeof analyzeSitemapXml>> = {}) => {
    const { childSitemaps: _c, ...a } = analyzeSitemapXml(xml, { host: 'example.test', pageUrls: ['https://example.test/blog/seo-guide'], bytes: xml.length });
    return { found: true, url: 'https://example.test/sitemap.xml', checked: [], analysis: { ...a, ...over } };
  };
  const run = (sitemap: ReturnType<typeof analysis> | { found: false; url: null; checked: string[] }, id: string) => evaluate(page(), { sitemap } as never).by(id);

  it('analyzes a plain sitemap and finds the page', () => {
    const a = analyzeSitemapXml(urlset('<url><loc>https://example.test/blog/seo-guide</loc></url><url><loc>https://example.test/b</loc></url>'), { host: 'example.test', pageUrls: ['https://example.test/blog/seo-guide/'], bytes: 100 });
    expect(a.urlCount).toBe(2);
    expect(a.listsPage).toBe(true);
    expect(a.relativeUrls).toBe(0);
  });

  it('TECH-030 passes a clean sitemap and is not applicable without one', () => {
    expect(run({ found: false, url: null, checked: [] }, 'TECH-030').status).toBe('not_applicable');
    expect(run(analysis(urlset('<url><loc>https://example.test/a</loc></url>')), 'TECH-030').status).toBe('passed');
  });

  it('TECH-030 fails relative URLs, over 50,000 URLs, a non-UTF-8 encoding and incomplete video entries', () => {
    expect(run(analysis(urlset('<url><loc>/relative</loc></url>')), 'TECH-030').status).toBe('failed');
    expect(run(analysis(urlset('<url><loc>https://example.test/a</loc></url>'), { urlCount: 50001 }), 'TECH-030').status).toBe('failed');
    expect(run(analysis('<?xml version="1.0" encoding="ISO-8859-1"?><urlset><url><loc>https://example.test/a</loc></url></urlset>'), 'TECH-030').status).toBe('failed');
    const video = '<url><loc>https://example.test/v</loc><video:video><video:title>T</video:title></video:video></url>';
    const r = run(analysis(urlset(video)), 'TECH-030');
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/video:thumbnail_loc/);
    const okVideo = '<url><loc>https://example.test/v</loc><video:video><video:thumbnail_loc>https://example.test/t.jpg</video:thumbnail_loc><video:title>T</video:title><video:description>D</video:description><video:content_loc>https://example.test/v.mp4</video:content_loc></video:video></url>';
    expect(run(analysis(urlset(okVideo)), 'TECH-030').status).toBe('passed');
  });

  it('TECH-030 does not pass a sitemap index whose child sitemaps cannot be fetched', () => {
    const index = '<sitemapindex><sitemap><loc>https://example.test/s1.xml</loc></sitemap></sitemapindex>';
    const r = run(analysis(index, { childProblems: [{ url: 'https://example.test/s1.xml', status: 500 }] }), 'TECH-030');
    expect(r.status).toBe('warning');
    expect(r.reason).toMatch(/HTTP 500/);
  });

  it('TECH-030 warns about URLs on another host', () => {
    expect(run(analysis(urlset('<url><loc>https://other.example.org/a</loc></url>')), 'TECH-030').status).toBe('warning');
  });

  it('TECH-031 reports whether the page is listed, and is not verifiable when only part of the sitemap was read', () => {
    expect(run(analysis(urlset('<url><loc>https://example.test/blog/seo-guide</loc></url>')), 'TECH-031').status).toBe('passed');
    expect(run(analysis(urlset('<url><loc>https://example.test/other</loc></url>')), 'TECH-031').status).toBe('warning');
    expect(run(analysis(urlset('<url><loc>https://example.test/other</loc></url>'), { truncated: true }), 'TECH-031').status).toBe('not_verifiable');
    const index = '<sitemapindex><sitemap><loc>https://example.test/s1.xml</loc></sitemap><sitemap><loc>https://example.test/s2.xml</loc></sitemap></sitemapindex>';
    expect(run(analysis(index, { childrenRead: 1 }), 'TECH-031').status).toBe('not_verifiable');
  });
});

describe('structured data context', () => {
  const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
  it('does not hold a Question inside an FAQPage to the Quiz/Q&A requirements', () => {
    const faq = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'What is SEO?', acceptedAnswer: { '@type': 'Answer', text: 'Search engine optimization.' } }] };
    expect(evaluate(page({ head: ld(faq) })).by('SD-004').status).not.toBe('failed');
  });
  it('ignores beta-only definitions such as Speakable for a plain WebPage', () => {
    expect(evaluate(page({ head: ld({ '@context': 'https://schema.org', '@type': 'WebPage', name: 'Home' }) })).by('SD-004').status).not.toBe('failed');
  });
});

describe('mobile and desktop parity (TECH-032)', () => {
  const ev = (differences: import('../../../src/modules/seo-auditor/types').MobileParityDifference[], status: 'compared' | 'unavailable' = 'compared') => ({ status, mobileUserAgent: 'm', desktopStatus: 200, mobileStatus: 200, mobileFinalUrl: null, separateMobileUrl: null, comparedWords: true, differences });
  const run = (m: ReturnType<typeof ev> | null) => evaluate(page(), { mobileParity: m }).by('TECH-032');

  it('is not verifiable when the page was not fetched as a smartphone', () => {
    expect(run(null).status).toBe('not_verifiable');
    expect(run(ev([], 'unavailable')).status).toBe('not_verifiable');
  });
  it('passes when the versions match, warns on differences, and fails when mobile is noindexed', () => {
    expect(run(ev([])).status).toBe('passed');
    const w = run(ev([{ field: 'title', label: 'Title', desktop: 'A', mobile: 'B', severity: 'notable' }]));
    expect(w.status).toBe('warning');
    expect(w.reason).toMatch(/mobile version/);
    expect(run(ev([{ field: 'noindex', label: 'noindex directive', desktop: 'indexable', mobile: 'noindex', severity: 'critical' }])).status).toBe('failed');
  });
});

describe('compareVersions', () => {
  const body = (title: string, words: number, extra = '') => `<html><head><title>${title}</title><meta name="description" content="d">${extra}</head><body><main><h1>Head</h1><p>${'word '.repeat(words)}</p></main></body></html>`;
  it('finds no difference between identical pages', async () => {
    const { compareVersions } = await import('../../../src/modules/seo-auditor/scanner/mobileParity');
    expect(compareVersions(body('T', 120), body('T', 120), 'https://example.test/').differences).toEqual([]);
  });
  it('reports a different title, much less text and a mobile-only noindex', async () => {
    const { compareVersions } = await import('../../../src/modules/seo-auditor/scanner/mobileParity');
    const r = compareVersions(body('Desktop title', 200), body('Mobile title', 60, '<meta name="robots" content="noindex">'), 'https://example.test/');
    const fields = r.differences.map((d) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['noindex', 'title', 'content']));
    expect(r.differences.find((d) => d.field === 'noindex')!.severity).toBe('critical');
  });
  it('does not compare word counts for an app shell', async () => {
    const { compareVersions } = await import('../../../src/modules/seo-auditor/scanner/mobileParity');
    expect(compareVersions(body('T', 3), body('T', 0), 'https://example.test/').comparedWords).toBe(false);
  });
});
