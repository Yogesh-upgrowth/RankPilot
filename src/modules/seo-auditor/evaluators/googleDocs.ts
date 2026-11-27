import { normalizeUrl } from '../../scraper/utils/url';
import type { Outcome } from '../types';
import { clip, fail, notApplicable, notVerifiable, pass, warn, type EvalContext } from './context';

type Ev = (ctx: EvalContext) => Outcome;

/** language[-script][-region] as used in hreflang (ISO 639-1/2, ISO 15924, ISO 3166-1 alpha-2 or UN M.49), or the reserved x-default. */
const HREFLANG = /^(x-default|[a-z]{2,3}(-[A-Za-z]{4})?(-([A-Za-z]{2}|\d{3}))?)$/;
const sameUrl = (a: string, b: string) => (normalizeUrl(a) ?? a).replace(/\/$/, '') === (normalizeUrl(b) ?? b).replace(/\/$/, '');
const isHome = (url: string) => {
  const u = new URL(url);
  return (u.pathname === '/' || u.pathname === '') && !u.search;
};

/** Approximate registrable domain (handles the common two-part public suffixes such as co.uk). */
const siteOf = (host: string) => {
  const p = host.toLowerCase().replace(/^www\./, '').split('.');
  return p.length > 2 && p[p.length - 1]!.length === 2 && p[p.length - 2]!.length <= 3 ? p.slice(-3).join('.') : p.slice(-2).join('.');
};
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return '';
  }
};

export const googleDocs: Record<string, Ev> = {
  'TECH-030': (c) => {
    const s = c.scan.sitemap;
    const a = s.analysis;
    if (!s.found || !a) return notApplicable('No sitemap was found, so there was nothing to measure. A sitemap is optional.');
    const observed = { sitemap: s.url, ...a };
    if (a.truncated && !a.urlCount) return warn('The sitemap is larger than the auditor reads (6MB), so its URL count and tags were not measured. Google allows up to 50MB or 50,000 URLs per sitemap.', 'Check the size and URL count of the sitemap yourself; split it into several sitemaps with a sitemap index if it exceeds 50,000 URLs.', { observed, location: s.url ?? 'sitemap', confidence: 0.5 });
    const fails: string[] = [];
    const warns: string[] = [];
    if (a.urlCount > 50000) fails.push(`${a.urlCount.toLocaleString('en')} URLs in one file (the limit is 50,000)`);
    if (a.bytes > 50 * 1024 * 1024) fails.push('the file is over 50MB uncompressed');
    if (a.relativeUrls) fails.push(`${a.relativeUrls} URL${a.relativeUrls > 1 ? 's are' : ' is'} not fully qualified (Google asks for absolute URLs)`);
    if (a.encoding && !/^utf-?8$/i.test(a.encoding)) fails.push(`it declares ${a.encoding} encoding (it must be UTF-8)`);
    if (a.maxImagesPerUrl > 1000) fails.push(`a <url> lists ${a.maxImagesPerUrl} images (the limit is 1,000)`);
    if (a.videoIncomplete.length) fails.push(`${a.videoIncomplete.length} video entr${a.videoIncomplete.length > 1 ? 'ies lack' : 'y lacks'} required tags (${a.videoIncomplete[0]!.missing.join(', ')})`);
    if (a.otherHostUrls) warns.push(`${a.otherHostUrls} URL${a.otherHostUrls > 1 ? 's are' : ' is'} on another host (fine only if that site is verified in Search Console)`);
    if (a.childProblems.length) warns.unshift(`${a.childProblems.length} of ${a.childrenTotal} child sitemaps could not be read (${a.childProblems.slice(0, 2).map((p) => `${p.url.split('/').pop()}: ${p.status ? `HTTP ${p.status}` : 'could not be fetched (error or timeout)'}`).join(', ')}); this may be temporary, but Google cannot use a sitemap it cannot fetch`);
    if (fails.length) return fail(`The sitemap breaks Google's sitemap requirements: ${fails.join('; ')}.`, 'Fix the sitemap: split it into several files under a sitemap index, use absolute UTF-8 URLs and include the required video/image tags.', { observed, location: s.url ?? 'sitemap', confidence: 0.9 });
    if (warns.length) return warn(`Sitemap note: ${warns.join('; ')}.`, 'List only URLs of the site the sitemap belongs to, unless the other hosts are verified in Search Console.', { observed, location: s.url ?? 'sitemap', confidence: 0.7 });
    const scope = a.isIndex ? `${a.childrenRead} of ${a.childrenTotal} child sitemaps read (up to ${3})` : 'one file';
    return pass(`The sitemap (${scope}, ${a.urlCount.toLocaleString('en')} URLs) is within Google's limits and uses absolute URLs${a.videoEntries ? `; ${a.videoEntries} video entries carry the required tags` : ''}. Whether the listed URLs return 200 and are canonical is not checked.`, { observed, location: s.url ?? 'sitemap', confidence: 0.85 });
  },

  'TECH-032': (c) => {
    const m = c.scan.mobileParity;
    if (!m) return notVerifiable('The page was not fetched as a smartphone (it was blocked, not HTML, or the plain request failed), so the mobile and desktop versions could not be compared.', 'data_unavailable', { location: 'smartphone request' });
    if (m.status === 'unavailable') return notVerifiable(`${m.note ?? 'The smartphone request did not return a page to compare.'} Check the mobile version with the URL Inspection tool in Search Console.`, 'data_unavailable', { observed: m, location: 'smartphone request' });
    const where = 'Smartphone vs desktop response';
    const critical = m.differences.filter((d) => d.severity === 'critical');
    const list = (xs: typeof m.differences) => xs.map((d) => `${d.label}: desktop ${d.desktop === null ? 'none' : `"${clip(String(d.desktop), 60)}"`}, mobile ${d.mobile === null ? 'none' : `"${clip(String(d.mobile), 60)}"`}`).join('; ');
    if (critical.length) return fail(`Google indexes the mobile version, and it differs critically from desktop (${list(critical)}).`, 'Make the mobile version return the same indexable page as desktop: same status, no noindex that desktop lacks.', { observed: m, location: where, confidence: 0.85 });
    if (m.differences.length) return warn(`The smartphone and desktop responses differ (${list(m.differences)}). Google uses the mobile version for indexing, so anything missing or different there is not used.`, 'Serve the same primary content, title, meta description, canonical, headings, structured data and links on mobile as on desktop.', { observed: m, location: where, confidence: 0.8 });
    const sep = m.separateMobileUrl ? ` A separate mobile URL was found (${clip(m.separateMobileUrl, 80)}); confirm its canonical and alternate annotations point both ways.` : '';
    return pass(`A smartphone request and the desktop request returned matching title, description, canonical, main heading, structured data${m.comparedWords ? ', amount of text' : ''} and internal links. Content hidden by CSS or JavaScript on a phone is not examined.${sep}`, { observed: m, location: where, confidence: 0.75 });
  },

  'TECH-031': (c) => {
    const s = c.scan.sitemap;
    const a = s.analysis;
    if (!s.found || !a) return notApplicable('No sitemap was found. A sitemap is optional.');
    const observed = { sitemap: s.url, listsPage: a.listsPage, childrenRead: a.childrenRead, childrenTotal: a.childrenTotal, truncated: a.truncated };
    if (a.listsPage) return pass('The sitemap lists this page (or its canonical).', { observed, location: s.url ?? 'sitemap', confidence: 0.9 });
    const complete = !a.truncated && (!a.isIndex || a.childrenRead === a.childrenTotal);
    if (!complete) return notVerifiable(`The page was not found in the part of the sitemap that was read (${a.isIndex ? `${a.childrenRead} of ${a.childrenTotal} child sitemaps` : 'the file is larger than the auditor reads'}), so it is not known whether it is listed.`, 'data_unavailable', { observed, location: s.url ?? 'sitemap' });
    return warn('The sitemap does not list this page. Google recommends including the URLs you want to see in search results.', 'Add the canonical URL of this page to the sitemap if you want it indexed. (Pages are still found by links; a sitemap is a hint, not a requirement.)', { observed, location: s.url ?? 'sitemap', confidence: 0.8 });
  },

  'TECH-026': (c) => {
    const v = c.scan.docs.video;
    if (!v.embeds.length && !v.videoObject && !v.ogVideo) return notApplicable('No video was found on the page.');
    const observed = { embeds: v.embeds.slice(0, 5), fragmentLoaded: v.fragmentLoaded, videoObject: v.videoObject, ogVideo: v.ogVideo };
    if (v.fragmentLoaded.length) return fail(`A video is loaded through a URL fragment (${clip(v.fragmentLoaded[0]!, 90)}). Google Search does not generally support URL fragments, so it may not find the video.`, 'Load videos from a real URL, not a #! fragment.', { observed, location: '<video> / <iframe> source', confidence: 0.85 });
    if (v.describedWithoutEmbed) return warn('The page describes a video (VideoObject or og:video) but its HTML has no <video>, <embed>, <iframe> or <object> element for it. Google finds videos through those elements.', 'Embed the video with one of those elements in the HTML, and make sure it appears in the rendered HTML (URL Inspection). If JavaScript injects it, make sure the container element exists even when the media API fails.', { observed, location: 'video embed', confidence: 0.75 });
    return pass(`${v.embeds.length} video embed${v.embeds.length > 1 ? 's use' : ' uses'} an element Google can find (${[...new Set(v.embeds.map((e) => e.kind))].join(', ')}). Whether the video is hidden behind other elements or needs a click to load is not verified.`, { observed, location: 'video embed', confidence: 0.8 });
  },

  'SD-009': (c) => {
    const v = c.scan.docs.video;
    if (!v.embeds.length) return notApplicable('No embedded video was found on the page.');
    const observed = { embeds: v.embeds.length, videoObject: v.videoObject, ogVideo: v.ogVideo };
    if (v.videoObject || v.ogVideo) return pass(`The page's video is described with ${[v.videoObject && 'VideoObject structured data', v.ogVideo && 'Open Graph video tags'].filter(Boolean).join(' and ')}. A video sitemap would also count; it is not read here.`, { observed, location: 'JSON-LD VideoObject / og:video', confidence: 0.8 });
    return warn('The page embeds a video but gives Google no metadata about it (no VideoObject structured data or Open Graph video tags). Google recommends providing metadata so videos are easier to find.', 'Add VideoObject structured data (name, description, thumbnailUrl, uploadDate) for the video, or use a video sitemap.', { observed, location: 'JSON-LD VideoObject', confidence: 0.75 });
  },

  'TECH-027': (c) => {
    const m = c.scan.robotsTxt.mediaAccess;
    if (!m || (!m.images.checked && !m.videos.checked)) return notApplicable('No images or video files on this site\'s own host were found to check against robots.txt.');
    const observed = { images: m.images, videos: m.videos };
    const parts: string[] = [];
    if (m.images.blocked.length) parts.push(`${m.images.blocked.length} image${m.images.blocked.length > 1 ? 's' : ''} (e.g. ${clip(m.images.blocked[0]!, 80)})`);
    if (m.videos.blocked.length) parts.push(`${m.videos.blocked.length} video file${m.videos.blocked.length > 1 ? 's' : ''} (e.g. ${clip(m.videos.blocked[0]!, 80)})`);
    if (parts.length) return fail(`robots.txt blocks Google's media crawlers from ${parts.join(' and ')} used on this page. Blocked images cannot appear in Google Images and a blocked video thumbnail or file stops the video being indexed.`, 'Allow Googlebot-Image and Googlebot-Video to fetch these files (remove the Disallow rule), or accept that they will not appear in image and video results.', { observed, location: 'robots.txt', confidence: 0.9 });
    return pass(`robots.txt allows Google's media crawlers to fetch the ${m.images.checked} image${m.images.checked === 1 ? '' : 's'}${m.videos.checked ? ` and ${m.videos.checked} video file${m.videos.checked === 1 ? '' : 's'}` : ''} on this site that were checked. Files on other hosts follow those hosts' robots.txt and are not checked.`, { observed, location: 'robots.txt', confidence: 0.9 });
  },

  'TECH-028': (c) => {
    const a = c.scan.docs.amp;
    if (!a.isAmp && !a.ampHtmlHref) return notApplicable('The page is not an AMP page and does not link to one.');
    const observed = { ...a };
    const page = c.scan.finalUrl;
    if (a.isAmp) {
      if (a.robotsNoindex) return fail('This AMP page carries a noindex directive, so Google will not show it.', 'Remove the robots noindex directive from the AMP page.', { observed, location: '<meta name="robots">', confidence: 0.9 });
      if (!a.canonical) return fail('This AMP page declares no rel="canonical". Google needs it to relate the AMP page to its canonical page (or to itself for a standalone AMP page).', 'Add <link rel="canonical"> to the AMP page: the non-AMP page, or the AMP page itself if it is standalone.', { observed, location: '<link rel="canonical">', confidence: 0.9 });
      const cHost = hostOf(new URL(a.canonical, page).toString());
      if (cHost && siteOf(cHost) !== siteOf(hostOf(page))) return warn(`The AMP page's canonical points to another site (${cHost}). Google expects the AMP URL to belong to the same site as its canonical page.`, 'Host the AMP page on the same site as its canonical page.', { observed, location: '<link rel="canonical">', confidence: 0.75 });
      return pass('The AMP page declares a canonical on the same site and carries no noindex. Whether the AMP HTML is valid is not checked (Google points to the AMP validator for that).', { observed, location: '<link rel="canonical">', confidence: 0.8 });
    }
    const target = a.ampHtmlHref!;
    if (target.replace(/\/$/, '') === page.replace(/\/$/, '')) return fail('The page uses rel="amphtml" to point to itself. It should point to the separate AMP version.', 'Point rel="amphtml" at the AMP URL, or remove it.', { observed, location: '<link rel="amphtml">', confidence: 0.9 });
    if (siteOf(hostOf(target)) !== siteOf(hostOf(page))) return warn(`The linked AMP page lives on another site (${hostOf(target)}). Google asks for an AMP URL scheme that makes sense to users, on the same site as the canonical page.`, 'Host the AMP version at a URL on the same site (for example example.com/amp/page).', { observed, location: '<link rel="amphtml">', confidence: 0.8 });
    return pass('The page links to an AMP version on the same site with rel="amphtml". The AMP page\'s link back (rel="canonical") and its validity are not fetched.', { observed, location: '<link rel="amphtml">', confidence: 0.75 });
  },

  'TECH-029': (c) => {
    const s = c.scan.docs.webStory;
    if (!s.isStory) return notApplicable('The page is not a Web Story (no <amp-story> element).');
    const observed = { ...s };
    if (s.missingAttributes.length) return fail(`The Web Story lacks required metadata: ${s.missingAttributes.join(', ')}. Google requires publisher-logo-src, poster-portrait-src, title and publisher on every Web Story.`, `Add ${s.missingAttributes.join(', ')} to the <amp-story> element.`, { observed, location: '<amp-story>', confidence: 0.9 });
    if (!s.canonical) return fail('The Web Story has no rel="canonical". Google says all Web Stories must be canonical and link to themselves.', 'Add <link rel="canonical"> pointing to this Web Story.', { observed, location: '<link rel="canonical">', confidence: 0.9 });
    const self = (() => {
      try {
        return new URL(s.canonical, c.scan.finalUrl).toString().replace(/\/$/, '') === c.scan.finalUrl.replace(/\/$/, '');
      } catch {
        return false;
      }
    })();
    if (!self) return warn(`The Web Story's canonical points to a different URL (${clip(s.canonical, 90)}). Google asks that each Web Story's canonical link to itself.`, 'Make the canonical point to this Web Story, unless it is deliberately a duplicate.', { observed, location: '<link rel="canonical">', confidence: 0.75 });
    return pass('The Web Story has the required metadata (publisher-logo-src, poster-portrait-src, title, publisher) and a self-referencing canonical. Whether it is valid AMP is not checked.', { observed, location: '<amp-story>', confidence: 0.85 });
  },

  'ONP-013': (c) => {
    const d = c.scan.docs.discover;
    if (!d.articleLike) return notApplicable('The page does not look like an article, which is the content Discover mostly shows.');
    const observed = { ...d, amp: c.scan.docs.amp.isAmp };
    const hasImage = !!d.ogImage || d.schemaImage;
    if (!hasImage) return warn('The article names no preview image (no og:image and no image in its structured data). Google recommends a large, relevant image for Discover.', 'Add an og:image (at least 1200px wide) or an image property in the Article markup, and allow large previews with max-image-preview:large.', { observed, location: 'og:image / Article image', confidence: 0.7 });
    if (c.scan.docs.amp.isAmp || d.maxImagePreview === 'large') return pass('Large image previews are enabled (AMP or max-image-preview:large) and an image is named. The image\'s size (at least 1200px wide) is not measured.', { observed, location: 'robots meta max-image-preview', confidence: 0.75 });
    return warn(`Large image previews in Discover are not enabled${d.maxImagePreview ? ` (max-image-preview:${d.maxImagePreview})` : ' (no max-image-preview:large setting)'}. Google says large images are more likely to generate visits from Discover and enables them with max-image-preview:large or AMP.`, 'Add max-image-preview:large to the robots meta tag (for example <meta name="robots" content="max-image-preview:large">). The X-Robots-Tag header is not read here.', { observed, location: 'robots meta max-image-preview', confidence: 0.7 });
  },

  'TECH-016': (c) => {
    const v = c.scan.docs.viewport;
    if (v) return pass(`A viewport meta tag is present (${clip(v, 80)}).`, { observed: { viewport: v }, location: '<meta name="viewport">', confidence: 0.97 });
    return warn('No viewport meta tag was found. Google uses its presence as a sign that the page is mobile friendly.', 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the <head>.', { observed: { viewport: null }, location: '<head>', confidence: 0.95 });
  },

  'TECH-017': (c) => {
    const r = c.scan.extras.metaRefresh;
    if (!r || !r.url) return pass(r ? 'A meta refresh reloads this page without redirecting elsewhere.' : 'The page does not use a meta refresh redirect.', { observed: { metaRefresh: r }, location: '<meta http-equiv="refresh">', confidence: 0.95 });
    const instant = r.delaySeconds <= 1;
    return warn(
      instant
        ? `The page redirects with an instant meta refresh to ${clip(r.url, 100)}. Google treats it as a permanent redirect, but a server-side redirect is preferred.`
        : `The page redirects after ${r.delaySeconds}s with a delayed meta refresh to ${clip(r.url, 100)}. Google treats a delayed refresh as a temporary redirect.`,
      'Use a server-side redirect (301/308 for a permanent move) instead of a meta refresh when your platform allows it.',
      { observed: { metaRefresh: r, interpretedByGoogleAs: instant ? 'permanent' : 'temporary' }, location: '<meta http-equiv="refresh">', confidence: 0.95 },
    );
  },

  'TECH-018': (c) => {
    const hb = c.scan.docs.headBreak;
    const observed = { invalidElementAfterWhichHeadEnds: hb.breaker, metadataDisplacedToBody: hb.displaced };
    if (!hb.displaced.length) return pass('Metadata elements (description, robots, viewport, canonical, alternate, icons) all sit inside <head>.', { observed, location: '<head>', confidence: 0.85 });
    return fail(
      `${hb.displaced.slice(0, 4).join(', ')} ended up after the point where <head> was closed${hb.breaker ? ` by a <${hb.breaker}> element` : ''}. Google ignores head elements that follow an invalid element, so these may not be read.`,
      'Remove elements such as <img>, <iframe> or <div> from <head>, or move them after the metadata you want Google to read.',
      { observed, location: '<head>', confidence: 0.8 },
    );
  },

  'TECH-019': (c) => {
    const chain = c.scan.redirectChain;
    if (!chain.length) return notApplicable('The URL was served without redirects.');
    const temporary = chain.filter((h) => [302, 303, 307].includes(h.status) && h.location && (() => {
      try {
        const a = new URL(h.url);
        const b = new URL(h.location, h.url);
        const host = (x: URL) => x.hostname.replace(/^www\./, '');
        // a protocol or www/non-www move of the same page is a permanent change by nature
        return host(a) === host(b) && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '') && (a.protocol !== b.protocol || a.hostname !== b.hostname);
      } catch {
        return false;
      }
    })());
    const observed = { chain: chain.map((h) => `${h.status} ${clip(h.url, 70)} → ${clip(h.location ?? '', 70)}`), temporaryProtocolOrHostMoves: temporary.map((h) => h.status) };
    if (temporary.length) return warn(`A permanent move (${temporary.map((h) => `${clip(h.url, 50)} → ${clip(h.location ?? '', 50)}`)[0]}) uses a temporary redirect (HTTP ${temporary[0]!.status}). Google treats 301/308 as the strong permanent signal.`, 'Use a 301 or 308 redirect for http→https and www/non-www moves.', { observed, location: 'HTTP redirect chain', confidence: 0.9 });
    return pass(`The redirect${chain.length > 1 ? 's' : ''} use appropriate status codes.`, { observed, location: 'HTTP redirect chain', confidence: 0.85 });
  },

  'TECH-020': (c) => {
    const d = c.scan.docs.jsChangedMeta;
    if (d === null) return notApplicable('The page was not rendered in a browser separately from its HTML, so JavaScript changes to meta tags cannot be seen.');
    if (!d.length) return pass('Title, meta description, canonical and robots are the same in the plain HTML and the rendered page.', { observed: { changed: [] }, location: 'HTML vs rendered page', confidence: 0.85 });
    return warn(
      `JavaScript ${d.map((x) => (x.raw ? 'changes' : 'adds')).includes('changes') ? 'changes or adds' : 'adds'} ${d.map((x) => x.field).join(', ')} (differs between the plain HTML and the rendered page). Google recommends avoiding JavaScript that injects or changes meta tags.`,
      'Put these tags in the server-sent HTML so they do not depend on rendering.',
      { observed: { changed: d.map((x) => ({ field: x.field, plainHtml: clip(x.raw, 90), rendered: clip(x.rendered, 90) })) }, location: 'HTML vs rendered page', confidence: 0.85 },
    );
  },

  'TECH-021': (c) => {
    const { meta, header } = c.scan.docs.charset;
    const declared = header ?? meta;
    const observed = { metaCharset: meta, headerCharset: header };
    if (!declared) return warn('No character encoding is declared in the HTTP header or the HTML. Google recommends Unicode/UTF-8.', 'Add <meta charset="utf-8"> (or a Content-Type charset) so the encoding is not guessed.', { observed, location: 'Content-Type header / <meta charset>', confidence: 0.8 });
    if (/^utf-?8$/i.test(declared)) return pass(`The page declares ${declared} encoding.`, { observed, location: 'Content-Type header / <meta charset>', confidence: 0.95 });
    return warn(`The page declares ${declared} instead of UTF-8, which Google recommends.`, 'Serve and declare the page as UTF-8.', { observed, location: 'Content-Type header / <meta charset>', confidence: 0.9 });
  },

  'TECH-022': (c) => {
    if (!isHome(c.scan.finalUrl)) return notApplicable('Google reads the favicon from the home page; this is not the home page of its host.');
    const { icons, rootIcoStatus } = c.scan.docs.favicon;
    const observed = { icons, rootIcoStatus: rootIcoStatus ?? null };
    if (!icons.length && rootIcoStatus !== undefined && rootIcoStatus !== null && rootIcoStatus >= 200 && rootIcoStatus < 300) return pass('The home page has no <link rel="icon">, but /favicon.ico exists on the host (the default location browsers request). Google documents the link tag; whether it also falls back to /favicon.ico is not stated, so adding the tag is the safe choice.', { observed, location: '/favicon.ico', confidence: 0.6 });
    if (icons.length) return pass(`The home page declares ${icons.length} icon link${icons.length > 1 ? 's' : ''} (${[...new Set(icons.map((i) => i.rel))].join(', ')}). Whether Googlebot-Image may fetch the file and its size (square, at least 8x8px) is not verified.`, { observed, location: '<link rel="icon">', confidence: 0.85 });
    return warn('The home page has no <link rel="icon"> (or apple-touch-icon). Google reads favicons from that tag.', 'Add <link rel="icon" href="/favicon.ico"> (a square image of at least 8x8px, ideally larger than 48x48px) to the home page.', { observed, location: '<head> of the home page', confidence: 0.8 });
  },

  'TECH-023': (c) => {
    const h = c.scan.docs.hreflang;
    if (!h.length) return notApplicable('The page declares no hreflang alternates.');
    const self = h.some((x) => x.lang.toLowerCase() !== 'x-default' && (() => { try { return sameUrl(new URL(x.href, c.scan.finalUrl).toString(), c.scan.finalUrl); } catch { return false; } })());
    const invalid = h.filter((x) => !HREFLANG.test(x.lang));
    const relative = h.filter((x) => !/^https?:\/\//i.test(x.href));
    const byLang = new Map<string, Set<string>>();
    for (const x of h) byLang.set(x.lang.toLowerCase(), (byLang.get(x.lang.toLowerCase()) ?? new Set()).add(x.href));
    const conflicting = [...byLang.entries()].filter(([, s]) => s.size > 1).map(([l]) => l);
    const hasDefault = h.some((x) => x.lang.toLowerCase() === 'x-default');
    const observed = { annotations: h.length, invalidCodes: invalid.map((x) => x.lang), relativeUrls: relative.length, conflictingLanguages: conflicting, selfReference: self, xDefault: hasDefault };
    const problems: string[] = [];
    if (invalid.length) problems.push(`invalid language/region code${invalid.length > 1 ? 's' : ''} (${invalid.slice(0, 3).map((x) => x.lang).join(', ')})`);
    if (relative.length) problems.push('URLs that are not fully qualified');
    if (conflicting.length) problems.push(`the same language pointing to different URLs (${conflicting.slice(0, 2).join(', ')})`);
    if (problems.length) return fail(`hreflang problems: ${problems.join('; ')}.`, 'Use valid ISO 639-1 language codes (optionally with an ISO 3166-1 region), fully qualified URLs and one URL per language.', { observed, location: '<link rel="alternate" hreflang>', confidence: 0.9 });
    if (!self) return warn('The hreflang set does not include this page itself. Each language version must list itself as well as all other versions.', 'Add a self-referencing hreflang link for this page.', { observed, location: '<link rel="alternate" hreflang>', confidence: 0.85 });
    return pass(`${h.length} hreflang annotations are well formed and include this page${hasDefault ? ' and an x-default' : ' (no x-default fallback, which is optional but recommended)'}.`, { observed, location: '<link rel="alternate" hreflang>', confidence: 0.9 });
  },

  'TECH-024': (c) => {
    if (!c.scan.docs.hreflang.length) return notApplicable('The page declares no hreflang alternates.');
    const r = c.scan.hreflangReturn;
    if (!r || !r.checked.length) return notVerifiable('The alternate pages were not fetched, so return links could not be verified.', 'data_unavailable', { location: 'alternate pages' });
    const missing = r.checked.filter((x) => x.status === 'missing');
    const ok = r.checked.filter((x) => x.status === 'returns');
    const observed = { checked: r.checked, notChecked: r.notChecked };
    if (missing.length) return fail(`${missing.length} alternate page${missing.length > 1 ? 's do' : ' does'} not link back to this page (${missing.slice(0, 3).map((m) => m.lang).join(', ')}). Google may ignore annotations without return links.`, 'Make every alternate list this page in its own hreflang set.', { observed, location: 'alternate pages', confidence: 0.85 });
    if (!ok.length) return notVerifiable(`The return links of the alternate pages could not be verified${r.checked[0]?.note ? ` (${r.checked[0].note})` : ''}. Check them in Search Console or a browser.`, 'data_unavailable', { observed, location: 'alternate pages' });
    return pass(`${ok.length} alternate page${ok.length > 1 ? 's' : ''} link back to this page${r.checked.length > ok.length ? ` (${r.checked.length - ok.length} could not be checked)` : ''}${r.notChecked ? `; ${r.notChecked} more were not checked` : ''}.`, { observed, location: 'alternate pages', confidence: 0.8 });
  },

  'TECH-025': (c) => {
    const p = c.scan.docs.pagination;
    if (!p.pageNumber || p.pageNumber < 2) return notApplicable('The page does not look like page 2 or later of a paginated sequence.');
    if (p.isFirstPageCanonical) return fail(`This looks like page ${p.pageNumber} of a sequence, but its canonical points to the first page (${clip(p.canonical, 90)}). Google says not to use the first page as the canonical; each page needs its own.`, 'Give each page in the sequence a canonical pointing to itself.', { observed: p, location: '<link rel="canonical">', confidence: 0.8 });
    if (!p.canonical) return warn(`This looks like page ${p.pageNumber} of a sequence and declares no canonical. Each page should have its own canonical URL.`, 'Add a self-referencing canonical.', { observed: p, location: '<head>', confidence: 0.7 });
    return pass(`Page ${p.pageNumber} of the sequence has its own canonical.`, { observed: p, location: '<link rel="canonical">', confidence: 0.8 });
  },

  'ONP-012': (c) => {
    const u = c.scan.docs.urlIssues;
    const observed = { ...u };
    if (u.fragmentRoute) return fail('The page address uses a URL fragment (#/ or #!) to select content. Google generally does not support fragments for content, so these views are not separately indexed.', 'Use real URLs (for example with the History API) for different content.', { observed, location: 'page URL', confidence: 0.85 });
    const issues: string[] = [];
    if (u.sessionIdParam) issues.push(`a session identifier in the query (${u.sessionIdParam})`);
    if (u.underscoreInPath) issues.push('underscores separating words in the path (hyphens are preferred)');
    if (u.oddParamSeparators) issues.push('query parameters separated by something other than =, & (for example , ; or [])');
    if (issues.length) return warn(`The URL has ${issues.join('; ')}.`, 'Use hyphens between words, keep session IDs out of URLs, and use the common key=value&key=value encoding.', { observed, location: 'page URL', confidence: 0.85 });
    return pass('The page URL follows Google\'s URL-structure guidance (no fragment routing, session ID, underscores or unusual parameter separators).', { observed, location: 'page URL', confidence: 0.9 });
  },

  'LNK-006': (c) => {
    const h = c.scan.docs.hashRouteLinks;
    const observed = { ...h };
    if (!h.count) return pass('No internal links rely on a URL fragment (#/route) to show different content.', { observed, location: 'internal links', confidence: 0.85 });
    return warn(`${h.count} internal link${h.count > 1 ? 's use' : ' uses'} a URL fragment to change content (${h.samples.slice(0, 2).join(', ')}). Google generally does not support fragments for content, so those views may not be crawled.`, 'Link to real URLs and use the History API for client-side navigation.', { observed, location: 'internal links', confidence: 0.85 });
  },

  'LNK-007': (c) => {
    const g = c.scan.docs.ugcLinks;
    if (!g.total) return notApplicable('No external links were found inside comment, forum or review areas.');
    const observed = { ...g };
    if (g.unqualified) return warn(`${g.unqualified} of ${g.total} external links in user-content areas lack rel="ugc" (or nofollow/sponsored), for example ${g.samples[0]}.`, 'Google recommends marking user-generated links with rel="ugc".', { observed, location: 'comments / forums / reviews', confidence: 0.7 });
    return pass(`All ${g.total} external links in user-content areas are qualified.`, { observed, location: 'comments / forums / reviews', confidence: 0.7 });
  },

  'LNK-008': (c) => {
    const g = c.scan.docs.paidLinks;
    if (!g.total) return notApplicable('No external links that look like affiliate or paid links were found.');
    const observed = { ...g };
    if (g.unqualified) return warn(`${g.unqualified} of ${g.total} links that look like affiliate or paid links lack rel="sponsored", for example ${g.samples[0]}.`, 'Google asks that advertisements and paid placements carry rel="sponsored" (or nofollow).', { observed, location: 'external links', confidence: 0.65 });
    return pass(`All ${g.total} affiliate-looking links carry rel="sponsored".`, { observed, location: 'external links', confidence: 0.65 });
  },

  'CQ-013': (c) => {
    const d = c.scan.docs.dates;
    if (!d.structured.length && !d.visible.length) return notApplicable('The page declares no publication or update date.');
    const observed = { structured: d.structured, visible: d.visible, future: d.future, mismatches: d.mismatches };
    if (d.future.length) return fail(`A date on the page lies in the future (${d.future[0]}). Google says dates must describe when the page was published or updated, not future events.`, 'Correct the date; use Event markup to describe upcoming activities.', { observed, location: 'dates', confidence: 0.85 });
    if (d.mismatches.length) return warn(`The visible date (${d.mismatches[0]!.visible}) does not match the date in the page's markup (${d.mismatches[0]!.structured}). Google asks that visible and structured dates be consistent.`, 'Make the visible date and the structured date the same.', { observed, location: 'dates', confidence: 0.8 });
    if (!d.structured.length || !d.visible.length) return notApplicable(`Only ${d.structured.length ? 'a structured' : 'a visible'} date was found, so consistency between the two could not be compared.`, { observed });
    return pass('The visible and structured dates agree and none is in the future.', { observed, location: 'dates', confidence: 0.8 });
  },

  'SD-008': (c) => {
    if (!isHome(c.scan.finalUrl)) return notApplicable('Site-name markup belongs on the home page; this is not the home page of its host.');
    const s = c.scan.docs.siteName;
    const observed = { ...s };
    if (s.webSite && s.name) return pass(`The home page declares WebSite markup with the name "${clip(s.name, 60)}".`, { observed, location: 'JSON-LD WebSite', confidence: 0.9 });
    return warn('The home page has no WebSite structured data with a name. It is optional; it lets you state your preferred site name for Search results.', 'Add WebSite structured data (name and url) to the home page if you want to specify the site name.', { observed, location: 'JSON-LD WebSite', confidence: 0.9 });
  },
};
