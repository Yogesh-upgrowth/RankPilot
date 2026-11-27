import { XMLParser } from 'fast-xml-parser';
import { config } from '../../../config';
import { logger } from '../../../shared/logger';
import { safeFetch } from '../utils/safeHttp';
import { normalizeUrl } from '../utils/url';

const parser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, trimValues: true });
const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export interface SitemapResult {
  urls: string[];
  sitemapsRead: string[];
  errors: string[];
  /** URLs per child sitemap, only for sitemaps reached through a sitemap index. */
  sections?: { sitemap: string; urls: string[] }[];
}

/** Parses sitemap.xml / sitemap index files (nested, bounded), including .xml.gz. */
export async function readSitemap(
  sitemapUrl: string,
  opts: { maxUrls: number; maxSitemaps?: number; timeoutMs?: number; perChildMaxUrls?: number },
): Promise<SitemapResult> {
  const maxSitemaps = opts.maxSitemaps ?? 50;
  const result: SitemapResult = { urls: [], sitemapsRead: [], errors: [] };
  const seenSitemaps = new Set<string>();
  const seenUrls = new Set<string>();
  const queue = [sitemapUrl];
  const children = new Set<string>();
  const sections: { sitemap: string; urls: string[] }[] = [];

  while (queue.length && result.sitemapsRead.length < maxSitemaps && result.urls.length < opts.maxUrls) {
    const current = queue.shift()!;
    if (seenSitemaps.has(current)) continue;
    seenSitemaps.add(current);
    try {
      const res = await safeFetch(current, {
        timeoutMs: opts.timeoutMs ?? config.crawl.requestTimeoutMs,
        maxBytes: 50 * 1024 * 1024,
        accept: 'application/xml,text/xml,*/*;q=0.5',
      });
      if (res.status >= 400) {
        result.errors.push(`${current}: HTTP ${res.status}`);
        continue;
      }
      const doc = parser.parse(res.body);
      result.sitemapsRead.push(current);

      for (const sm of asArray(doc?.sitemapindex?.sitemap)) {
        if (typeof sm?.loc === 'string') {
          queue.push(sm.loc.trim());
          children.add(sm.loc.trim());
        }
      }
      const section = children.has(current) ? { sitemap: current, urls: [] as string[] } : null;
      if (section) sections.push(section);
      for (const u of asArray(doc?.urlset?.url)) {
        const loc = typeof u === 'string' ? u : u?.loc;
        if (typeof loc !== 'string') continue;
        const norm = normalizeUrl(loc);
        if (norm && !seenUrls.has(norm)) {
          seenUrls.add(norm);
          result.urls.push(norm);
          section?.urls.push(norm);
          if (result.urls.length >= opts.maxUrls) break;
          if (section && opts.perChildMaxUrls && section.urls.length >= opts.perChildMaxUrls) break;
        }
      }
    } catch (err) {
      logger.debug({ sitemap: current, err: (err as Error).message }, 'sitemap read failed');
      result.errors.push(`${current}: ${(err as Error).message}`);
    }
  }
  if (sections.length) result.sections = sections;
  return result;
}

/** Candidate sitemap locations for a domain: robots.txt Sitemap: lines first, then /sitemap.xml and /sitemap_index.xml. */
export function sitemapCandidates(origin: string, fromRobots: string[]): string[] {
  return [...new Set([...fromRobots, `${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`])];
}
