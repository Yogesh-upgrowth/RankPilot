import { config } from '../../../config';
import { AppError, FetchError } from '../../../shared/errors';
import { extractPage } from '../../scraper/extractors';
import { FirecrawlProvider } from '../../scraper/providers/firecrawlProvider';
import { services } from '../../scraper/services/container';
import type { ExtractedPage } from '../../scraper/types';
import { safeFetch } from '../../scraper/utils/safeHttp';
import { detectBlock } from '../../seo-auditor/scanner/pageScanner';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import type { FetchStatus } from '../types';

export interface FetchedPage {
  status: Exclude<FetchStatus, 'pending' | 'skipped_budget'>;
  detail: string | null;
  provider: 'fetch' | 'firecrawl' | null;
  httpStatus: number | null;
  finalUrl: string | null;
  page: ExtractedPage | null;
  creditsUsed: number;
}

const HTML = /(text\/html|application\/xhtml\+xml)/i;
const BLOCKED = new Set([401, 403, 407, 429, 999]);
const firecrawl = new FirecrawlProvider({ enabled: () => config.competitors.useFirecrawl && config.extraction.enableFirecrawl });

const extract = (url: string, raw: { html: string; finalUrl: string; statusCode: number; contentType: string | null; xRobotsTag: string | null; redirectChain: ExtractedPage['technical']['redirectChain'] }) =>
  extractPage({ html: raw.html, requestedUrl: url, finalUrl: raw.finalUrl, statusCode: raw.statusCode, contentType: raw.contentType, xRobotsTag: raw.xRobotsTag, redirectChain: raw.redirectChain });

async function plainFetch(url: string, timeoutMs: number): Promise<FetchedPage> {
  let res;
  try {
    // one attempt with the honest crawler user agent: competitor sites are not ours, so no browser user agent and no retries
    res = await safeFetch(url, { timeoutMs });
  } catch (err) {
    if (err instanceof FetchError && err.kind === 'timeout') return { status: 'failed', detail: `did not answer within ${Math.round(timeoutMs / 1000)} s`, provider: 'fetch', httpStatus: null, finalUrl: null, page: null, creditsUsed: 0 };
    if (err instanceof AppError) return { status: 'failed', detail: err.message, provider: 'fetch', httpStatus: null, finalUrl: null, page: null, creditsUsed: 0 };
    return { status: 'failed', detail: (err as Error).message.slice(0, 160), provider: 'fetch', httpStatus: null, finalUrl: null, page: null, creditsUsed: 0 };
  }
  const base = { provider: 'fetch' as const, httpStatus: res.status, finalUrl: res.finalUrl, creditsUsed: 0 };
  if (BLOCKED.has(res.status)) return { ...base, status: 'blocked', detail: `the site refused automated reading (HTTP ${res.status})`, page: null };
  if (res.status >= 400) return { ...base, status: 'failed', detail: `HTTP ${res.status}`, page: null };
  if (res.contentType && !HTML.test(res.contentType)) return { ...base, status: 'not_html', detail: `not a web page (${res.contentType.split(';')[0]})`, page: null };
  const xrt = res.headers['x-robots-tag'];
  const page = extract(url, { html: res.body, finalUrl: res.finalUrl, statusCode: res.status, contentType: res.contentType, xRobotsTag: Array.isArray(xrt) ? xrt.join(', ') : (xrt ?? null), redirectChain: res.redirectChain });
  const block = detectBlock(res.status, page.seo.title, res.finalUrl, page.content.article.wordCount);
  if (block) return { ...base, status: 'blocked', detail: block, page: null };
  return { ...base, status: 'ok', detail: null, page };
}

/**
 * Reads one competitor page: a public http(s) URL only (SSRF guard), only when robots.txt allows our crawler, one plain
 * request with the honest user agent. A refusal or a bot-protection page is reported as "blocked"; large portals often
 * do this, and the page is then compared on its Google title and snippet only. Firecrawl (paid) is tried only when
 * COMPETITOR_USE_FIRECRAWL and ENABLE_FIRECRAWL_FALLBACK are both on and a key is set.
 */
export async function fetchCompetitorPage(url: string, o: { timeoutMs: number }): Promise<FetchedPage> {
  try {
    await validateAuditUrl(url);
  } catch (err) {
    return { status: 'failed', detail: `not a public web address (${(err as Error).message})`, provider: null, httpStatus: null, finalUrl: null, page: null, creditsUsed: 0 };
  }
  try {
    const robots = await services.robots.get(url);
    if (!robots.isAllowed(url)) return { status: 'robots_disallowed', detail: "the site's robots.txt does not allow our crawler to read this page", provider: null, httpStatus: null, finalUrl: null, page: null, creditsUsed: 0 };
  } catch {
    /* robots.txt unreadable: allowed, as the standard says */
  }
  const first: FetchedPage = await withCeiling(plainFetch(url, o.timeoutMs), o.timeoutMs * 2.5).catch(() => ({
    status: 'failed' as const,
    detail: `did not finish within ${Math.round((o.timeoutMs * 2.5) / 1000)} s`,
    provider: 'fetch' as const,
    httpStatus: null,
    finalUrl: null,
    page: null,
    creditsUsed: 0,
  }));
  if (first.status === 'ok' || first.status === 'not_html' || !firecrawl.isAvailable()) return first;
  try {
    const raw = await withCeiling(firecrawl.fetch(url, { timeoutMs: Math.max(o.timeoutMs, 30_000) }), Math.max(o.timeoutMs, 30_000) * 1.5);
    const page = extract(url, raw);
    const block = detectBlock(raw.statusCode, page.seo.title, raw.finalUrl, page.content.article.wordCount);
    if (block || raw.statusCode >= 400) return { ...first, detail: `${first.detail}; Firecrawl could not read it either`, creditsUsed: raw.creditsUsed ?? 0 };
    return { status: 'ok', detail: `read through Firecrawl after: ${first.detail}`, provider: 'firecrawl', httpStatus: raw.statusCode, finalUrl: raw.finalUrl, page, creditsUsed: raw.creditsUsed ?? 0 };
  } catch (err) {
    return { ...first, detail: `${first.detail}; Firecrawl failed (${(err as Error).message.slice(0, 80)})` };
  }
}

function withCeiling<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const ceiling = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new FetchError(`Timed out after ${ms}ms`, true, 'timeout')), ms);
    t.unref();
  });
  return Promise.race([p, ceiling]).finally(() => clearTimeout(t));
}
