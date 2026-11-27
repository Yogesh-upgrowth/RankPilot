import type { CheerioAPI } from 'cheerio';
import type { HreflangEntry, SeoMeta } from '../types';
import { normalizeWhitespace, parseHttpUrl } from '../utils/url';

/** Case-insensitive meta lookup by name or property. Returns the first non-missing content value. */
export function metaContent($: CheerioAPI, key: string): string | null {
  const wanted = key.toLowerCase();
  let found: string | null = null;
  $('meta').each((_, el) => {
    if (found !== null) return;
    const name = ($(el).attr('name') ?? $(el).attr('property') ?? '').toLowerCase();
    if (name === wanted) found = $(el).attr('content') ?? '';
  });
  return found;
}

export function resolveBase($: CheerioAPI, pageUrl: string): string {
  const baseHref = $('base[href]').first().attr('href');
  if (baseHref) {
    const u = parseHttpUrl(baseHref, pageUrl);
    if (u) return u.toString();
  }
  return pageUrl;
}

function resolve(href: string | undefined, base: string): string | null {
  if (!href) return null;
  const u = parseHttpUrl(href, base);
  return u ? u.toString() : null;
}

export function extractSeo($: CheerioAPI, pageUrl: string, xRobotsTag: string | null): SeoMeta {
  const base = resolveBase($, pageUrl);

  const titleText = $('head title').first().text() || $('title').first().text();
  const title = titleText ? normalizeWhitespace(titleText) : $('title').length ? '' : null;

  const desc = metaContent($, 'description');
  const metaDescription = desc === null ? null : normalizeWhitespace(desc);

  const canonicalHref = $('link[rel]')
    .filter((_, el) => ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))
    .first()
    .attr('href');
  const canonical = resolve(canonicalHref, base);

  const robotsRaw = [metaContent($, 'robots'), metaContent($, 'googlebot')].filter((v): v is string => !!v).join(', ') || null;
  const directives = `${robotsRaw ?? ''},${xRobotsTag ?? ''}`.toLowerCase();

  const hreflang: HreflangEntry[] = [];
  $('link[rel="alternate"][hreflang]').each((_, el) => {
    const href = resolve($(el).attr('href'), base);
    const lang = $(el).attr('hreflang');
    if (href && lang) hreflang.push({ lang: lang.trim(), href });
  });

  const sitemapRefs: string[] = [];
  $('link[rel="sitemap"]').each((_, el) => {
    const href = resolve($(el).attr('href'), base);
    if (href) sitemapRefs.push(href);
  });

  const charset = $('meta[charset]').first().attr('charset') ?? /charset=([\w-]+)/i.exec($('meta[http-equiv="Content-Type" i]').attr('content') ?? '')?.[1] ?? null;

  return {
    title,
    metaDescription,
    canonical,
    lang: $('html').attr('lang')?.trim() || null,
    robots: {
      raw: robotsRaw,
      noindex: /\bnoindex\b|\bnone\b/.test(directives),
      nofollow: /\bnofollow\b|\bnone\b/.test(directives),
      headerRaw: xRobotsTag,
    },
    viewport: metaContent($, 'viewport'),
    charset,
    isHttps: new URL(pageUrl).protocol === 'https:',
    hreflang,
    sitemapRefs,
  };
}
