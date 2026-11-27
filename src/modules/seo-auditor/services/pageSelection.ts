import { config } from '../../../config';
import { readSitemap, sitemapCandidates } from '../../scraper/services/sitemapService';
import { normalizeUrl } from '../../scraper/utils/url';
import { checkRobotsTxt } from '../scanner/robotsAndSitemap';
import { scannerDeps } from '../scanner/pageScanner';
import type { SiteSelection } from '../types/site';

/** Files that are not pages an SEO audit applies to. */
const NON_PAGE = /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|gz|xml|json|css|js|mp3|mp4|mov|avi|docx?|xlsx?|pptx?|txt|rss|atom)$/i;
/** Utility pages that say nothing about the site's SEO and are often blocked on purpose. */
const UTILITY_PATH = /\/(wp-admin|wp-login|wp-json|login|log-in|signin|sign-in|signup|sign-up|register|cart|checkout|my-account|account|admin|feed|search|cdn-cgi)(\/|$)/i;

const hostKey = (u: string) => new URL(u).hostname.replace(/^www\./, '').toLowerCase();

function clean(u: string): string | null {
  const n = normalizeUrl(u);
  if (!n) return null;
  const url = new URL(n);
  if (NON_PAGE.test(url.pathname) || UTILITY_PATH.test(url.pathname)) return null;
  return n;
}

/**
 * Picks up to `n` pages of the starting URL's site from a candidate list. Deterministic: the same inputs always give the same
 * pages. The starting URL always comes first; the rest are spread across the site's sections (first path segment) by taking
 * the shallowest page of each section in turn, so a sample covers different kinds of page instead of five near-identical ones.
 * Candidates from another host, non-page files and utility pages (login, cart, admin, feeds, search) are dropped.
 */
export function selectPages(start: string, candidates: string[], n: number): string[] {
  const startNorm = normalizeUrl(start) ?? start;
  const site = hostKey(startNorm);
  const seen = new Set<string>([startNorm.replace(/\/$/, '')]);
  const buckets = new Map<string, { url: string; depth: number }[]>();
  for (const raw of candidates) {
    const u = clean(raw);
    if (!u || hostKey(u) !== site) continue;
    const key = u.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    const parts = new URL(u).pathname.split('/').filter(Boolean);
    const bucket = parts[0]?.toLowerCase() ?? '(home)';
    const list = buckets.get(bucket) ?? [];
    list.push({ url: u, depth: parts.length });
    buckets.set(bucket, list);
  }
  for (const list of buckets.values()) list.sort((a, b) => a.depth - b.depth || a.url.localeCompare(b.url));
  const order = [...buckets.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const picked = [startNorm];
  while (picked.length < n && order.some(([, l]) => l.length)) {
    for (const [, list] of order) {
      const next = list.shift();
      if (next && picked.length < n) picked.push(next.url);
    }
  }
  return picked.slice(0, n);
}

export interface Discovered {
  urls: string[];
  /** Present when the sitemap is an index with several child sitemaps. */
  sections?: { name: string; urls: string[] }[];
  sitemapUrl: string | null;
  method: 'sitemap' | 'homepage_links' | 'none';
  note: string;
}

/** `https://x.com/sitemaps/projects-1.xml.gz` to `projects-1`. */
function sectionName(sitemapUrl: string): string {
  const file = new URL(sitemapUrl).pathname.split('/').filter(Boolean).pop() ?? sitemapUrl;
  return file.replace(/\.(xml|gz)/g, '').replace(/^sitemap[-_]?/i, '') || file;
}

/**
 * Round-robin across the child sitemaps of a sitemap index: the start page first, then one page from each section in turn
 * (sections in listed order, pages in listed order). Deterministic. Returns which sections contributed.
 */
export function selectAcrossSections(start: string, sections: { name: string; urls: string[] }[], n: number): { urls: string[]; sampled: string[] } {
  const startNorm = normalizeUrl(start) ?? start;
  const site = hostKey(startNorm);
  const seen = new Set<string>([startNorm.replace(/\/$/, '')]);
  const lists = sections.map((s) => ({
    name: s.name,
    urls: s.urls.filter((raw) => {
      const u = clean(raw);
      if (!u || hostKey(u) !== site) return false;
      const key = u.replace(/\/$/, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  }));
  const picked = [startNorm];
  const sampled = new Set<string>();
  for (let round = 0; picked.length < n && lists.some((l) => l.urls.length > round); round++) {
    for (const l of lists) {
      const u = l.urls[round];
      if (u && picked.length < n) {
        picked.push(clean(u)!);
        sampled.add(l.name);
      }
    }
  }
  return { urls: picked, sampled: lists.map((l) => l.name).filter((x) => sampled.has(x)) };
}

/** Test seam: replace discovery without touching the network. */
export const siteDeps: { discover: (startUrl: string) => Promise<Discovered> } = { discover: discoverCandidates };

/** Reads the site's sitemap (robots.txt Sitemap: lines, then the usual locations); with no usable sitemap, falls back to the start page's own links. */
export async function discoverCandidates(startUrl: string): Promise<Discovered> {
  const origin = new URL(startUrl).origin;
  const robots = await checkRobotsTxt(startUrl, 10000);
  const tried: string[] = [];
  for (const sm of sitemapCandidates(origin, robots.sitemaps).slice(0, 4)) {
    tried.push(sm);
    const res = await readSitemap(sm, {
      maxUrls: Math.max(config.audit.siteSitemapMaxUrls, 1000),
      maxSitemaps: Math.max(config.audit.siteSitemapMaxFiles, 25),
      perChildMaxUrls: 100,
      timeoutMs: 10000,
    });
    const sections = (res.sections ?? []).filter((x) => x.urls.length).map((x) => ({ name: sectionName(x.sitemap), urls: x.urls }));
    if (res.urls.length) return { urls: res.urls, sections: sections.length > 1 ? sections : undefined, sitemapUrl: sm, method: 'sitemap', note: `Pages were taken from the sitemap ${sm} (${res.urls.length} URLs listed).` };
  }
  try {
    const result = await scannerDeps.scrape(startUrl, { timeoutMs: config.audit.fetchTimeoutMs });
    const links = result.page.links.items.filter((l) => l.isInternal && !l.brokenCandidate).map((l) => l.href);
    if (links.length) return { urls: links, sitemapUrl: null, method: 'homepage_links', note: 'No usable sitemap was found, so pages were taken from the links on the starting page.' };
  } catch {
    /* fall through to "none" */
  }
  return { urls: [], sitemapUrl: null, method: 'none', note: 'No sitemap was found and the starting page offered no internal links, so only the starting page was audited.' };
}

/** Chooses the sample for a one-URL request. */
export async function chooseSiteSample(startUrl: string, pages: number): Promise<{ urls: string[]; selection: SiteSelection }> {
  const found = await siteDeps.discover(startUrl);
  let urls: string[];
  let sectionNote = '';
  if (found.sections && found.sections.length > 1) {
    const r = selectAcrossSections(startUrl, found.sections, pages);
    urls = r.urls;
    sectionNote = ` The sitemap lists ${found.sections.length} sections; pages were sampled round-robin from ${r.sampled.length} of them (${r.sampled.join(', ') || 'none'}).`;
  } else {
    urls = selectPages(startUrl, found.urls, pages);
  }
  const method = found.method === 'none' ? ('start_only' as const) : found.method;
  const short = urls.length < pages ? ` Only ${urls.length} page${urls.length === 1 ? '' : 's'} could be found (${pages} requested).` : '';
  return { urls, selection: { method, sitemapUrl: found.sitemapUrl, candidatesConsidered: found.urls.length, note: `${found.note}${sectionNote}${short}` } };
}
