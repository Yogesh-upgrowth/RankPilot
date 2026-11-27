import { load, type CheerioAPI } from 'cheerio';
import type { LinkData } from '../../scraper/types';
import type { DocExtras } from '../types';
import { DATE_META, LABELLED_DATE } from './dates';

/** Elements Google lists as valid in <head>; anything else makes Google assume the head has ended. */
const VALID_HEAD = new Set(['title', 'meta', 'link', 'script', 'style', 'base', 'noscript', 'template']);
const SESSION_PARAMS = /^(phpsessid|jsessionid|sessionid|session_id|sessid|sid|aspsessionid[a-z]*|cfid|cftoken)$/i;
const AFFILIATE_HOSTS = /(^|\.)(amzn\.to|amzn\.com|shareasale\.com|awin1\.com|clickbank\.net|go\.skimresources\.com|skimlinks\.com|tkqlhce\.com|jdoqocy\.com|anrdoezrs\.com|dpbolvw\.com|kqzyfj\.com|linksynergy\.com|rakuten\.com|impact\.com|impactradius\.com|partnerize\.com|prf\.hn|pepperjam\.com|cj\.com|clk\.tradedoubler\.com|shrsl\.com|sjv\.io|geni\.us)$/i;
const AFFILIATE_PARAM = /^(aff|affid|aff_id|affiliate|affiliate_id|irclickid)$/i;
const UGC_CONTAINER = /(comment|reply|replies|forum|discussion|review|ugc|user-content|usercontent|guestbook|testimonial)/i;

const text = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim();
const lc = (v: string | undefined) => (v ?? '').toLowerCase();
const rels = (v: string | undefined) => lc(v).split(/\s+/).filter(Boolean);

function metaOf(html: string) {
  const $ = load(html);
  return {
    title: text($('head > title').first().text()) || null,
    description: text($('meta[name="description" i]').first().attr('content')) || null,
    canonical: ($('link[rel~="canonical" i]').first().attr('href') ?? '').trim() || null,
    robots: text($('meta[name="robots" i]').first().attr('content')) || null,
  };
}

/** Title / description / canonical / robots that differ between the plain HTML and the rendered page: JavaScript injected or changed them. */
export function diffMeta(rawHtml: string, renderedHtml: string): { field: string; raw: string | null; rendered: string | null }[] {
  const a = metaOf(rawHtml);
  const b = metaOf(renderedHtml);
  const out: { field: string; raw: string | null; rendered: string | null }[] = [];
  for (const k of ['title', 'description', 'canonical', 'robots'] as const) if ((a[k] ?? null) !== (b[k] ?? null)) out.push({ field: k, raw: a[k], rendered: b[k] });
  return out;
}

function parseDate(v: string): number | null {
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}
const DAY = 86400000;

function dateEvidence($: CheerioAPI, jsonLd: unknown[], now: number): DocExtras['dates'] {
  const structured: { source: string; value: string }[] = [];
  const walk = (n: unknown, depth = 0) => {
    if (!n || typeof n !== 'object' || depth > 8) return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    const o = n as Record<string, unknown>;
    for (const k of ['datePublished', 'dateModified']) if (typeof o[k] === 'string') structured.push({ source: `JSON-LD ${k}`, value: o[k] as string });
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(jsonLd);
  $('meta').each((_, el) => {
    const key = lc($(el).attr('property') ?? $(el).attr('name') ?? $(el).attr('itemprop')).trim();
    const v = ($(el).attr('content') ?? '').trim();
    if (v && DATE_META.test(key) && /\d{4}/.test(v)) structured.push({ source: `meta ${key}`, value: v });
  });
  const visible: { label: string; value: string }[] = [];
  const body = text($('body').clone().find('script,style,noscript,template').remove().end().text()).slice(0, 250000);
  const re = new RegExp(LABELLED_DATE.source, 'gi');
  for (let m = re.exec(body); m && visible.length < 6; m = re.exec(body)) visible.push({ label: m[1]!.toLowerCase().replace(/\s+/g, ' '), value: m[2]! });
  const future: string[] = [];
  for (const d of [...structured.map((x) => x.value), ...visible.map((x) => x.value)]) {
    const t = parseDate(d);
    if (t !== null && t > now + 2 * DAY) future.push(d);
  }
  // Same kind of date (published with published, modified with modified) can only be compared by label, so compare like with like.
  const mismatches: { structured: string; visible: string }[] = [];
  const kind = (s: string) => (/modif|updated|reviewed/.test(s) ? 'modified' : 'published');
  for (const v of visible) {
    const vt = parseDate(v.value);
    if (vt === null) continue;
    const peers = structured.filter((x) => kind(x.source) === kind(v.label) && parseDate(x.value) !== null);
    if (!peers.length) continue;
    // consistent when ANY structured date of that kind is the same calendar day (±1 day for time-zone differences)
    if (!peers.some((x) => Math.abs(parseDate(x.value)! - vt) <= 1.5 * DAY)) mismatches.push({ structured: peers[0]!.value, visible: v.value });
  }
  return { structured: structured.slice(0, 8), visible, future: [...new Set(future)].slice(0, 4), mismatches: mismatches.slice(0, 3) };
}

function externalLinkQualification($: CheerioAPI, pageHost: string) {
  const ugc = { total: 0, unqualified: 0, samples: [] as string[] };
  const paid = { total: 0, unqualified: 0, samples: [] as string[] };
  $('a[href]').each((_, el) => {
    const $a = $(el);
    const href = ($a.attr('href') ?? '').trim();
    if (!/^https?:\/\//i.test(href)) return;
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      return;
    }
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === pageHost) return;
    const r = rels($a.attr('rel'));
    const qualifiedUgc = r.includes('ugc') || r.includes('nofollow') || r.includes('sponsored');
    const inUgc = $a.parents().toArray().slice(0, 8).some((p) => UGC_CONTAINER.test(`${$(p).attr('class') ?? ''} ${$(p).attr('id') ?? ''} ${$(p).attr('itemtype') ?? ''}`));
    if (inUgc) {
      ugc.total++;
      if (!qualifiedUgc) {
        ugc.unqualified++;
        if (ugc.samples.length < 3) ugc.samples.push(href.slice(0, 120));
      }
    }
    const affiliate = AFFILIATE_HOSTS.test(host) || (/amazon\./i.test(host) && u.searchParams.has('tag')) || [...u.searchParams.keys()].some((k) => AFFILIATE_PARAM.test(k));
    if (affiliate) {
      paid.total++;
      if (!r.includes('sponsored')) {
        paid.unqualified++;
        if (paid.samples.length < 3) paid.samples.push(href.slice(0, 120));
      }
    }
  });
  return { ugc, paid };
}

const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|dailymotion\.com|wistia\.(com|net)|brightcove\.net|jwplatform\.com|jwplayer\.com|vidyard\.com|loom\.com|streamable\.com|twitch\.tv|videopress\.com|fast\.wistia\.net|players\.brightcove\.net|rumble\.com|tiktok\.com)$/i;

const typesOf = (o: Record<string, unknown>): string[] => {
  const t = o['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string');
};

function absolute(href: string | undefined, base: string): string | null {
  const v = (href ?? '').trim();
  if (!v || /^(data|blob|javascript):/i.test(v)) return null;
  try {
    return new URL(v, base).toString();
  } catch {
    return null;
  }
}

/** Videos, images, AMP / Web Story markup and Discover signals. Derived only from the HTML and its structured data. */
function mediaEvidence($: CheerioAPI, jsonLd: unknown[], finalUrl: string, canonicalHref: string | null): Pick<DocExtras, 'video' | 'imageUrls' | 'amp' | 'webStory' | 'discover'> {
  // ---- structured-data walk: VideoObject, Article-like types and their images
  let videoObject = false;
  let schemaImage = false;
  let articleLikeLd = false;
  const thumbs = new Set<string>();
  const files = new Set<string>();
  const walk = (n: unknown, depth = 0) => {
    if (!n || typeof n !== 'object' || depth > 8) return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    const o = n as Record<string, unknown>;
    const ts = typesOf(o);
    if (ts.includes('VideoObject')) {
      videoObject = true;
      for (const key of ['thumbnailUrl'] as const) {
        const v = o[key];
        for (const item of Array.isArray(v) ? v : [v]) {
          const u = typeof item === 'string' ? absolute(item, finalUrl) : null;
          if (u) thumbs.add(u);
        }
      }
      const cu = typeof o['contentUrl'] === 'string' ? absolute(o['contentUrl'], finalUrl) : null;
      if (cu) files.add(cu);
    }
    if (ts.some((t) => /^(Article|NewsArticle|BlogPosting|TechArticle|ScholarlyArticle|Report)$/.test(t))) {
      articleLikeLd = true;
      if (o['image']) schemaImage = true;
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(jsonLd);

  // ---- embeds Google can find
  const embeds: DocExtras['video']['embeds'] = [];
  const fragmentLoaded: string[] = [];
  const note = (kind: DocExtras['video']['embeds'][number]['kind'], raw: string | undefined) => {
    const src = absolute(raw, finalUrl);
    embeds.push({ kind, src });
    if (src && /#!/.test(src)) fragmentLoaded.push(src.slice(0, 120));
    return src;
  };
  $('video').each((_, el) => {
    note('video', $(el).attr('src') ?? $(el).find('source[src]').first().attr('src'));
    const poster = absolute($(el).attr('poster'), finalUrl);
    if (poster) thumbs.add(poster);
    for (const s of [$(el).attr('src'), ...$(el).find('source[src]').toArray().map((x) => $(x).attr('src'))]) {
      const u = absolute(s, finalUrl);
      if (u) files.add(u);
    }
  });
  $('embed[src], object[data]').each((_, el) => void note(el.tagName === 'embed' ? 'embed' : 'object', $(el).attr(el.tagName === 'embed' ? 'src' : 'data')));
  $('iframe[src], iframe[data-src]').each((_, el) => {
    const src = absolute($(el).attr('src') ?? $(el).attr('data-src'), finalUrl);
    if (!src) return;
    try {
      if (VIDEO_HOSTS.test(new URL(src).hostname) || /\/(embed|player)\//i.test(new URL(src).pathname)) note('iframe', src);
    } catch {
      /* ignore */
    }
  });
  const ogVideo = $('meta[property^="og:video" i]').length > 0;
  const ogVideoUrl = absolute($('meta[property="og:video" i], meta[property="og:video:url" i]').first().attr('content'), finalUrl);
  if (ogVideoUrl && /\.(mp4|webm|m3u8|mov|ogv)(\?|$)/i.test(ogVideoUrl)) files.add(ogVideoUrl);

  // ---- images the page offers to Image search
  const imageUrls: string[] = [];
  const addImage = (v: string | undefined) => {
    const u = absolute(v, finalUrl);
    if (u && !imageUrls.includes(u) && imageUrls.length < 12) imageUrls.push(u);
  };
  addImage($('meta[property="og:image" i]').first().attr('content'));
  $('img[src]').each((_, el) => void addImage($(el).attr('src')));

  // ---- AMP
  const html = $('html');
  const isAmp = html.attr('amp') !== undefined || html.attr('⚡') !== undefined;
  const ampHtmlHref = absolute($('link[rel~="amphtml" i]').first().attr('href'), finalUrl);
  const robotsMeta = `${$('meta[name="robots" i]').attr('content') ?? ''} ${$('meta[name="googlebot" i]').attr('content') ?? ''}`.toLowerCase();

  // ---- Web Story
  const story = $('amp-story').first();
  const missingAttributes = story.length ? ['publisher-logo-src', 'poster-portrait-src', 'title', 'publisher'].filter((a) => !(story.attr(a) ?? '').trim()) : [];

  // ---- Discover
  const ogType = ($('meta[property="og:type" i]').first().attr('content') ?? '').toLowerCase();
  const maxImagePreview = /max-image-preview\s*:\s*(none|standard|large)/.exec(robotsMeta)?.[1] ?? null;

  return {
    video: {
      embeds,
      fragmentLoaded,
      videoObject,
      ogVideo,
      describedWithoutEmbed: (videoObject || ogVideo) && embeds.length === 0,
      thumbnailUrls: [...thumbs].slice(0, 6),
      fileUrls: [...files].slice(0, 6),
    },
    imageUrls,
    amp: { isAmp, ampHtmlHref, canonical: canonicalHref, robotsNoindex: /\bnoindex\b|\bnone\b/.test(robotsMeta) },
    webStory: { isStory: story.length > 0, missingAttributes, canonical: canonicalHref },
    discover: { articleLike: articleLikeLd || ogType === 'article', maxImagePreview, ogImage: absolute($('meta[property="og:image" i]').first().attr('content'), finalUrl), schemaImage },
  };
}

/**
 * Evidence for the Google-documented checks that need more than the standard extractors give: head validity, hreflang, favicon,
 * URL structure, link qualification, dates, pagination, site-name markup and JavaScript-altered meta tags. Derived only from the HTML.
 */
export function extractDocExtras(args: {
  html: string;
  /** HTML of the plain (non-rendered) request, when it differs from `html` (a browser render won) */
  rawHtml: string | null;
  finalUrl: string;
  contentTypeHeader: string | null;
  links: LinkData[];
  jsonLd: unknown[];
  canonicalHref: string | null;
  now?: number;
}): DocExtras {
  const { html, finalUrl } = args;
  const now = args.now ?? Date.now();
  const $ = load(html);
  const u = new URL(finalUrl);
  const pageHost = u.hostname.replace(/^www\./, '').toLowerCase();

  // ---- <head> validity. The HTML parser closes <head> at the first element that does not belong in it, which moves the rest into <body>.
  const displaced: string[] = [];
  $('body meta, body link').each((_, el) => {
    const $e = $(el);
    const name = lc($e.attr('name') ?? $e.attr('property') ?? $e.attr('http-equiv'));
    const rel = lc($e.attr('rel'));
    if (el.tagName === 'meta' && ['description', 'robots', 'googlebot', 'viewport'].includes(name)) displaced.push(`meta ${name}`);
    else if (el.tagName === 'link' && /canonical|alternate|icon/.test(rel) && !$e.closest('noscript, template').length) displaced.push(`link ${rel}`);
  });
  let breaker: string | null = null;
  if (displaced.length) {
    const bodyFirst = $('body').children().first();
    const tag = bodyFirst.get(0)?.tagName ?? null;
    breaker = tag && !VALID_HEAD.has(tag) ? tag : null;
  }

  // ---- favicon
  const icons = $('link[rel]')
    .toArray()
    .map((el) => ({ rel: lc($(el).attr('rel')).trim(), href: ($(el).attr('href') ?? '').trim() }))
    .filter((l) => l.href && /(^|\s)(icon|shortcut icon|apple-touch-icon|apple-touch-icon-precomposed)(\s|$)/.test(l.rel));

  // ---- hreflang
  const hreflang = $('link[rel~="alternate" i][hreflang]')
    .toArray()
    .map((el) => ({ lang: ($(el).attr('hreflang') ?? '').trim(), href: ($(el).attr('href') ?? '').trim() }))
    .filter((h) => h.lang);

  // ---- URL of this page
  const params = [...u.searchParams.keys()];
  const sessionIdParam = params.find((k) => SESSION_PARAMS.test(k)) ?? null;
  const urlIssues: DocExtras['urlIssues'] = {
    underscoreInPath: /_/.test(decodeURIComponent(u.pathname).replace(/\.[a-z0-9]+$/i, '')),
    sessionIdParam,
    fragmentRoute: /^#!?\//.test(u.hash) || /^#!/.test(u.hash),
    // parameters separated by , ; or [] rather than the common key=value&key=value
    oddParamSeparators: !!u.search && (/[;,]/.test(u.search.replace(/%2c|%3b/gi, '')) || /\[|\]|%5b|%5d/i.test(u.search)),
  };

  // ---- hash-route links (content changed by URL fragment)
  const hashSamples: string[] = [];
  let hashCount = 0;
  for (const l of args.links) {
    if (!l.isInternal) continue;
    if (/^#!?\/[^\s]+/.test(l.href) || /[^#]#!?\/[^\s]+/.test(l.href)) {
      hashCount++;
      if (hashSamples.length < 3) hashSamples.push(l.href.slice(0, 100));
    }
  }

  // ---- pagination
  const relNext = ($('link[rel~="next" i]').first().attr('href') ?? '').trim() || null;
  const relPrev = ($('link[rel~="prev" i], link[rel~="previous" i]').first().attr('href') ?? '').trim() || null;
  const pageParam = ['page', 'p', 'pg', 'paged'].map((k) => u.searchParams.get(k)).find((v) => v && /^\d+$/.test(v));
  const pathPage = /\/(?:page|p)\/(\d+)\/?$/i.exec(u.pathname)?.[1];
  const pageNumber = Number(pageParam ?? pathPage ?? '') || null;
  let isFirstPageCanonical = false;
  if (pageNumber && pageNumber > 1 && args.canonicalHref) {
    try {
      const c = new URL(args.canonicalHref, finalUrl);
      const cPage = ['page', 'p', 'pg', 'paged'].map((k) => c.searchParams.get(k)).find((v) => v && /^\d+$/.test(v)) ?? /\/(?:page|p)\/(\d+)\/?$/i.exec(c.pathname)?.[1];
      isFirstPageCanonical = !cPage || Number(cPage) === 1;
      if (c.origin + c.pathname.replace(/\/$/, '') !== u.origin + u.pathname.replace(/\/$/, '') && cPage && Number(cPage) > 1) isFirstPageCanonical = false;
    } catch {
      isFirstPageCanonical = false;
    }
  }

  // ---- WebSite markup (site names)
  let webSite = false;
  let siteName: string | null = null;
  let siteUrl: string | null = null;
  const walk = (n: unknown, depth = 0) => {
    if (!n || typeof n !== 'object' || depth > 8) return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    const o = n as Record<string, unknown>;
    const t = o['@type'];
    if (t === 'WebSite' || (Array.isArray(t) && t.includes('WebSite'))) {
      webSite = true;
      if (typeof o['name'] === 'string') siteName ??= o['name'];
      if (typeof o['url'] === 'string') siteUrl ??= o['url'];
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(args.jsonLd);

  const q = externalLinkQualification($, pageHost);
  const charsetMeta = ($('meta[charset]').first().attr('charset') ?? '').trim() || /charset=([\w-]+)/i.exec($('meta[http-equiv="content-type" i]').first().attr('content') ?? '')?.[1] || null;

  return {
    viewport: ($('meta[name="viewport" i]').first().attr('content') ?? '').trim() || null,
    charset: { meta: charsetMeta, header: /charset=["']?([\w-]+)/i.exec(args.contentTypeHeader ?? '')?.[1] ?? null },
    headBreak: { breaker, displaced },
    favicon: { isHomePage: u.pathname === '/' || u.pathname === '', icons },
    hreflang,
    urlIssues,
    hashRouteLinks: { count: hashCount, samples: hashSamples },
    pagination: { relNext, relPrev, pageNumber, canonical: args.canonicalHref, isFirstPageCanonical },
    ugcLinks: q.ugc,
    paidLinks: q.paid,
    dates: dateEvidence($, args.jsonLd, now),
    siteName: { webSite, name: siteName, url: siteUrl },
    jsChangedMeta: args.rawHtml && args.rawHtml !== html ? diffMeta(args.rawHtml, html) : null,
    ...mediaEvidence($, args.jsonLd, finalUrl, args.canonicalHref),
  };
}

