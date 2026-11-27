import { describe, expect, it } from 'vitest';
import { parseRobots } from '../../../src/modules/seo-auditor/evaluators/context';
import { articleHtml, evaluate, score } from '../../auditor-helpers';

describe('a healthy article page', () => {
  const { by, results } = evaluate(articleHtml(), {}, { contentType: 'blog_article' });
  it('passes the core technical and on-page checks', () => {
    for (const id of ['TECH-001', 'TECH-003', 'TECH-004', 'TECH-005', 'TECH-006', 'TECH-007', 'TECH-008', 'TECH-010', 'ONP-001', 'ONP-002', 'ONP-005', 'ONP-007', 'AIO-001'])
      expect(by(id).status, `${id}: ${by(id).reason}`).toBe('passed');
  });
  it('finds author and date for article content and links', () => {
    expect(by('CQ-004').status).toBe('passed');
    expect(by('CQ-005').status).toBe('passed');
    expect(by('CQ-006').status).toBe('passed');
    expect(by('LNK-001').status).toBe('passed');
    expect(by('ONP-009').status).toBe('passed');
  });
  it('every rule result carries an official source and a status from the allowed set', () => {
    for (const r of results) {
      expect(['passed', 'failed', 'warning', 'not_applicable', 'not_verifiable']).toContain(r.status);
      expect(r.source.url).toMatch(/^https:\/\/developers\.google\.com\/(search|crawling)\//);
      expect(r.reason.length).toBeGreaterThan(5);
    }
  });
  it('never marks an unverifiable check as passed', () => {
    for (const id of ['CQ-007', 'CQ-008', 'CQ-009', 'CQ-011', 'CQ-012', 'SPM-004', 'SPM-005', 'AIO-006', 'TECH-012']) expect(by(id).status, id).toBe('not_verifiable');
  });
});

describe('indexing and crawling', () => {
  it('flags noindex in the robots meta tag', () => {
    const { by } = evaluate(articleHtml({ head: '<meta name="robots" content="noindex, follow">' }));
    expect(by('TECH-003').status).toBe('failed');
    expect(by('TECH-003').severity).toBe('critical');
  });
  it('flags noindex from an X-Robots-Tag header, but ignores another crawler\'s directive', () => {
    expect(evaluate(articleHtml(), { xRobotsTag: 'noindex' }).by('TECH-003').status).toBe('failed');
    expect(evaluate(articleHtml(), { xRobotsTag: 'bingbot: noindex' }).by('TECH-003').status).toBe('passed');
    expect(evaluate(articleHtml(), { xRobotsTag: 'googlebot: noindex' }).by('TECH-003').status).toBe('failed');
  });
  it('treats an expired unavailable_after as not indexable', () => {
    expect(parseRobots([{ source: 'h', value: 'unavailable_after: 2001-01-01' }]).expired).toBe(true);
    expect(parseRobots([{ source: 'h', value: 'unavailable_after: 2999-01-01' }]).noindex).toBe(false);
    expect(parseRobots([{ source: 'h', value: 'unavailable_after: Sat, 25 Jun 2001 15:00:00 GMT, nosnippet' }])).toMatchObject({ expired: true, nosnippet: true });
  });
  it('reports a robots.txt block as failed, a missing robots.txt as fine, and an unreachable one as not verifiable', () => {
    expect(evaluate(articleHtml(), { robotsTxt: { status: 'ok', allowedForGooglebot: false } }).by('TECH-004').status).toBe('failed');
    expect(evaluate(articleHtml(), { robotsTxt: { status: 'not_found', allowedForGooglebot: true } }).by('TECH-004').status).toBe('passed');
    const nv = evaluate(articleHtml(), { robotsTxt: { status: 'server_error', httpStatus: 503, allowedForGooglebot: null, error: 'HTTP 503' } }).by('TECH-004');
    expect(nv.status).toBe('not_verifiable');
    expect(nv.unverifiableKind).toBe('data_unavailable');
  });
  it('caps the SEO and AIO scores when the page is blocked', async () => {
    const { score } = await import('../../auditor-helpers');
    const { results } = evaluate(articleHtml({ head: '<meta name="robots" content="noindex">' }));
    const s = score(results);
    expect(s.overall.score).toBeLessThanOrEqual(40);
    expect(s.overall.capsApplied.map((c) => c.ruleId)).toContain('TECH-003');
    expect(s.aio.score).toBeLessThanOrEqual(30);
  });
});

describe('HTTP status, redirects and blocked scanners', () => {
  it('fails a 404 and treats a 403 as not verifiable (the scanner may be blocked, Googlebot may not)', () => {
    expect(evaluate(articleHtml(), { status: 404 }).by('TECH-001').status).toBe('failed');
    const blocked = evaluate(articleHtml(), { status: 403, accessBlocked: true });
    expect(blocked.by('TECH-001').status).toBe('not_verifiable');
    expect(blocked.by('ONP-001').status).toBe('not_verifiable'); // content could not be read
    expect(blocked.by('TECH-004').status).toBe('passed'); // robots.txt can still be judged
  });
  it('grades redirect chains and notes client-side redirects', () => {
    const hop = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `https://a.test/${i}`, status: 301, location: `https://a.test/${i + 1}` }));
    expect(evaluate(articleHtml(), { redirectChain: hop(1) }).by('TECH-002').status).toBe('passed');
    expect(evaluate(articleHtml(), { redirectChain: hop(3) }).by('TECH-002').status).toBe('warning');
    expect(evaluate(articleHtml(), { redirectChain: hop(10) }).by('TECH-002').status).toBe('failed');
    const js = evaluate(articleHtml(), { renderedWithBrowser: true, clientSideRedirectTo: 'https://example.test/' }).by('TECH-002');
    expect(js.status).toBe('failed');
    expect(js.reason).toMatch(/JavaScript/);
  });
  it('fails an empty app shell with no title of its own, only warns when the title is already in the HTML, and is not verifiable when it could not be rendered', () => {
    const bareShell = '<html><head></head><body><div id="root"></div></body></html>';
    const rendered = evaluate(articleHtml(), { jsDependent: true, renderedWithBrowser: true, rawMainWords: 0, rawHtml: bareShell }).by('TECH-010');
    expect(rendered.status).toBe('failed');
    const titled = evaluate(articleHtml(), { jsDependent: true, renderedWithBrowser: true, rawMainWords: 0, rawHtml: articleHtml().replace(/<h1>[\s\S]*<\/article>/, '') }).by('TECH-010');
    expect(titled.status).toBe('warning');
    expect(titled.reason).toMatch(/risk/);
    expect(evaluate(articleHtml(), { jsDependent: true, renderedWithBrowser: true, rawMainWords: 80 }).by('TECH-010').status).toBe('warning');
    const unrendered = evaluate('<html><head><title>x</title></head><body><div id="root"></div></body></html>', { jsDependent: true, renderedWithBrowser: false, rawMainWords: 0 });
    expect(unrendered.by('TECH-010').status).toBe('not_verifiable');
    expect(unrendered.by('AIO-002').status).toBe('not_verifiable');
  });
});

describe('canonical handling', () => {
  it('warns (does not fail) when the canonical is missing', () => {
    const { by } = evaluate(articleHtml().replace(/<link rel="canonical"[^>]*>/, ''));
    expect(by('TECH-006').status).toBe('warning');
    expect(by('TECH-007').status).toBe('not_applicable');
    expect(by('TECH-008').status).toBe('not_applicable');
  });
  it('fails a canonical with a fragment or conflicting canonicals; warns when it points elsewhere', () => {
    expect(evaluate(articleHtml().replace('seo-guide">', 'seo-guide#top">')).by('TECH-007').status).toBe('failed');
    expect(evaluate(articleHtml({ head: '<link rel="canonical" href="https://example.test/other">' })).by('TECH-007').status).toBe('failed');
    const elsewhere = evaluate(articleHtml().replace('https://example.test/blog/seo-guide">', 'https://example.test/blog/main-guide">')).by('TECH-008');
    expect(elsewhere.status).toBe('warning');
  });
});

describe('titles, descriptions and headings (without enforcing SEO myths)', () => {
  it('fails a missing title and warns on generic, very short and over-long titles', () => {
    expect(evaluate(articleHtml().replace(/<title>[^<]*<\/title>/, '')).by('ONP-001').status).toBe('failed');
    expect(evaluate(articleHtml({ title: 'Home' })).by('ONP-002').status).toBe('warning');
    expect(evaluate(articleHtml({ title: 'Astro Kundli' })).by('ONP-002').status).toBe('warning');
    expect(evaluate(articleHtml({ title: 'Technical SEO audit guide '.repeat(6) })).by('ONP-002').status).toBe('warning');
    expect(evaluate(articleHtml({ title: 'Free Kundli, Horoscope & AI Astrology App for Everyone' })).by('ONP-002').status).toBe('passed');
  });
  it('flags a title that repeats a word', () => {
    expect(evaluate(articleHtml({ title: 'Cheap flights cheap hotels cheap deals cheap travel' })).by('ONP-003').status).toBe('warning');
  });
  it('treats a missing meta description as a warning, not a failure, and checks a poor one', () => {
    const none = evaluate(articleHtml().replace(/<meta name="description"[^>]*>/, ''));
    expect(none.by('ONP-005').status).toBe('warning');
    expect(none.by('ONP-006').status).toBe('not_applicable');
    expect(evaluate(articleHtml().replace(/(<meta name="description" content=")[^"]*/, '$1Short')).by('ONP-006').status).toBe('warning');
  });
  it('does NOT penalise multiple H1 elements or out-of-order headings', () => {
    const multi = evaluate(articleHtml({ body: '<h1>Another main heading</h1><h4>Skipped levels</h4><p>text</p>' }));
    expect(multi.by('ONP-007').status).toBe('passed');
    expect(multi.by('ONP-007').reason).toMatch(/not a problem|does not require/i);
    expect(multi.by('ONP-008').status).toBe('passed');
  });
  it('warns when there is no H1 and when a long page has no subheadings', () => {
    expect(evaluate(articleHtml().replace(/<h1>.*?<\/h1>/, '')).by('ONP-007').status).toBe('warning');
    const long = `<html lang="en"><head><title>A very long page without any sections at all in it</title></head><body><main>${Array.from({ length: 12 }, (_, i) => `<p>${'filler '.repeat(70)} ${i}</p>`).join('')}</main></body></html>`;
    expect(evaluate(long).by('ONP-008').status).toBe('warning');
  });
});

describe('images and links', () => {
  it('accepts empty alt (decorative), flags missing alt attributes, ignores tracking pixels', () => {
    const good = evaluate(articleHtml({ body: '<img src="/d.png" alt="" width="300" height="200"><img src="https://t.test/pixel.gif" width="1" height="1">' }));
    expect(good.by('ONP-009').status).toBe('passed');
    const bad = evaluate(articleHtml({ body: '<img src="/1.jpg" width="300" height="200"><img src="/2.jpg" width="300" height="200"><img src="/3.jpg" width="300" height="200">' }));
    expect(['warning', 'failed']).toContain(bad.by('ONP-009').status);
    expect(bad.by('ONP-009').reason).toMatch(/3 of 4/);
    expect(bad.by('ONP-009').status).toBe('failed');
  });
  it('flags images that have no usable URL in the HTML, whatever custom attribute holds the address (ESPN data-default-src case)', () => {
    for (const attr of ['data-src', 'data-lazy-src', 'data-default-src', 'data-whatever']) {
      const r = evaluate(articleHtml({ body: `<img ${attr}="/lazy.jpg" alt="x" width="300" height="200">` }));
      expect(r.by('TECH-015').status, attr).toBe('warning');
    }
    // fine: real src, srcset, picture source, or a noscript fallback
    for (const ok of ['<img src="/a.jpg" alt="x">', '<img srcset="/a.jpg 1x" alt="x">', '<picture><source srcset="/a.webp"><img alt="x"></picture>', '<noscript><img alt="x"></noscript>']) {
      expect(evaluate(articleHtml({ body: ok })).by('TECH-015').status, ok).toBe('passed');
    }
  });
  it('checks crawlable links and anchor text', () => {
    const r = evaluate(articleHtml({ body: '<a href="#">menu</a><a href="javascript:void(0)">go</a><a href="">x</a><a href="/a">click here</a><a href="/b">click here</a><a href="/c">click here</a>' }));
    expect(['warning', 'failed']).toContain(r.by('LNK-003').status);
    expect(r.by('LNK-002').status).toBe('warning');
  });
  it('handles link-check results: broken vs blocked vs not checked', () => {
    const lc = (checked: any[], extra: any = {}) => evaluate(articleHtml(), {}, { options: { aiAssist: false, linkCheck: true, pageSpeed: false } }) && evaluate(articleHtml(), { linkCheck: { enabled: true, checked, notChecked: 0, uniqueDestinations: checked.length, ...extra } }, {});
    expect(lc([{ url: 'https://a.test/1', kind: 'internal', status: 200, verdict: 'ok' }]).by('LNK-004').status).toBe('passed');
    expect(lc([{ url: 'https://a.test/1', kind: 'internal', status: 404, verdict: 'broken' }, { url: 'https://a.test/2', kind: 'internal', status: 200, verdict: 'ok' }]).by('LNK-004').status).toBe('failed');
    const blocked = lc([{ url: 'https://a.test/1', kind: 'external', status: 403, verdict: 'unverified' }]).by('LNK-004');
    expect(blocked.status).toBe('not_verifiable');
    expect(evaluate(articleHtml()).by('LNK-004').status).toBe('not_verifiable'); // disabled
  });
});

describe('structured data', () => {
  const ld = (o: unknown) => `<script type="application/ld+json">${typeof o === 'string' ? o : JSON.stringify(o)}</script>`;
  it('is not penalised when absent: informational only, other checks not applicable', () => {
    const r = evaluate(articleHtml());
    expect(r.by('SD-001').severity).toBe('informational');
    for (const id of ['SD-002', 'SD-003', 'SD-004', 'SD-005', 'SD-006', 'SD-007']) expect(r.by(id).status, id).toBe('not_applicable');
  });
  it('fails invalid JSON-LD syntax', () => {
    expect(evaluate(articleHtml({ head: ld('{"@context": "https://schema.org", "@type": "Article",') })).by('SD-002').status).toBe('failed');
  });
  it('checks required properties only for documented types', () => {
    const missing = evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1 }, { '@type': 'ListItem', position: 2, name: 'Guide' }] }) }));
    expect(missing.by('SD-004').status).toBe('failed');
    const ok = evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: 'https://example.test/' }, { '@type': 'ListItem', position: 2, name: 'Guide' }] }) }));
    expect(ok.by('SD-004').status).toBe('passed');
    expect(evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Product', name: 'Shoe' }) })).by('SD-004').status).toBe('failed');
    expect(evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'LocalBusiness', name: 'Cafe' }) })).by('SD-004').status).toBe('failed');
    // Recipe is documented by Google (name + image required), so it is now checked from Google's table rather than skipped
    const recipe = evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Recipe', name: 'Soup' }) })).by('SD-004');
    expect(recipe.status).toBe('failed');
    expect(recipe.reason).toContain('image');
    expect(evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Recipe', name: 'Soup', image: 'https://example.test/s.jpg' }) })).by('SD-004').status).toBe('passed');
    // a Product needs name plus one of review / aggregateRating / offers (Google's product-snippet table)
    expect(evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Product', name: 'Shoe', offers: { '@type': 'Offer', price: '10', priceCurrency: 'USD' } }) })).by('SD-004').status).toBe('passed');
    // a type Google has no property table for is reported as not checked, never as a pass
    expect(evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Thing', name: 'x' }) })).by('SD-004').status).toBe('not_applicable');
  });
  it('notes (but does not penalise) missing recommended Article properties, and warns on markup not visible on the page', () => {
    const art = evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Article', headline: 'Technical SEO audits for small websites' }) }));
    expect(art.by('SD-005').status).toBe('passed');
    expect(art.by('SD-005').reason).toMatch(/optional/);
    expect(art.by('SD-006').status).toBe('passed');
    const hidden = evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Article', headline: 'Ten secret mortgage rates revealed by bankers' }) }));
    expect(hidden.by('SD-006').status).toBe('warning');
  });
  it('never claims rich-result eligibility: always needs manual verification', () => {
    const r = evaluate(articleHtml({ head: ld({ '@context': 'https://schema.org', '@type': 'Article', headline: 'x' }) }));
    expect(r.by('SD-007').status).toBe('not_verifiable');
    expect(r.by('SD-007').reason).toMatch(/does not guarantee|cannot be determined/);
  });
});

describe('search intent needs a keyword', () => {
  it('is not applicable (and not scored) without a target keyword', () => {
    const r = evaluate(articleHtml());
    for (const id of ['SI-001', 'SI-002', 'SI-003', 'SI-004']) expect(r.by(id).status, id).toBe('not_applicable');
  });
  it('matches keyword terms in title, heading and content, accepting plural forms', () => {
    const r = evaluate(articleHtml(), {}, { targetKeyword: 'technical SEO audit' });
    expect(r.by('SI-001').status).toBe('passed');
    expect(r.by('SI-002').status).toBe('passed');
    expect(r.by('SI-003').status).toBe('passed');
    const off = evaluate(articleHtml(), {}, { targetKeyword: 'organic dog food' });
    expect(off.by('SI-001').status).toBe('warning');
    expect(off.by('SI-003').status).toBe('failed');
    expect(off.by('SI-004').status).toBe('not_verifiable'); // AI not requested
  });
});

describe('content checks', () => {
  it('does not require author/date/sources for non-article pages', () => {
    const r = evaluate(articleHtml(), {}, { contentType: 'landing_page' });
    for (const id of ['CQ-004', 'CQ-005', 'CQ-006']) expect(r.by(id).status).toBe('not_applicable');
  });
  it('warns when an article has no author or date', () => {
    const r = evaluate(articleHtml().replace(/<meta name="author"[^>]*>/, '').replace(/<meta property="article:published_time"[^>]*>/, ''), {}, { contentType: 'blog_article' });
    expect(r.by('CQ-004').status).toBe('warning');
    expect(r.by('CQ-005').status).toBe('warning');
  });
  it('never penalises length itself, and only fails near-empty content', () => {
    const tiny = evaluate('<html><head><title>Tiny page about something specific</title></head><body><p>Just a few words here.</p></body></html>');
    expect(tiny.by('CQ-001').status).toBe('failed');
    expect(evaluate(articleHtml()).by('CQ-001').status).toBe('passed');
  });
  it('flags repeated paragraphs and walls of text', () => {
    const dup = '<p>This identical boilerplate paragraph is repeated again and again on the page.</p>'.repeat(3);
    expect(evaluate(articleHtml({ body: dup })).by('CQ-003').status).toBe('warning');
    expect(evaluate(articleHtml({ body: `<p>${'long '.repeat(300)}</p>` })).by('CQ-002').status).toBe('warning');
  });
});

describe('AIO readiness and spam', () => {
  it('requires snippet eligibility: nosnippet fails; data-nosnippet only matters in proportion to the content it covers', () => {
    expect(evaluate(articleHtml({ head: '<meta name="robots" content="nosnippet">' })).by('AIO-001').status).toBe('failed');
    expect(evaluate(articleHtml({ head: '<meta name="robots" content="max-snippet:0">' })).by('AIO-001').status).toBe('failed');
    // Google: data-nosnippet only keeps that text out of snippets; the page stays eligible
    const small = evaluate(articleHtml({ body: '<p data-nosnippet>private note for members only today</p>' })).by('AIO-001');
    expect(small.status).toBe('passed');
    expect(small.reason).toMatch(/stays eligible/);
    const medium = evaluate(articleHtml({ body: `<div data-nosnippet>${'excluded '.repeat(40)}</div>` })).by('AIO-001');
    expect(medium.status).toBe('warning');
    const most = evaluate(`<html lang="en"><head><title>A long page entirely excluded from snippets</title></head><body><main><div data-nosnippet>${'secret '.repeat(200)}</div></main></body></html>`).by('AIO-001');
    expect(most.status).toBe('failed');
  });
  it('does not require llms.txt, FAQs, special schema or a word count', () => {
    const r = evaluate(articleHtml());
    expect(r.results.some((x) => /llms|faq|chunk/i.test(x.ruleName))).toBe(false);
  });
  it('detects keyword stuffing only when extreme, and hidden text only with substantial content', () => {
    const stuffed = `<p>${'cheap flights '.repeat(80)} and some other words here to pad.</p>`;
    expect(['warning', 'failed']).toContain(evaluate(articleHtml({ body: stuffed })).by('SPM-001').status);
    expect(evaluate(articleHtml()).by('SPM-001').status).toBe('passed');
    const hidden = `<div style="display:none">${'buy cheap pills online now '.repeat(10)}</div>`;
    expect(evaluate(articleHtml({ body: hidden })).by('SPM-002').status).toBe('warning');
    expect(evaluate(articleHtml({ body: '<div class="tab-panel" style="display:none">Tab content that is long enough to matter for the test case at hand today ok yes sure.</div>' })).by('SPM-002').status).toBe('passed');
  });
  it('flags an immediate cross-site meta refresh', () => {
    const r = evaluate(articleHtml({ head: '<meta http-equiv="refresh" content="0;url=https://other.example.net/">' }));
    expect(r.by('SPM-003').status).toBe('warning');
  });
});

describe('Core Web Vitals use field data, never invented values', () => {
  it('is not verifiable without PageSpeed data and with lab-only data', () => {
    expect(evaluate(articleHtml()).by('TECH-012').status).toBe('not_verifiable');
    const labOnly = evaluate(articleHtml(), { pageSpeed: { available: true, strategy: 'mobile', field: { available: false }, lab: { performanceScore: 0.4, lcpMs: 5000 } } }).by('TECH-012');
    expect(labOnly.status).toBe('not_verifiable');
    expect(labOnly.reason).toMatch(/simulation/);
  });
  it('applies Google\'s thresholds to field data', () => {
    const f = (field: any) => evaluate(articleHtml(), { pageSpeed: { available: true, strategy: 'mobile', field: { available: true, ...field } } }).by('TECH-012').status;
    expect(f({ lcpMs: 2400, inpMs: 150, cls: 0.05 })).toBe('passed');
    expect(f({ lcpMs: 3000, inpMs: 150, cls: 0.05 })).toBe('warning');
    expect(f({ lcpMs: 5000, inpMs: 150, cls: 0.05 })).toBe('failed');
    expect(f({ lcpMs: 2000, inpMs: 200, cls: 0.05 })).toBe('warning'); // INP must be LESS than 200
    expect(f({ lcpMs: 2000, inpMs: 100, cls: 0.1 })).toBe('warning'); // CLS must be LESS than 0.1
  });
});

// ---------------------------------------------------------------------------------------------- regressions found by testing real sites
import { assessJsDependence } from '../../../src/modules/seo-auditor/scanner/pageScanner';
import { registrableDomain } from '../../../src/modules/seo-auditor/evaluators/context';
import { evaluateRules } from '../../../src/modules/seo-auditor/evaluators/engine';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import { baseInput } from '../../auditor-helpers';

describe('regressions from the real-site validation', () => {
  it('a short page with scripts is NOT JavaScript-dependent when rendering adds nothing (GitHub login case)', () => {
    const raw = { reasons: ['js_dependent', 'low_text'], mainWords: 26 };
    expect(assessJsDependence(raw, 27, true, false)).toBe(false);
    expect(assessJsDependence(raw, 40, true, false)).toBe(false); // +14 words, not enough
    expect(assessJsDependence({ reasons: ['empty_body'], mainWords: 0 }, 280, true, false)).toBe(true); // React shell
    expect(assessJsDependence({ reasons: [], mainWords: 400 }, 400, false, false)).toBe(false);
    expect(assessJsDependence({ reasons: ['js_dependent', 'low_text'], mainWords: 8 }, 8, false, false)).toBe(true); // no browser: an almost-empty shell
    expect(assessJsDependence({ reasons: ['js_dependent', 'low_text'], mainWords: 58 }, 58, false, false)).toBe(false); // short page with analytics scripts (Berkshire)
    expect(assessJsDependence(raw, 0, false, true)).toBe(false); // non-HTML
    expect(assessJsDependence(null, 100, true, false)).toBe(false);
  });

  it('registrable domains: m.wikipedia.org and wikipedia.org are the same site; example.co.uk handled', () => {
    expect(registrableDomain('en.m.wikipedia.org')).toBe('wikipedia.org');
    expect(registrableDomain('www.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('a.b.example.com')).toBe('example.com');
    expect(registrableDomain('127.0.0.1')).toBe('127.0.0.1');
  });

  it('SPM-003 does not call a same-site subdomain redirect a "different site"', () => {
    const { scan } = evaluate(articleHtml(), { url: 'https://en.wikipedia.org/wiki/X' });
    const kb = getKnowledgeBase();
    const spm3 = (requested: string) => {
      scan.requestedUrl = requested;
      return evaluateRules(kb, baseInput({ url: requested }), scan, null).results.find((x) => x.ruleId === 'SPM-003')!;
    };
    expect(spm3('https://en.m.wikipedia.org/wiki/X').status).toBe('passed');
    expect(spm3('https://wikipedia.org/wiki/X').status).toBe('passed');
    expect(spm3('https://other-example.net/x').status).toBe('warning');
  });

  it('LNK-003 tolerates a few placeholder links but flags a real share', () => {
    const many = Array.from({ length: 60 }, (_, i) => `<a href="/p${i}">page ${i}</a>`).join(' ');
    expect(evaluate(articleHtml({ body: `${many}<a href="#">menu</a><a href="#">more</a>` })).by('LNK-003').status).toBe('passed');
    const lots = Array.from({ length: 8 }, () => '<a href="#">x</a>').join('');
    expect(['warning', 'failed']).toContain(evaluate(articleHtml({ body: lots })).by('LNK-003').status);
  });

  it('AIO-004 measures running paragraph text only, not navigation and lists', () => {
    const nav = `<ul>${Array.from({ length: 200 }, (_, i) => `<li><a href="/n${i}">Navigation item ${i}</a></li>`).join('')}</ul>`;
    const r = evaluate(`<html lang="en"><head><title>A page that is mostly navigation links and little prose</title></head><body><main><h1>Directory</h1>${nav}<p>Short intro.</p></main></body></html>`);
    expect(r.by('AIO-004').status).toBe('not_applicable');
    expect(r.by('AIO-004').reason).toMatch(/running paragraph text/);
  });
});

import { detectBlock } from '../../../src/modules/seo-auditor/scanner/pageScanner';

describe('bot-protection pages and tiny evidence (found on Reddit and a PDF)', () => {
  it('recognises challenge pages and refused statuses as "could not be read", but not ordinary short pages', () => {
    expect(detectBlock(200, 'Reddit - Prove your humanity', 'https://www.reddit.com/?js_challenge=1', 39)).toMatch(/challenge page/);
    expect(detectBlock(403, 'Just a moment...', 'https://x.test/', 20)).toMatch(/HTTP 403/);
    expect(detectBlock(200, 'Attention Required! | Cloudflare', 'https://x.test/', 30)).toMatch(/challenge/);
    expect(detectBlock(200, 'Sign in to GitHub · GitHub', 'https://github.com/login', 27)).toBeNull();
    expect(detectBlock(200, 'Security Check Tools Review: the best scanners', 'https://x.test/a', 1800)).toBeNull(); // long real article
    expect(detectBlock(200, 'My page', 'https://x.test/captcha-guide', 600)).toBeNull();
  });

  it('judges nothing about a challenge page: content checks are not verifiable and no score is invented', () => {
    const r = evaluate(articleHtml({ title: 'Prove your humanity' }), { accessBlocked: true, status: 200 });
    expect(r.by('ONP-002').status).toBe('not_verifiable');
    expect(r.by('TECH-001').status).toBe('not_verifiable');
  });

  it('gives no score when too few checks applied (a PDF)', () => {
    const results = ['TECH-001', 'TECH-004', 'TECH-005'].map((id) => evaluate(articleHtml()).by(id));
    const s = score(results);
    expect(s.overall.score).toBeNull();
    expect(s.overall.note).toMatch(/at least 6/);
    expect(s.aio.score).toBeNull();
  });
});

describe('SPM-001 false positives found on real pages', () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `different${i % 40} wording${i % 31} filler${i % 37}`).join(' ');
  it('does not flag a page that repeats its own subject (web.dev "Web Vitals" case)', () => {
    const para = `<p>${Array.from({ length: 14 }, () => `Web Vitals measure the page. ${filler(10)}.`).join(' ')}</p>`;
    const html = `<html lang="en"><head><title>Web Vitals | Articles</title></head><body><main><h1>Web Vitals</h1>${para}</main></body></html>`;
    expect(evaluate(html).by('SPM-001').status).toBe('passed');
  });
  it('still flags repetition of a term that is NOT the page subject', () => {
    const para = `<p>${Array.from({ length: 30 }, () => `Buy cheap pills here today. ${filler(6)}.`).join(' ')}</p>`;
    const html = `<html lang="en"><head><title>Gardening advice for beginners</title></head><body><main><h1>Gardening advice</h1>${para}</main></body></html>`;
    expect(['warning', 'failed']).toContain(evaluate(html).by('SPM-001').status);
  });
  it('ignores repeated labels in lists (HN "30 points by" case): only paragraph text is judged', () => {
    const list = Array.from({ length: 40 }, (_, i) => `<tr><td><a href="/i${i}">Story ${i}</a></td><td>${i} points by someone 3 hours ago hide</td></tr>`).join('');
    const html = `<html lang="en"><head><title>News feed of stories</title></head><body><main><h1>News</h1><table>${list}</table></main></body></html>`;
    expect(evaluate(html).by('SPM-001').status).toBe('not_applicable');
  });
});

describe('regressions from T04 (martinfowler.com): visible dates and topic titles', () => {
  const noMeta = (html: string) => html.replace(/<meta property="article:published_time"[^>]*>/, '');
  it('finds dates in non-standard meta names, date elements, and near the top of the content', () => {
    const base = noMeta(articleHtml());
    expect(evaluate(base.replace('</head>', "<meta content = '2014-03-25' property = 'og:article:modified_time'></head>"), {}, { contentType: 'blog_article' }).by('CQ-005').status).toBe('passed');
    expect(evaluate(base.replace('<main>', "<main><p class = 'date'>25 March 2014</p>"), {}, { contentType: 'blog_article' }).by('CQ-005').status).toBe('passed');
    expect(evaluate(base.replace('<article>', '<article><p>Published on March 3, 2021 by the team.</p>'), {}, { contentType: 'blog_article' }).by('CQ-005').reason).toMatch(/visible/);
    expect(evaluate(base.replace('</head>', '<meta name="DC.date.issued" content="2019-07-01"></head>'), {}, { contentType: 'blog_article' }).by('CQ-005').status).toBe('passed');
  });
  it('does not treat a date buried deep in the body, or a bare year, as the article date', () => {
    const deep = noMeta(articleHtml({ body: `<p>${'words '.repeat(400)} In 2014 we shipped. On 12 May 2014 things changed.</p>` }));
    expect(evaluate(deep, {}, { contentType: 'blog_article' }).by('CQ-005').status).toBe('warning');
  });
  it('accepts a one-word title that is the page heading on a substantial page, but still flags a bare short title', () => {
    const page = (title: string, h1: string, words: number) => `<html lang="en"><head><title>${title}</title></head><body><main><h1>${h1}</h1><p>${'text '.repeat(words)}</p></main></body></html>`;
    expect(evaluate(page('Microservices', 'Microservices', 400)).by('ONP-002').status).toBe('passed');
    expect(evaluate(page('Microservices', 'A guide', 400)).by('ONP-002').status).toBe('warning');
    expect(evaluate(page('Microservices', 'Microservices', 30)).by('ONP-002').status).toBe('warning');
  });
});

describe('regressions from the final real-site sweep (GitHub, Mozilla, Google, astrokundli)', () => {
  it('LNK-003 does not hard-fail a tiny page with a few placeholder links (GitHub login: 3 of 9)', () => {
    const html = '<html lang="en"><head><title>Sign in to the service now</title></head><body><main><h1>Sign in</h1><p>Please sign in to continue to your account.</p><a href="/forgot">Forgot password</a><a href="/new">Create account</a><a href="/help">Help</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/contact">Contact</a><a href="#">Reload</a><a href="#">Reload</a><a href="#">Reload</a></main></body></html>';
    expect(evaluate(html).by('LNK-003').status).toBe('warning');
    const many = Array.from({ length: 12 }, () => '<a href="#">x</a>').join('') + Array.from({ length: 20 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
    expect(evaluate(articleHtml({ body: many })).by('LNK-003').status).toBe('failed');
  });

  it('TECH-008: a canonical that is the same page without URL parameters is not "a different page" (Mozilla)', () => {
    const html = articleHtml().replace('https://example.test/blog/seo-guide">', 'https://example.test/blog/seo-guide">');
    const r = evaluate(html, { url: 'https://example.test/blog/seo-guide?redirect_source=mozilla-org' });
    expect(r.by('TECH-008').status).toBe('passed');
    expect(r.by('TECH-008').reason).toMatch(/without its URL parameters/);
    expect(evaluate(html, { url: 'https://example.test/blog/other-page' }).by('TECH-008').status).toBe('warning');
  });

  it('SPM-001 never hard-fails repetition of the page\'s own subject or brand', () => {
    const filler = (n: number) => Array.from({ length: n }, (_, i) => `alpha${i % 50} beta${i % 43} gamma${i % 37}`).join(' ');
    const para = `<p>${Array.from({ length: 40 }, () => `Firefox keeps you safe. ${filler(6)}.`).join(' ')}</p>`;
    const r = evaluate(`<html lang="en"><head><title>Firefox browser</title></head><body><main><h1>Firefox</h1>${para}</main></body></html>`).by('SPM-001');
    expect(r.status).not.toBe('failed');
  });

  it('AIO-001 counts data-nosnippet only inside the main content, not in sidebars or footers (Google docs)', () => {
    const chrome = `<aside><div data-nosnippet>${'sidebar '.repeat(300)}</div></aside><footer><div data-nosnippet>${'footer '.repeat(300)}</div></footer>`;
    const html = articleHtml().replace('<main>', `${chrome}<main>`);
    expect(evaluate(html).by('AIO-001').status).toBe('passed');
  });

  it('CQ-005 recognises "Last updated <date>" wherever it appears (Google docs footer)', () => {
    const noDate = articleHtml().replace(/<meta property="article:published_time"[^>]*>/, '');
    const r = evaluate(noDate.replace('</article>', `<p>${'filler '.repeat(500)}</p><p>Last updated 2025-12-10 UTC.</p></article>`), {}, { contentType: 'guide' }).by('CQ-005');
    expect(r.status).toBe('passed');
    expect(r.reason).toMatch(/last updated/i);
  });

  it('SPM-002 does not flag hidden carousel slides (astrokundli zodiac cards)', () => {
    const slides = Array.from({ length: 12 }, (_, i) => `<div class="zodiac-card slide" style="display:none">Sign ${i} ${'insight text for this card '.repeat(5)}</div>`).join('');
    expect(evaluate(articleHtml({ body: slides })).by('SPM-002').status).toBe('passed');
  });

  it('SPM-002 does not flag scroll-reveal start states or flip cards (taxsmartcalculator, astrokundli)', () => {
    const text = 'How the product works for your business step by step guide '.repeat(6);
    const reveal = Array.from({ length: 4 }, () => `<div style="opacity: 0; transform: translateY(20px);">${text}</div>`).join('');
    const flip = `<div style="backface-visibility: hidden; transform: rotateY(180deg); opacity: 0; transition: opacity linear 0.3s;">${text}</div>`;
    expect(evaluate(articleHtml({ body: reveal + flip })).by('SPM-002').status).toBe('passed');
    // text that is only ever invisible is still flagged
    expect(evaluate(articleHtml({ body: `<div style="opacity: 0;">${text}</div>` })).by('SPM-002').status).toBe('warning');
  });
});

import { resolveHttpStatus } from '../../../src/modules/seo-auditor/scanner/pageScanner';

describe('refused plain request but readable in a browser (Glassdoor)', () => {
  it('judges the browser-rendered page when the plain request was refused, but never hides a real error', () => {
    expect(resolveHttpStatus(403, 200, true)).toBe(200); // browser got in: audit what it received
    expect(resolveHttpStatus(429, 200, true)).toBe(200);
    expect(resolveHttpStatus(403, 403, true)).toBe(403); // the browser was refused too: still blocked
    expect(resolveHttpStatus(404, 200, true)).toBe(404); // a real 404 is never overridden by a render
    expect(resolveHttpStatus(200, 200, false)).toBe(200);
    expect(resolveHttpStatus(403, 200, false)).toBe(403); // no render happened: keep the plain status
    expect(resolveHttpStatus(null, 200, true)).toBe(200);
  });

  it('TECH-001 passes with a note, not silently, when only a browser could read the page', () => {
    const r = evaluate(articleHtml(), { status: 200 });
    r.scan.plainRequestStatus = 403;
    const kb = getKnowledgeBase();
    const t1 = evaluateRules(kb, baseInput(), r.scan, null).results.find((x) => x.ruleId === 'TECH-001')!;
    expect(t1.status).toBe('passed');
    expect(t1.reason).toMatch(/plain HTTP request was refused \(HTTP 403\)/);
  });
});
