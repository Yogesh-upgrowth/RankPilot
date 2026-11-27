import { normalizeUrl } from '../../scraper/utils/url';
import type { Outcome } from '../types';
import { clip, fail, notApplicable, notVerifiable, pass, robotsFor, warn, type EvalContext } from './context';

type Ev = (ctx: EvalContext) => Outcome;

const SOFT_404 = /\b(404|not found|page (does not|doesn'?t|cannot|can'?t) (exist|be found)|no longer (available|exists?)|nothing (was )?found|couldn'?t find|could not find)\b/i;

export const technical: Record<string, Ev> = {
  'TECH-001': (c) => {
    const s = c.scan;
    const observed = { httpStatus: s.statusCode, requestedUrl: s.requestedUrl, httpFinalUrl: s.httpFinalUrl };
    if (s.accessBlocked) {
      return notVerifiable(`${s.blockReason ?? `The site answered our request with HTTP ${s.statusCode} (access refused)`}. Googlebot may be treated differently, so what Google sees cannot be determined from this response.`, 'data_unavailable', { observed, location: 'HTTP response', confidence: 0.9 });
    }
    if (s.statusCode >= 200 && s.statusCode < 300) {
      const refused = s.plainRequestStatus !== null && s.plainRequestStatus !== s.statusCode;
      return pass(refused ? `The page returned HTTP ${s.statusCode} to a browser, but a plain HTTP request was refused (HTTP ${s.plainRequestStatus}), so non-browser clients may be blocked.` : `The page returned HTTP ${s.statusCode}.`, { observed: { ...observed, plainRequestStatus: s.plainRequestStatus }, location: 'HTTP response', confidence: refused ? 0.8 : 0.99 });
    }
    if (s.statusCode >= 300 && s.statusCode < 400) return fail(`The request ended on a redirect status (HTTP ${s.statusCode}) with no usable destination.`, 'Make the URL return the final page directly or redirect to a working URL.', { observed, location: 'HTTP response', confidence: 0.95 });
    const kind = s.statusCode >= 500 ? 'a server error' : 'a client error';
    return fail(`The page returned HTTP ${s.statusCode} (${kind}). Google does not use the content of 4xx responses and cannot index a failing page.`, s.statusCode >= 500 ? 'Fix the server error so the page returns 200.' : 'Restore the page, or redirect the URL to the right page, or remove links to it.', { observed, location: 'HTTP response', confidence: 0.99 });
  },

  'TECH-002': (c) => {
    const s = c.scan;
    const hops = s.redirectChain.length;
    const chain = s.redirectChain.map((h) => `${h.status} ${clip(h.url, 80)} → ${clip(h.location ?? '', 80)}`);
    const observed = { redirectHops: hops, chain, clientSideRedirectTo: s.clientSideRedirectTo, requestedUrl: s.requestedUrl, httpFinalUrl: s.httpFinalUrl };
    if (hops >= c.th.redirectHopsFail!) return fail(`The URL needs ${hops} redirects, more than Googlebot's 10-hop limit.`, 'Shorten the chain so the first URL redirects once to the final URL.', { observed, location: 'HTTP redirect chain', confidence: 0.98 });
    if (s.clientSideRedirectTo) {
      return fail(
        `After JavaScript ran, this URL showed the page ${s.clientSideRedirectTo} instead of its own content (a client-side redirect). The server itself answered ${s.statusCode} for the submitted URL, so this URL has no content of its own for Google to index.`,
        'If this URL should have its own content, make the server return it. If it should redirect, use a server-side 301/308 redirect, which Google treats as a strong signal, instead of a JavaScript navigation.',
        { observed, location: 'Rendered page vs HTTP response', confidence: 0.85 },
      );
    }
    if (hops >= c.th.redirectHopsWarn!) return warn(`The URL goes through ${hops} redirects before reaching the final page.`, 'Link directly to the final URL and redirect old URLs straight to it in a single step.', { observed, location: 'HTTP redirect chain', confidence: 0.98 });
    return pass(hops === 0 ? 'The URL was served without redirects.' : `The URL reaches the final page in ${hops} redirect${hops > 1 ? 's' : ''}.`, { observed, location: 'HTTP redirect chain', confidence: 0.98 });
  },

  'TECH-003': (c) => {
    const r = robotsFor(c);
    const observed = { robotsMeta: c.scan.page.seo.robots.raw, xRobotsTag: c.scan.xRobotsTag, directivesApplied: r.applied };
    if (r.expired) return fail(`An unavailable_after date (${r.unavailableAfter?.toISOString().slice(0, 10)}) has passed, so the page is no longer eligible for Search.`, 'Remove or update unavailable_after if the page should remain in Search.', { observed, location: 'robots meta tag / X-Robots-Tag', confidence: 0.95 });
    if (r.noindex) return fail('A noindex (or none) directive tells Google not to show this page in Search results.', 'Remove the noindex directive if this page should appear in Search. If the exclusion is intentional, no change is needed.', { observed, location: 'robots meta tag / X-Robots-Tag', confidence: 0.98 });
    return pass('No noindex directive applies to Googlebot.', { observed, location: 'robots meta tag / X-Robots-Tag', confidence: 0.95 });
  },

  'TECH-004': (c) => {
    const rt = c.scan.robotsTxt;
    const observed = { robotsTxtUrl: rt.url, robotsTxtStatus: rt.status, httpStatus: rt.httpStatus, allowedForGooglebot: rt.allowedForGooglebot };
    if (rt.status === 'ok' && rt.allowedForGooglebot === false) return fail('robots.txt disallows Googlebot from crawling this URL.', 'Change the robots.txt rule if this page should be crawled. Note that robots.txt does not remove pages from Search; use noindex for that.', { observed, location: rt.url, confidence: 0.95 });
    if (rt.status === 'ok') return pass('robots.txt allows Googlebot to crawl this URL.', { observed, location: rt.url, confidence: 0.95 });
    if (rt.status === 'not_found') return pass(`No robots.txt exists (HTTP ${rt.httpStatus}), so crawling is not restricted.`, { observed, location: rt.url, confidence: 0.9 });
    return notVerifiable(`robots.txt could not be evaluated (${rt.error ?? rt.status}).`, 'data_unavailable', { observed, location: rt.url });
  },

  'TECH-005': (c) => {
    const https = new URL(c.scan.finalUrl).protocol === 'https:';
    const observed = { finalUrl: c.scan.finalUrl };
    return https
      ? pass('The page is served over HTTPS.', { observed, location: 'URL scheme', confidence: 0.99 })
      : fail('The page is served over plain HTTP.', 'Serve the page over HTTPS and redirect HTTP URLs to it.', { observed, location: 'URL scheme', confidence: 0.99 });
  },

  'TECH-006': (c) => {
    const canonical = c.scan.page.seo.canonical;
    if (canonical) return pass('A canonical URL is declared.', { observed: { canonical }, location: '<link rel="canonical">', confidence: 0.97 });
    return warn('No rel="canonical" link was found in the page HTML.', 'Consider adding a self-referential rel="canonical" pointing to this page\'s preferred URL. Google can still choose a canonical without one.', { observed: { canonical: null }, location: 'HTML head', confidence: 0.9 });
  },

  'TECH-007': (c) => {
    const hrefs = c.scan.extras.canonicalHrefs;
    const canonical = c.scan.page.seo.canonical;
    if (!hrefs.length) return notApplicable('No canonical is declared.');
    const observed = { canonicalHrefs: hrefs, resolved: canonical };
    const resolved = hrefs.map((h) => {
      try {
        return { href: h, url: new URL(h, c.scan.finalUrl) };
      } catch {
        return { href: h, url: null };
      }
    });
    if (resolved.some((r) => !r.url || !/^https?:$/.test(r.url.protocol))) return fail('The canonical URL is malformed or not an http(s) URL.', 'Use an absolute http(s) URL in rel="canonical".', { observed, location: '<link rel="canonical">', confidence: 0.95 });
    if (resolved.some((r) => r.url!.hash)) return fail('The canonical URL contains a fragment (#…). Google generally does not support fragments as canonicals.', 'Remove the fragment from the canonical URL.', { observed, location: '<link rel="canonical">', confidence: 0.95 });
    const distinct = new Set(resolved.map((r) => normalizeUrl(r.url!.toString())));
    if (distinct.size > 1) return fail(`The page declares ${distinct.size} different canonical URLs, which conflict.`, 'Declare a single canonical URL.', { observed, location: '<link rel="canonical">', confidence: 0.95 });
    const relative = hrefs.some((h) => !/^https?:\/\//i.test(h));
    if (relative) return warn('The canonical URL is relative. It resolves correctly here, but absolute URLs are less error-prone.', 'Use an absolute URL in rel="canonical".', { observed, location: '<link rel="canonical">', confidence: 0.9 });
    return pass('The canonical URL is a single, valid, absolute URL without a fragment.', { observed, location: '<link rel="canonical">', confidence: 0.95 });
  },

  'TECH-008': (c) => {
    const canonical = c.scan.page.seo.canonical;
    if (!canonical) return notApplicable('No canonical is declared.');
    const a = normalizeUrl(canonical);
    const b = normalizeUrl(c.scan.finalUrl);
    const observed = { canonical, pageUrl: c.scan.finalUrl };
    if (a && b && a === b) return pass('The canonical points to this page (self-referential).', { observed, location: '<link rel="canonical">', confidence: 0.95 });
    // Same page, parameters dropped (?redirect_source=..., ?ref=...): that is what a canonical is for, not a different page.
    const stripQuery = (u: string) => { const x = new URL(u); x.search = ''; x.hash = ''; return normalizeUrl(x.toString()); };
    if (stripQuery(canonical) === stripQuery(c.scan.finalUrl)) return pass('The canonical is this page without its URL parameters, which is the intended use of rel=canonical.', { observed, location: '<link rel="canonical">', confidence: 0.9 });
    const crossHost = new URL(canonical).hostname.replace(/^www\./, '') !== new URL(c.scan.finalUrl).hostname.replace(/^www\./, '');
    return warn(
      `The canonical points to a different URL${crossHost ? ' on another domain' : ''}: ${clip(canonical, 120)}. Google is told that page, not this one, is the preferred version.`,
      'Confirm this is intended (for example a tracking-parameter or duplicate variant). If this page should be indexed on its own, point its canonical to itself.',
      { observed, location: '<link rel="canonical">', confidence: 0.9 },
    );
  },

  'TECH-010': (c) => {
    const s = c.scan;
    const rawWords = s.rawFetch?.mainWords ?? null;
    const observed = { rawHtmlMainWords: rawWords, renderedMainWords: s.page.content.article.wordCount, renderedWithBrowser: s.renderedWithBrowser, rawQualityReasons: s.rawFetch?.reasons ?? null };
    if (!s.rawFetch) return notVerifiable('The plain HTML request failed, so raw HTML and rendered content cannot be compared.', 'data_unavailable', { observed });
    if (!s.jsDependent) return pass('The main content is present in the initial HTML; it does not depend on JavaScript.', { observed, location: 'Initial HTML response', confidence: 0.85 });
    if (!s.renderedWithBrowser) return notVerifiable('The initial HTML has no content (an app shell) and no browser rendering was available, so the content Google would see after rendering could not be examined.', 'data_unavailable', { observed, location: 'Initial HTML response' });
    if ((rawWords ?? 0) < c.th.emptyMainContentWords!) {
      // Google renders JavaScript, so an empty shell is a real risk but not a block by itself. It is a failure only when the raw HTML
      // also carries nothing page-specific (no title, description or canonical): then Google has nothing to go on until it renders.
      const injected = new Set((c.scan.docs.jsChangedMeta ?? []).filter((d) => d.raw === null && d.rendered !== null).map((d) => d.field));
      const rawHasIdentity = !!c.title && !injected.has('title'); // a title that exists after rendering and was not added by JavaScript
      if (rawHasIdentity) {
        return warn(
          `The initial HTML is an app shell (about ${rawWords ?? 0} words of main content) and the body only appears after JavaScript runs (${s.page.content.article.wordCount} words once rendered). The title is present in the initial HTML, and Google can render JavaScript, so this is a risk and not a block.`,
          'Server-side render or pre-render the page so its headings and body text are in the initial HTML. That is faster for Google to index and also works for crawlers that do not run JavaScript.',
          { observed: { ...observed, titleInInitialHtml: true }, location: 'Initial HTML vs rendered page', confidence: 0.85 },
        );
      }
      return fail(
        `The initial HTML is an empty app shell (about ${rawWords ?? 0} words of main content); all content only appears after JavaScript runs (${s.page.content.article.wordCount} words once rendered). Until Google renders the page it sees nothing to index.`,
        'Server-side render or pre-render this page so the initial HTML contains its title, description, canonical, headings and body text.',
        { observed, location: 'Initial HTML vs rendered page', confidence: 0.85 },
      );
    }
    return warn(
      `The initial HTML contained about ${rawWords ?? 0} words of main content; the content only appears after JavaScript runs (${s.page.content.article.wordCount} words once rendered).`,
      'Google can render JavaScript, but server-side rendering or pre-rendering is more robust and faster, and not all bots run JavaScript. Make sure the title, description and canonical are also present in the initial HTML where possible.',
      { observed, location: 'Initial HTML vs rendered page', confidence: 0.85 },
    );
  },

  'TECH-011': (c) => {
    const s = c.scan;
    if (s.statusCode >= 400) return notApplicable('The page already returns an error status, so it is not a soft 404.');
    const title = c.title ?? '';
    const h1 = c.h1s[0] ?? '';
    const looksMissing = SOFT_404.test(title) || SOFT_404.test(h1);
    const observed = { title: clip(title, 100), h1: clip(h1, 100), mainWords: c.mainWords };
    if (looksMissing && c.mainWords < 150) return warn('The page returns 200 but its title or main heading says the content was not found, and there is very little other content.', 'Return a real 404 (or 410) status for pages that do not exist, or redirect to a relevant page.', { observed, location: 'Title / H1 / main content', confidence: 0.7 });
    return pass('The page does not look like a soft 404.', { observed, location: 'Title / H1 / main content', confidence: 0.7 });
  },

  'TECH-012': (c) => {
    const ps = c.scan.pageSpeed;
    if (!ps.available) return notVerifiable(ps.reason ?? 'No Core Web Vitals measurement was available.', 'data_unavailable', { observed: null, location: 'PageSpeed Insights' });
    const f = ps.field;
    const lab = ps.lab ?? {};
    if (!f?.available) {
      return notVerifiable('Google has no real-user (field) data for this page, so Core Web Vitals cannot be judged. Lab values are a simulation and are shown only for reference.', 'data_unavailable', { observed: { lab }, location: 'PageSpeed Insights (lab)', details: { strategy: ps.strategy } });
    }
    const verdicts: string[] = [];
    let poor = 0;
    let needs = 0;
    /** Google: LCP "within 2.5 s"; INP "less than 200 ms"; CLS "less than 0.1". The 'poor' bands are Web Vitals conventions. */
    const judge = (name: string, v: number | null | undefined, good: number, poorAbove: number, unit: string, strict: boolean) => {
      if (v === null || v === undefined) return;
      const ok = strict ? v < good : v <= good;
      const mid = v <= poorAbove;
      if (!ok && mid) needs++;
      else if (!ok) poor++;
      verdicts.push(`${name} ${v}${unit} (${ok ? 'good' : mid ? 'needs improvement' : 'poor'})`);
    };
    judge('LCP', f.lcpMs, 2500, 4000, ' ms', false);
    judge('INP', f.inpMs, 200, 500, ' ms', true);
    judge('CLS', f.cls, 0.1, 0.25, '', true);
    const observed = { field: f, lab, strategy: ps.strategy };
    if (!verdicts.length) return notVerifiable('Real-user data was returned but contained none of LCP, INP or CLS.', 'data_unavailable', { observed });
    if (poor) return fail(`Real-user Core Web Vitals are poor: ${verdicts.join('; ')}.`, 'Improve the metrics that are not good (see the Core Web Vitals report in Search Console).', { observed, location: 'PageSpeed Insights (field data, mobile)', confidence: 0.9 });
    if (needs) return warn(`Some real-user Core Web Vitals need improvement: ${verdicts.join('; ')}.`, 'Improve the metrics that are not yet in the good range.', { observed, location: 'PageSpeed Insights (field data, mobile)', confidence: 0.9 });
    return pass(`Real-user Core Web Vitals are good: ${verdicts.join('; ')}.`, { observed, location: 'PageSpeed Insights (field data, mobile)', confidence: 0.9 });
  },

  'TECH-014': (c) => {
    const sm = c.scan.sitemap;
    if (sm.found) return pass(`A sitemap was found at ${sm.url}.`, { observed: sm, location: 'robots.txt / /sitemap.xml', confidence: 0.9 });
    return warn('No sitemap was found in robots.txt or at /sitemap.xml.', 'A sitemap is optional; consider one if the site is large or has pages that are hard to reach through links.', { observed: sm, location: 'robots.txt / /sitemap.xml', confidence: 0.8 });
  },

  'TECH-015': (c) => {
    const e = c.scan.extras;
    if (e.imageCount === 0) return notApplicable('The page has no images.');
    const observed = { images: e.imageCount, withoutCrawlableSrc: e.lazyImagesWithoutSrc };
    if (e.lazyImagesWithoutSrc > 0) {
      return warn(
        `${e.lazyImagesWithoutSrc} of ${e.imageCount} <img> element${e.lazyImagesWithoutSrc > 1 ? 's have' : ' has'} no usable src or srcset in the page HTML, so ${e.lazyImagesWithoutSrc > 1 ? 'they depend' : 'it depends'} on JavaScript to supply the image address.`,
        'Use <img src> (optionally with loading="lazy"), or a viewport-based lazy-loader that does not need user interaction, so Google can load every image.',
        { observed, location: '<img> elements', confidence: 0.7, details: { note: 'Our render does not scroll; Google may load these images when they enter its viewport.' } },
      );
    }
    return pass('Images are embedded with crawlable src attributes.', { observed, location: '<img> elements', confidence: 0.85 });
  },
};
