import robotsParser from 'robots-parser';
import { config } from '../../../config';
import { FetchError } from '../../../shared/errors';
import { safeFetch } from '../../scraper/utils/safeHttp';
import type { RobotsTxtEvidence, SitemapEvidence } from '../types';
import { analyzeSitemapXml } from './sitemapAnalysis';

/**
 * Reads /robots.txt for the page's origin and evaluates the audited URL for the Googlebot user agent.
 * HTTP semantics follow Google's documentation of robots.txt fetching: 2xx = parse; 4xx = no restrictions;
 * 5xx or network failure = cannot be evaluated (reported as such, never guessed).
 */
export async function checkRobotsTxt(pageUrl: string, timeoutMs: number, assets?: { images: string[]; videos: string[] }): Promise<RobotsTxtEvidence> {
  const origin = new URL(pageUrl).origin;
  const robotsUrl = `${origin}/robots.txt`;
  try {
    const res = await safeFetch(robotsUrl, { timeoutMs, maxBytes: 512 * 1024, accept: 'text/plain,*/*;q=0.5', userAgent: config.crawl.userAgent });
    if (res.status >= 500) return { url: robotsUrl, status: 'server_error', httpStatus: res.status, allowedForGooglebot: null, sitemaps: [], error: `robots.txt returned HTTP ${res.status}` };
    if (res.status >= 400) return { url: robotsUrl, status: 'not_found', httpStatus: res.status, allowedForGooglebot: true, sitemaps: [] };
    const robots = robotsParser(robotsUrl, res.body);
    const allowed = robots.isAllowed(pageUrl, 'Googlebot');
    // Image and video files are fetched by their own crawlers; each follows its own robots.txt group (falling back to the Googlebot group).
    // Only files on this origin are judged: a file on another host is governed by that host's robots.txt.
    const sameOrigin = (u: string) => u.startsWith(`${origin}/`);
    const blockedFor = (urls: string[], agent: string) => {
      const mine = [...new Set(urls)].filter(sameOrigin);
      // Google's media crawlers use their own group when robots.txt has one and otherwise follow the Googlebot group (robots-parser alone would fall back to *).
      const hasOwnGroup = new RegExp(`^\\s*user-agent\\s*:\\s*${agent}\\s*$`, 'im').test(res.body);
      const who = hasOwnGroup ? agent : 'Googlebot';
      return { checked: mine.length, blocked: mine.filter((u) => robots.isAllowed(u, who) === false).slice(0, 5) };
    };
    const mediaAccess = assets ? { images: blockedFor(assets.images, 'Googlebot-Image'), videos: blockedFor(assets.videos, 'Googlebot-Video') } : undefined;
    return { url: robotsUrl, status: 'ok', httpStatus: res.status, allowedForGooglebot: allowed ?? true, sitemaps: robots.getSitemaps().slice(0, 10), ...(mediaAccess ? { mediaAccess } : {}) };
  } catch (err) {
    const message = (err as Error).message;
    return { url: robotsUrl, status: err instanceof FetchError && err.kind === 'timeout' ? 'unreachable' : 'unreachable', httpStatus: null, allowedForGooglebot: null, sitemaps: [], error: message };
  }
}

/** Looks for a sitemap referenced from robots.txt, else at /sitemap.xml. Reports presence only. */
/** Largest sitemap (uncompressed) that is read and analysed. Google's limit is 50MB; a bigger file is reported as read-in-part. */
const SITEMAP_READ_BYTES = 6 * 1024 * 1024;
const CHILD_SITEMAPS_READ = 3;

async function readSitemap(url: string, timeoutMs: number): Promise<{ status: number; body: string; truncated: boolean }> {
  try {
    const res = await safeFetch(url, { timeoutMs, maxBytes: SITEMAP_READ_BYTES, accept: 'application/xml,text/xml,*/*;q=0.5', statusOnly: false });
    return { status: res.status, body: res.body, truncated: false };
  } catch (e) {
    // a large sitemap exceeds the read cap but its existence is established by the successful response start
    if (e instanceof FetchError && e.kind === 'too_large') return { status: 200, body: '<urlset', truncated: true };
    throw e;
  }
}

/**
 * Looks for a sitemap referenced from robots.txt, else at /sitemap.xml, and measures it: size and URL limits, absolute URLs,
 * video / image extension tags and whether the audited page is listed. A sitemap index is followed for up to three child sitemaps.
 */
export async function checkSitemap(pageUrl: string, robots: RobotsTxtEvidence, timeoutMs: number, pageUrls: string[] = [pageUrl]): Promise<SitemapEvidence> {
  const origin = new URL(pageUrl).origin;
  const host = new URL(pageUrl).hostname;
  const candidates = [...robots.sitemaps, `${origin}/sitemap.xml`];
  const unique = [...new Set(candidates)].slice(0, 3);
  const checked: string[] = [];
  for (const c of unique) {
    checked.push(c);
    try {
      const res = await readSitemap(c, timeoutMs);
      if (res.status !== 200 || !/<(urlset|sitemapindex)\b/i.test(res.body)) continue;
      if (res.truncated) return { found: true, url: c, checked, analysis: { isIndex: false, bytes: SITEMAP_READ_BYTES, urlCount: 0, relativeUrls: 0, otherHostUrls: 0, listsPage: false, videoEntries: 0, videoIncomplete: [], maxImagesPerUrl: 0, encoding: null, childrenRead: 0, childrenTotal: 0, childProblems: [], truncated: true } };
      const { childSitemaps, ...analysis } = analyzeSitemapXml(res.body, { host, pageUrls, bytes: Buffer.byteLength(res.body) });
      if (analysis.isIndex) {
        for (const child of childSitemaps.slice(0, CHILD_SITEMAPS_READ)) {
          checked.push(child);
          try {
            const cr = await readSitemap(child, timeoutMs);
            if (cr.truncated) {
              analysis.truncated = true;
              continue;
            }
            if (cr.status !== 200) {
              analysis.childProblems.push({ url: child, status: cr.status });
              continue;
            }
            const a = analyzeSitemapXml(cr.body, { host, pageUrls, bytes: Buffer.byteLength(cr.body) });
            analysis.childrenRead++;
            analysis.urlCount += a.urlCount;
            analysis.relativeUrls += a.relativeUrls;
            analysis.otherHostUrls += a.otherHostUrls;
            analysis.listsPage ||= a.listsPage;
            analysis.videoEntries += a.videoEntries;
            analysis.videoIncomplete.push(...a.videoIncomplete.slice(0, 5 - analysis.videoIncomplete.length));
            analysis.maxImagesPerUrl = Math.max(analysis.maxImagesPerUrl, a.maxImagesPerUrl);
            analysis.bytes = Math.max(analysis.bytes, a.bytes);
            analysis.encoding ??= a.encoding;
          } catch {
            analysis.childProblems.push({ url: child, status: null });
          }
        }
      }
      return { found: true, url: c, checked, analysis };
    } catch {
      /* try next candidate */
    }
  }
  return { found: false, url: null, checked, note: 'No sitemap was found in robots.txt or at /sitemap.xml. A sitemap is optional.' };
}
