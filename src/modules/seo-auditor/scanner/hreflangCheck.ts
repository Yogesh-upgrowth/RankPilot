import { load } from 'cheerio';
import { safeFetch } from '../../scraper/utils/safeHttp';
import { normalizeUrl } from '../../scraper/utils/url';
import type { HreflangReturnEvidence } from '../types';

const MAX_ALTERNATES = 4;

const sameUrl = (a: string, b: string) => (normalizeUrl(a) ?? a).replace(/\/$/, '') === (normalizeUrl(b) ?? b).replace(/\/$/, '');

/**
 * Google: "If page X links to page Y, page Y must link back to page X", otherwise the annotations may be ignored. Fetches at most
 * MAX_ALTERNATES alternate URLs (other than this page) through the SSRF-protected fetcher and looks for the link back.
 * A page that cannot be fetched is reported as unverified, never as a missing return link.
 */
export async function checkHreflangReturnLinks(pageUrl: string, annotations: { lang: string; href: string }[], timeoutMs: number): Promise<HreflangReturnEvidence> {
  const targets: { lang: string; href: string }[] = [];
  for (const a of annotations) {
    let abs: string;
    try {
      abs = new URL(a.href, pageUrl).toString();
    } catch {
      continue;
    }
    if (sameUrl(abs, pageUrl) || a.lang.toLowerCase() === 'x-default') continue;
    if (!targets.some((t) => sameUrl(t.href, abs))) targets.push({ lang: a.lang, href: abs });
  }
  const checked: HreflangReturnEvidence['checked'] = [];
  for (const t of targets.slice(0, MAX_ALTERNATES)) {
    try {
      const res = await safeFetch(t.href, { timeoutMs, maxBytes: 600_000, maxRedirects: 3 });
      if (res.status !== 200 || !/html/i.test(res.contentType ?? 'html')) {
        checked.push({ lang: t.lang, url: t.href, status: 'unverified', note: `HTTP ${res.status}` });
        continue;
      }
      const $ = load(res.body);
      const back = $('link[rel~="alternate" i][hreflang]')
        .toArray()
        .some((el) => {
          try {
            return sameUrl(new URL(($(el).attr('href') ?? '').trim(), res.finalUrl).toString(), pageUrl);
          } catch {
            return false;
          }
        });
      if (!back && !$('link[rel~="alternate" i][hreflang]').length) {
        // No annotations at all in the plain HTML: on an app shell they may be added by JavaScript, which this plain request cannot see
        const words = $('body').clone().find('script,style,noscript,template').remove().end().text().split(/s+/).filter(Boolean).length;
        if (words < 100) {
          checked.push({ lang: t.lang, url: t.href, status: 'unverified', note: 'the page needs JavaScript to show its content, so any hreflang links it adds could not be seen' });
          continue;
        }
      }
      checked.push({ lang: t.lang, url: t.href, status: back ? 'returns' : 'missing' });
    } catch (err) {
      checked.push({ lang: t.lang, url: t.href, status: 'unverified', note: (err as Error).message.slice(0, 80) });
    }
  }
  return { checked, notChecked: Math.max(0, targets.length - MAX_ALTERNATES) };
}
