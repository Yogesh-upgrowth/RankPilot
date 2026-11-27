/** Reads the <loc> entries of a sitemap or sitemap index. Pure: no network. */
export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const locs: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s][^<\]]*?)\s*(?:\]\]>)?\s*<\/loc>/gi)) {
    const v = m[1]!.replace(/&amp;/g, '&').trim();
    if (/^https?:\/\//i.test(v)) locs.push(v);
  }
  return isIndex ? { urls: [], sitemaps: locs } : { urls: locs, sitemaps: [] };
}

/** One canonical spelling per page so a sitemap URL and a Search Console URL match: no hash, no trailing slash (except the root), lower-case host. */
export function normalizeUrl(u: string): string | null {
  try {
    const x = new URL(u);
    if (x.protocol !== 'http:' && x.protocol !== 'https:') return null;
    x.hash = '';
    x.hostname = x.hostname.toLowerCase();
    if (x.pathname.length > 1) x.pathname = x.pathname.replace(/\/+$/, '') || '/';
    return x.toString();
  } catch {
    return null;
  }
}

/** Whether a URL belongs to a Search Console property ("sc-domain:example.com" covers every subdomain; a URL-prefix property covers that prefix). */
export function inProperty(url: string, siteUrl: string): boolean {
  try {
    if (siteUrl.startsWith('sc-domain:')) {
      const d = siteUrl.slice('sc-domain:'.length).toLowerCase();
      const h = new URL(url).hostname.toLowerCase();
      return h === d || h.endsWith(`.${d}`);
    }
    return url.toLowerCase().startsWith(siteUrl.toLowerCase());
  } catch {
    return false;
  }
}
