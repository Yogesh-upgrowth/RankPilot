import { config } from '../../../config';
import { wasBrowserUaUsed } from '../../scraper/services/browserUaFallback';
import { FetchError } from '../../../shared/errors';
import { extractPage } from '../../scraper/extractors';
import { services } from '../../scraper/services/container';
import type { ScrapeOptions } from '../../scraper/services/scrapeService';
import type { ScrapeResult } from '../../scraper/types';
import { normalizeUrl } from '../../scraper/utils/url';
import type { AuditInput, ScanEvidence, StageName } from '../types';
import { probeRootFavicon } from './faviconProbe';
import { extractDocExtras } from './docExtras';
import { checkHreflangReturnLinks } from './hreflangCheck';
import { extractHtmlExtras } from './htmlExtras';
import { checkLinks } from './linkChecker';
import { checkMobileParity } from './mobileParity';
import { fetchPageSpeed } from './pageSpeed';
import { checkRobotsTxt, checkSitemap } from './robotsAndSitemap';

/** Test seam: replace the page fetcher without touching the rest of the scan. */
export const scannerDeps: { scrape: (url: string, opts: ScrapeOptions) => Promise<ScrapeResult> } = {
  scrape: (url, opts) => services.scrape.scrape(url, opts),
};

const BLOCKED_STATUSES = new Set([401, 403, 407, 429, 999]);

/** Titles and URLs of bot-protection / interstitial pages that stand in for the real content. */
const CHALLENGE_TITLE = /^(just a moment|attention required|access denied|are you (a )?(robot|human)|verify (that )?you are (a )?human|prove your humanity|please verify|security check|pardon our interruption|one more step|checking your browser|request blocked|you have been blocked|human verification|captcha|vercel security checkpoint|security checkpoint|ddos protection by)/i;
const CHALLENGE_URL = /(js_challenge|__cf_chl|cdn-cgi\/challenge|\/captcha|[?&]captcha|\/sorry\/index)/i;

/** Returns why the content could not be read, or null. A challenge page is recognised by its title or URL and by having little real content. */
export function detectBlock(statusCode: number, title: string | null, finalUrl: string, mainWords: number): string | null {
  if (BLOCKED_STATUSES.has(statusCode)) return `the site refused the scanner (HTTP ${statusCode})`;
  if (mainWords < 150 && ((title && CHALLENGE_TITLE.test(title.trim())) || CHALLENGE_URL.test(finalUrl))) return `the site served a bot-protection challenge page ("${(title ?? '').slice(0, 60)}") instead of the content`;
  return null;
}

/**
 * Does the page DEPEND on JavaScript for its content? The raw HTML looking like an app shell (few words plus scripts) is not
 * enough: a short page with a few scripts (a login form, a placeholder) has the same few words before and after rendering.
 * With a browser render available it must also have produced materially more content (+20 words and at least 1.5x).
 * Without one, the shell-like raw HTML is all there is to go on.
 */
/**
 * The HTTP status to judge the page by. Normally the plain request's status (the real server answer). If that request was refused
 * (401/403/429...) but a browser render then read the page, the render's status is used instead: the content was readable, and
 * the refusal is reported separately as a limitation rather than as "the page could not be read".
 */
export function resolveHttpStatus(plainStatus: number | null, winnerStatus: number, renderedWithBrowser: boolean): number {
  if (plainStatus === null) return winnerStatus;
  if (renderedWithBrowser && BLOCKED_STATUSES.has(plainStatus) && winnerStatus >= 200 && winnerStatus < 400) return winnerStatus;
  return plainStatus;
}

export function assessJsDependence(rawFetch: { reasons: string[]; mainWords: number } | null, renderedWords: number, renderedWithBrowser: boolean, nonHtml: boolean): boolean {
  if (!rawFetch || nonHtml) return false;
  const looksEmpty = rawFetch.reasons.some((r) => r === 'js_dependent' || r === 'empty_body');
  if (!looksEmpty) return false;
  // Without a render to compare against, only an almost-empty page is plausibly an app shell. A page with a few dozen words and
  // some analytics scripts is simply short.
  if (!renderedWithBrowser) return rawFetch.mainWords <= 25;
  return renderedWords - rawFetch.mainWords >= 20 && renderedWords >= rawFetch.mainWords * 1.5;
}
export type StageHook = (stage: StageName, state: 'running' | 'done', detail?: string) => void | Promise<void>;

const ms = (t: number) => Math.round(performance.now() - t);

/**
 * Fetches the page and gathers the evidence every rule is judged on. Nothing here is a judgement: the page is
 * fetched (browser rendering only when the plain HTML lacks its content), extracted, and robots.txt, sitemap,
 * link destinations and (optionally) PageSpeed data are looked up. Only the submitted page is requested; other
 * requests are limited to robots.txt, the sitemap, and a bounded set of link checks.
 */
export async function scanPage(url: string, input: AuditInput, hook: StageHook = () => undefined, prefetched?: ScrapeResult): Promise<ScanEvidence> {
  const timings: Record<string, number> = {};
  const limitations: string[] = [
    'Only the submitted page was audited. Site-wide signals (duplicate titles, inbound internal links, other pages) are not assessed.',
    "Our fetching and browser rendering are not identical to Google's crawling and rendering, and what Google sees can differ.",
    'The HTTP Link header (rel=canonical) is not inspected; canonicals are read from the HTML only.',
  ];

  // ---------------------------------------------------------------- fetch
  await hook('fetching_page', 'running');
  let t = performance.now();
  let result: ScrapeResult | null = null;
  let nonHtmlType: string | null = null;
  try {
    // Hard overall deadline: the providers have their own timeouts, but a frozen browser must never leave an audit running forever.
    let timer: NodeJS.Timeout | undefined;
    const overall = config.audit.fetchTimeoutMs * 2 + 20000;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new FetchError(`Fetching the page took longer than ${Math.round(overall / 1000)}s`, true, 'timeout')), overall);
    });
    try {
      // `prefetched`: the page was already fetched by the caller (Module 4 fetches once, then audits the original and the draft from that one copy).
      result = prefetched ?? (await Promise.race([scannerDeps.scrape(url, { timeoutMs: config.audit.fetchTimeoutMs, keepHtml: true }), deadline]));
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    if (err instanceof FetchError && err.kind === 'content_type') nonHtmlType = /type:\s*(.+)$/i.exec(err.message)?.[1]?.trim() ?? 'unknown';
    else throw err;
  }
  timings.fetchMs = ms(t);
  await hook('fetching_page', 'done', nonHtmlType ? `Not an HTML page (${nonHtmlType})` : `HTTP ${result!.page.statusCode} via ${result!.provider}`);

  // ---------------------------------------------------------------- extract
  await hook('extracting_content', 'running');
  t = performance.now();
  const html = result?.html ?? '';
  const page = result?.page ?? extractPage({ html: '', requestedUrl: url, finalUrl: url, statusCode: 200, contentType: nonHtmlType, xRobotsTag: null, redirectChain: [] });
  const attempts = result?.attempts ?? [];
  const rawFetch = attempts.find((a) => a.provider === 'fetch') ?? null;
  const winner = result?.provider ?? 'fetch';
  const renderedWithBrowser = winner === 'playwright';
  const plainRequestStatus = rawFetch?.statusCode ?? null;
  const statusCode = resolveHttpStatus(plainRequestStatus, page.statusCode, renderedWithBrowser);
  const plainRefused = plainRequestStatus !== null && BLOCKED_STATUSES.has(plainRequestStatus) && statusCode !== plainRequestStatus;
  const httpFinalUrl = rawFetch?.finalUrl ?? page.finalUrl;
  // If a browser render was attempted it is the yardstick even when its page did not win (same content: the page does not need JS).
  const browserAttempt = attempts.find((a) => a.provider === 'playwright') ?? null;
  const jsDependent = assessJsDependence(rawFetch, browserAttempt ? browserAttempt.mainWords : page.content.article.wordCount, renderedWithBrowser || !!browserAttempt, !!nonHtmlType);
  const normHttp = normalizeUrl(httpFinalUrl);
  const normRendered = normalizeUrl(page.finalUrl);
  const clientSideRedirectTo = renderedWithBrowser && normHttp && normRendered && normHttp !== normRendered ? page.finalUrl : null;
  const extras = extractHtmlExtras(html, page.finalUrl, page.structuredData.jsonLd, page.content.article.byline, null);
  extras.firstParagraph = page.content.article.paragraphs[0] ?? page.content.page.paragraphs[0] ?? '';
  // plain HTML of the first request, kept only to see what JavaScript changed; dropped from the evidence afterwards (it is large)
  const rawHtml = rawFetch?.html ?? null;
  const docs = extractDocExtras({ html, rawHtml: renderedWithBrowser ? rawHtml : null, finalUrl: page.finalUrl, contentTypeHeader: rawFetch?.contentType ?? page.technical.contentType ?? null, links: page.links.items, jsonLd: page.structuredData.jsonLd, canonicalHref: page.seo.canonical ?? null });
  const blockReason = detectBlock(statusCode, page.seo.title, page.finalUrl, page.content.article.wordCount);
  const accessBlocked = blockReason !== null;
  if (renderedWithBrowser) limitations.push('This page needs JavaScript to show its content, so it was rendered in a headless browser. Findings describe the rendered page.');
  else if (jsDependent) limitations.push('This page needs JavaScript to show its content and no browser rendering was available, so content-based checks could not be completed.');
  if (plainRefused) limitations.push(`A plain HTTP request was refused (HTTP ${plainRequestStatus}), but a browser render read the page, so the audit describes what a browser receives. Non-browser clients, possibly including some crawlers, may be refused: confirm with the URL Inspection tool in Search Console.`);
  if (wasBrowserUaUsed(url)) limitations.push('The page did not answer our crawler user agent, so it was fetched once with a browser user agent.');
  if (clientSideRedirectTo) limitations.push(`JavaScript navigated from the submitted URL to ${clientSideRedirectTo}; the audit describes the page that was finally rendered.`);
  if (blockReason) limitations.push(`${blockReason.charAt(0).toUpperCase()}${blockReason.slice(1)}. Content checks could not be completed; this does not show how Googlebot is treated.`);
  timings.extractMs = ms(t);
  await hook('extracting_content', 'done', `${page.content.article.wordCount} words of main content`);

  // ---------------------------------------------------------------- technical lookups
  await hook('analyzing_technical', 'running');
  t = performance.now();
  const checkTimeout = Math.min(config.crawl.requestTimeoutMs, 15000);
  const robotsP = checkRobotsTxt(page.finalUrl, checkTimeout, { images: [...docs.imageUrls, ...docs.video.thumbnailUrls], videos: docs.video.fileUrls });
  const linkP = !nonHtmlType && !accessBlocked ? checkLinks(page.links.items, page.finalUrl, input.options.linkCheck) : Promise.resolve({ enabled: false, checked: [], notChecked: 0, uniqueDestinations: 0, reason: 'The page content could not be read, so its links were not checked.' });
  const psiP = fetchPageSpeed(page.finalUrl, input.options.pageSpeed);
  const hreflangP = docs.hreflang.length && !accessBlocked ? checkHreflangReturnLinks(page.finalUrl, docs.hreflang, checkTimeout) : Promise.resolve(null);
  const faviconP = !accessBlocked && !nonHtmlType && docs.favicon.isHomePage && !docs.favicon.icons.length ? probeRootFavicon(page.finalUrl, checkTimeout) : Promise.resolve(undefined);
  const mobileP = rawHtml && !accessBlocked && !nonHtmlType && plainRequestStatus !== null && plainRequestStatus < 400 ? checkMobileParity(httpFinalUrl, { html: rawHtml, status: plainRequestStatus, xRobotsTag: rawFetch?.xRobotsTag ?? null }, checkTimeout) : Promise.resolve(null);
  const robotsTxt = await robotsP;
  const [sitemap, linkCheck, pageSpeed, hreflangReturn, rootIco, mobileParity] = await Promise.all([checkSitemap(page.finalUrl, robotsTxt, checkTimeout, [page.finalUrl, ...(() => { try { return page.seo.canonical ? [new URL(page.seo.canonical, page.finalUrl).toString()] : []; } catch { return []; } })()]), linkP, psiP, hreflangP, faviconP, mobileP]);
  if (rootIco !== undefined) docs.favicon.rootIcoStatus = rootIco;
  timings.technicalMs = ms(t);
  await hook('analyzing_technical', 'done', `robots.txt: ${robotsTxt.status}; links checked: ${linkCheck.checked.length}`);

  return {
    requestedUrl: url,
    finalUrl: page.finalUrl,
    httpFinalUrl,
    clientSideRedirectTo,
    fetchedAt: page.fetchedAt,
    statusCode,
    contentType: rawFetch?.contentType ?? page.technical.contentType ?? nonHtmlType,
    isHtml: !nonHtmlType,
    accessBlocked,
    blockReason,
    plainRequestStatus,
    provider: winner,
    extractionStatus: result?.status ?? 'failed',
    qualityReasons: result?.qualityReasons ?? [],
    providerTrail: result?.providerTrail ?? [],
    attempts: attempts.map(({ html: _h, ...a }) => a),
    rawFetch: rawFetch ? (({ html: _h, ...a }) => a)(rawFetch) : null,
    renderedWithBrowser,
    jsDependent,
    redirectChain: rawFetch?.redirectChain ?? page.technical.redirectChain,
    xRobotsTag: rawFetch?.xRobotsTag ?? attempts.find((a) => a.xRobotsTag)?.xRobotsTag ?? null,
    page,
    extras,
    docs,
    hreflangReturn,
    mobileParity,
    robotsTxt,
    sitemap,
    linkCheck,
    pageSpeed,
    language: page.seo.lang,
    scannerLimitations: limitations,
    timings,
  };
}
