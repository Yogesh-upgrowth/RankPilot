import { normalizeUrl } from '../../scraper/utils/url';
import type { SitemapAnalysis } from '../types';

const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
const same = (a: string, b: string) => (normalizeUrl(a) ?? a).replace(/\/$/, '') === (normalizeUrl(b) ?? b).replace(/\/$/, '');

/**
 * Reads one XML sitemap or sitemap index and measures it against the sitemaps protocol limits and Google's extension requirements
 * (<video:video> needs thumbnail_loc, title, description and content_loc or player_loc; <image:image> needs image:loc; at most
 * 1,000 images per <url>; a sitemap holds at most 50,000 URLs and 50MB). Pure: no network.
 */
export function analyzeSitemapXml(xml: string, opts: { host: string; pageUrls: string[]; bytes: number }): SitemapAnalysis & { childSitemaps: string[] } {
  const isIndex = /<sitemapindex\b/i.test(xml);
  const encoding = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(xml)?.[1] ?? null;
  const childSitemaps: string[] = [];
  if (isIndex) for (const m of xml.matchAll(/<sitemap\b[^>]*>([\s\S]*?)<\/sitemap>/gi)) {
    const loc = /<loc\b[^>]*>([\s\S]*?)<\/loc>/i.exec(m[1]!)?.[1];
    if (loc) childSitemaps.push(decode(loc));
  }
  let urlCount = 0;
  let relativeUrls = 0;
  let otherHostUrls = 0;
  let listsPage = false;
  let videoEntries = 0;
  let maxImagesPerUrl = 0;
  const videoIncomplete: { loc: string; missing: string[] }[] = [];
  const host = opts.host.replace(/^www\./, '').toLowerCase();
  for (const m of xml.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/gi)) {
    urlCount++;
    const body = m[1]!;
    const loc = decode(/<loc\b[^>]*>([\s\S]*?)<\/loc>/i.exec(body)?.[1] ?? '');
    if (!loc) continue;
    if (!/^https?:\/\//i.test(loc)) relativeUrls++;
    else {
      try {
        if (new URL(loc).hostname.replace(/^www\./, '').toLowerCase() !== host) otherHostUrls++;
      } catch {
        relativeUrls++;
      }
      if (!listsPage && opts.pageUrls.some((p) => same(p, loc))) listsPage = true;
    }
    const images = (body.match(/<image:image\b/gi) ?? []).length;
    if (images > maxImagesPerUrl) maxImagesPerUrl = images;
    for (const v of body.matchAll(/<video:video\b[^>]*>([\s\S]*?)<\/video:video>/gi)) {
      videoEntries++;
      const vb = v[1]!;
      const missing: string[] = [];
      for (const tag of ['thumbnail_loc', 'title', 'description']) if (!new RegExp(`<video:${tag}\\b[^>]*>\\s*\\S`, 'i').test(vb)) missing.push(`video:${tag}`);
      if (!/<video:content_loc\b[^>]*>\s*\S/i.test(vb) && !/<video:player_loc\b[^>]*>\s*\S/i.test(vb)) missing.push('video:content_loc or video:player_loc');
      if (missing.length && videoIncomplete.length < 5) videoIncomplete.push({ loc: loc.slice(0, 100), missing });
    }
  }
  return { isIndex, bytes: opts.bytes, urlCount, relativeUrls, otherHostUrls, listsPage, videoEntries, videoIncomplete, maxImagesPerUrl, encoding, childSitemaps, childrenRead: 0, childrenTotal: childSitemaps.length, childProblems: [], truncated: false };
}
