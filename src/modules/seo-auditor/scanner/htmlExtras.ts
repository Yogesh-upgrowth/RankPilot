import { load, type CheerioAPI } from 'cheerio';
import { hostOf } from '../../scraper/utils/url';
import type { HtmlExtras } from '../types';
import { DATE_META, LABELLED_DATE, VISIBLE_DATE } from './dates';

const AD_SELECTORS = 'ins.adsbygoogle, [id^="google_ads"], [id*="div-gpt-ad"], iframe[src*="doubleclick.net"], iframe[src*="googlesyndication"], [class*="ad-slot"], [class*="ad-container"], [data-ad-slot]';
const HIDE_STYLE = /(display\s*:\s*none|(?<!backface-)visibility\s*:\s*hidden|font-size\s*:\s*0(px|em|rem|%)?\s*(;|$)|opacity\s*:\s*0(\.0+)?\s*(;|$)|text-indent\s*:\s*-\d{3,}|(left|top)\s*:\s*-\d{4,}px)/i;
/** Containers that legitimately hide content until the user interacts (tabs, menus, modals, accordions): not flagged. */
const LEGIT_HIDDEN = /(modal|dialog|menu|dropdown|drawer|tab|accordion|collapse|popover|tooltip|toast|cookie|consent|skip|sr-only|visually-hidden|screen-reader|slide|slider|carousel|swiper|splide|flickity|card|flip|toggle|expand|faq|panel|step|wizard|stepper)/i;



const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const attr = ($: CheerioAPI, sel: string, a = 'content') => {
  const v = $(sel).first().attr(a);
  return v && v.trim() ? v.trim() : null;
};

function jsonLdNodes(jsonLd: unknown[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (n: unknown, depth = 0) => {
    if (!n || typeof n !== 'object' || depth > 6) return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    const o = n as Record<string, unknown>;
    out.push(o);
    if (Array.isArray(o['@graph'])) walk(o['@graph'], depth + 1);
  };
  walk(jsonLd);
  return out;
}

function authorFromJsonLd(nodes: Record<string, unknown>[]): string | null {
  for (const n of nodes) {
    const a = n['author'];
    const pick = (v: unknown): string | null => {
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const name = (v as Record<string, unknown>)['name'];
        if (typeof name === 'string' && name.trim()) return name.trim();
      }
      if (Array.isArray(v)) for (const x of v) { const r = pick(x); if (r) return r; }
      return null;
    };
    const r = pick(a);
    if (r) return r;
  }
  return null;
}

const lastSegment = (u: string) => u.split(/[/#]/).filter(Boolean).pop() ?? u;

/**
 * Evidence that Module 1's extractors do not provide: authorship and dates, snippet controls in markup, microdata/RDFa,
 * inline-hidden content, ad markers, lazy-load markup, meta refresh. Purely derived from the HTML; nothing is guessed.
 */
export function extractHtmlExtras(html: string, finalUrl: string, jsonLd: unknown[], readabilityByline: string | null, canonicalHeader: string | null): HtmlExtras {
  const $ = load(html);
  const nodes = jsonLdNodes(jsonLd);
  const host = hostOf(finalUrl)?.replace(/^www\./, '') ?? '';

  // ---- author
  let author: string | null = null;
  let authorSource: string | null = null;
  const tryAuthor = (v: string | null, src: string) => {
    if (!author && v) {
      author = clean(v).slice(0, 200);
      authorSource = src;
    }
  };
  tryAuthor(attr($, 'meta[name="author"]'), 'meta[name=author]');
  tryAuthor(authorFromJsonLd(nodes), 'JSON-LD author');
  tryAuthor(attr($, 'meta[property="article:author"]'), 'meta[property=article:author]');
  tryAuthor(clean($('[itemprop="author"]').first().text()) || null, 'microdata author');
  tryAuthor(clean($('a[rel~="author"], [rel="author"]').first().text()) || null, 'rel=author');
  tryAuthor(clean($('[class*="byline"], [class*="author-name"], [class*="post-author"], .author').first().text()).slice(0, 120) || null, 'byline element');
  tryAuthor(readabilityByline, 'main-content byline');

  // ---- dates
  let datePublished: string | null = null;
  let dateModified: string | null = null;
  let dateSource: string | null = null;
  const setPub = (v: string | null, s: string) => {
    if (!datePublished && v) {
      datePublished = v.slice(0, 40);
      dateSource ??= s;
    }
  };
  const setMod = (v: string | null, s: string) => {
    if (!dateModified && v) {
      dateModified = v.slice(0, 40);
      dateSource ??= s;
    }
  };
  for (const n of nodes) {
    if (typeof n['datePublished'] === 'string') setPub(n['datePublished'] as string, 'JSON-LD datePublished');
    if (typeof n['dateModified'] === 'string') setMod(n['dateModified'] as string, 'JSON-LD dateModified');
  }
  setPub(attr($, 'meta[property="article:published_time"]') ?? attr($, 'meta[name="date"]') ?? attr($, 'meta[itemprop="datePublished"]') ?? attr($, 'meta[name="publish-date"]'), 'meta tag');
  setMod(attr($, 'meta[property="article:modified_time"]') ?? attr($, 'meta[property="og:updated_time"]') ?? attr($, 'meta[itemprop="dateModified"]'), 'meta tag');
  const timeEl = $('article time[datetime], main time[datetime], time[datetime]').first();
  setPub(timeEl.attr('datetime') ?? null, '<time datetime>');
  setPub($('[itemprop="datePublished"]').first().attr('content') ?? $('[itemprop="datePublished"]').first().attr('datetime') ?? null, 'microdata datePublished');
  // Other meta spellings seen in the wild (og:article:*, DC.date.*, pubdate, ...): the value, not the exact name, is what matters.
  $('meta').each((_, el) => {
    const key = ($(el).attr('property') ?? $(el).attr('name') ?? $(el).attr('itemprop') ?? '').toLowerCase().trim();
    const v = $(el).attr('content')?.trim();
    if (!v || !DATE_META.test(key) || !/\d{4}/.test(v)) return;
    if (/modif|updated/.test(key)) setMod(v, `meta ${key}`);
    else setPub(v, `meta ${key}`);
  });
  // A visible date: first in elements that are clearly date elements, then near the top of the main content.
  if (!datePublished && !dateModified) {
    // "Last updated 2025-12-10", "Published on March 3, 2021": a date introduced by such a phrase is the article date wherever it sits.
    const bodyText = clean($('body').clone().find('script,style,noscript,template').remove().end().text()).slice(0, 250000);
    const labelled = LABELLED_DATE.exec(bodyText);
    if (labelled) {
      if (/updated|modified|reviewed/i.test(labelled[1]!)) setMod(labelled[2]!, 'visible "' + labelled[1]!.toLowerCase() + '" text');
      else setPub(labelled[2]!, 'visible "' + labelled[1]!.toLowerCase() + '" text');
    }
  }
  if (!datePublished && !dateModified) {
    const dated = $('[class*="date" i], [class*="publish" i], [class*="updated" i], [class*="posted" i], [class*="timestamp" i], [id*="date" i]')
      .map((_, el) => clean($(el).text()).slice(0, 80))
      .get()
      .find((t) => t.length <= 60 && VISIBLE_DATE.test(t));
    if (dated) setPub(VISIBLE_DATE.exec(dated)![0], 'visible date element');
    else {
      const topRoot = $('main, article, [role="main"]').first().length ? $('main, article, [role="main"]').first() : $('body');
      const top = clean(topRoot.clone().find('script,style,nav,header,footer,aside,noscript').remove().end().text()).slice(0, 1500);
      const m = VISIBLE_DATE.exec(top);
      if (m) setPub(m[0], 'visible date text near the top');
    }
  }

  // ---- robots-related markup
  const refreshRaw = attr($, 'meta[http-equiv="refresh" i]');
  let metaRefresh: HtmlExtras['metaRefresh'] = null;
  if (refreshRaw) {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(?:[;,]\s*(?:url\s*=\s*)?['"]?([^'"]*)['"]?)?\s*$/i.exec(refreshRaw);
    metaRefresh = { delaySeconds: m ? Number.parseFloat(m[1]!) : 0, url: m?.[2]?.trim() || null };
  }
  // Only data-nosnippet inside the main content counts: sidebars, tables of contents and footers are not what an AI feature quotes.
  const nsRoot = $('main, article, [role="main"]').first();
  let nsElements = 0;
  let nsWords = 0;
  $('[data-nosnippet]').each((_, el) => {
    const $el = $(el);
    if ($el.closest('nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [role="complementary"]').length) return;
    if (nsRoot.length && !nsRoot.find(el).length && !$el.is(nsRoot)) return;
    nsElements++;
    nsWords += words(clean($el.text()));
  });

  // ---- microdata / RDFa
  const microdata = new Set<string>();
  $('[itemtype]').each((_, el) => {
    for (const t of ($(el).attr('itemtype') ?? '').split(/\s+/)) if (t) microdata.add(lastSegment(t));
  });
  const rdfa = new Set<string>();
  $('[typeof]').each((_, el) => {
    for (const t of ($(el).attr('typeof') ?? '').split(/\s+/)) if (t) rdfa.add(t.replace(/^.*:/, ''));
  });

  // ---- inline hidden content
  const hidden = { elements: 0, wordsHidden: 0, linksHidden: 0, samples: [] as string[] };
  $('[style]').each((_, el) => {
    const style = $(el).attr('style') ?? '';
    if (!HIDE_STYLE.test(style)) return;
    // Animation start states are not hidden text: scroll-reveal libraries set "opacity:0" together with a transform / transition / filter,
    // and flip cards use backface-visibility. Content that is only ever invisible has none of these.
    const hidesOnlyByOpacity = !/(display\s*:\s*none|(?<!backface-)visibility\s*:\s*hidden|font-size\s*:\s*0|text-indent|(left|top)\s*:\s*-\d{4,}px)/i.test(style);
    if (hidesOnlyByOpacity && /(transform|transition|translate|scale|filter|animation|backface-visibility)/i.test(style)) return;
    const $el = $(el);
    if ($el.closest('noscript, template, script, style, [aria-hidden="true"], [role="tabpanel"], [role="dialog"], [aria-modal]').length) return;
    const ctx = `${$el.attr('class') ?? ''} ${$el.attr('id') ?? ''} ${$el.parents().slice(0, 4).map((_i, p) => `${$(p).attr('class') ?? ''} ${$(p).attr('id') ?? ''}`).get().join(' ')}`;
    if (LEGIT_HIDDEN.test(ctx)) return;
    const text = clean($el.text());
    const w = words(text);
    if (w === 0) return;
    hidden.elements++;
    hidden.wordsHidden += w;
    hidden.linksHidden += $el.find('a[href]').length;
    if (hidden.samples.length < 3) hidden.samples.push(text.slice(0, 120));
  });

  // ---- images, lazy loading, video, ads
  let lazy = 0;
  $('img').each((_, el) => {
    const $i = $(el);
    const src = ($i.attr('src') ?? '').trim();
    const hasReal = !!src && !src.startsWith('data:');
    const hasSrcset = !!($i.attr('srcset') ?? '').trim();
    // An <img> with no usable URL in the HTML (no src, no srcset, no <picture> source) only gets one when JavaScript runs, whatever
    // custom attribute (data-src, data-lazy-src, data-default-src, ...) the site keeps the real address in.
    if (!hasReal && !hasSrcset && !$i.closest('picture').find('source[srcset]').length && !$i.closest('noscript').length) lazy++;
  });
  const imageCount = $('img').length;
  const videoEmbeds = $('video, iframe[src*="youtube.com"], iframe[src*="youtube-nocookie.com"], iframe[src*="youtu.be"], iframe[src*="vimeo.com"]').length;
  const adMarkers = $(AD_SELECTORS).length;

  // ---- external links in the main content block
  const root = $('main, article, [role="main"]').first().length ? $('main, article, [role="main"]').first() : $('body');
  const rootClone = root.clone();
  rootClone.find('nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], script, style, noscript').remove();
  let mainExternal = 0;
  rootClone.find('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!/^https?:\/\//i.test(href)) return;
    const h = hostOf(href)?.replace(/^www\./, '');
    if (h && h !== host) mainExternal++;
  });

  return {
    author,
    authorSource,
    datePublished,
    dateModified,
    dateSource,
    ogType: attr($, 'meta[property="og:type"]'),
    googlebotMeta: attr($, 'meta[name="googlebot" i]'),
    metaRefresh,
    dataNoSnippet: { elements: nsElements, wordsInside: nsWords },
    microdataTypes: [...microdata],
    rdfaTypes: [...rdfa],
    hiddenInline: hidden,
    adMarkers,
    lazyImagesWithoutSrc: lazy,
    imageCount,
    videoEmbeds,
    mainContentExternalLinks: mainExternal,
    firstParagraph: '',
    canonicalHeader,
    canonicalHrefs: [
      ...new Set(
        $('link[rel]')
          .filter((_, el) => ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))
          .map((_, el) => ($(el).attr('href') ?? '').trim())
          .get(),
      ),
    ],
  };
}
