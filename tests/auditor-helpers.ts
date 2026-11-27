import { evaluateRules } from '../src/modules/seo-auditor/evaluators/engine';
import { getKnowledgeBase } from '../src/modules/seo-auditor/knowledge';
import { extractDocExtras } from '../src/modules/seo-auditor/scanner/docExtras';
import { extractHtmlExtras } from '../src/modules/seo-auditor/scanner/htmlExtras';
import { computeScores } from '../src/modules/seo-auditor/scoring/engine';
import type { AuditInput, RuleResult, ScanEvidence } from '../src/modules/seo-auditor/types';
import { extractPage } from '../src/modules/scraper/extractors';

export interface MakeScanOpts {
  url?: string;
  status?: number;
  xRobotsTag?: string | null;
  redirectChain?: { url: string; status: number; location: string | null }[];
  contentType?: string | null;
  jsDependent?: boolean;
  renderedWithBrowser?: boolean;
  rawMainWords?: number | null;
  robotsTxt?: Partial<ScanEvidence['robotsTxt']>;
  sitemap?: Partial<ScanEvidence['sitemap']>;
  linkCheck?: Partial<ScanEvidence['linkCheck']>;
  pageSpeed?: Partial<ScanEvidence['pageSpeed']>;
  accessBlocked?: boolean;
  clientSideRedirectTo?: string | null;
  rawHtml?: string;
  hreflangReturn?: ScanEvidence['hreflangReturn'];
  mobileParity?: ScanEvidence['mobileParity'];
  contentTypeHeader?: string;
  now?: number;
}

/** Builds a ScanEvidence from HTML without any network access: the same extractors the real scanner uses. */
export function makeScan(html: string, o: MakeScanOpts = {}): ScanEvidence {
  const url = o.url ?? 'https://example.test/blog/seo-guide';
  const status = o.status ?? 200;
  const page = extractPage({ html, requestedUrl: url, finalUrl: url, statusCode: status, contentType: o.contentType ?? 'text/html', xRobotsTag: o.xRobotsTag ?? null, redirectChain: o.redirectChain ?? [] });
  const extras = extractHtmlExtras(html, url, page.structuredData.jsonLd, page.content.article.byline, null);
  const docs = extractDocExtras({ html, rawHtml: o.rawHtml ?? null, finalUrl: url, contentTypeHeader: o.contentTypeHeader ?? 'text/html; charset=utf-8', links: page.links.items, jsonLd: page.structuredData.jsonLd, canonicalHref: page.seo.canonical ?? null, now: o.now });
  extras.firstParagraph = page.content.article.paragraphs[0] ?? page.content.page.paragraphs[0] ?? '';
  const raw = { provider: 'fetch' as const, status: 'good' as const, reasons: o.jsDependent ? ['js_dependent', 'low_text'] : [], mainWords: o.rawMainWords ?? page.content.article.wordCount, statusCode: status, finalUrl: url, contentType: 'text/html', xRobotsTag: o.xRobotsTag ?? null, redirectChain: o.redirectChain ?? [], htmlBytes: html.length };
  return {
    requestedUrl: url,
    finalUrl: url,
    httpFinalUrl: url,
    clientSideRedirectTo: o.clientSideRedirectTo ?? null,
    fetchedAt: new Date().toISOString(),
    statusCode: status,
    contentType: 'text/html',
    isHtml: true,
    accessBlocked: o.accessBlocked ?? false,
    blockReason: o.accessBlocked ? `the site refused the scanner (HTTP ${status})` : null,
    plainRequestStatus: status,
    provider: o.renderedWithBrowser ? 'playwright' : 'fetch',
    extractionStatus: 'good',
    qualityReasons: [],
    providerTrail: [],
    attempts: [raw],
    rawFetch: raw,
    renderedWithBrowser: o.renderedWithBrowser ?? false,
    jsDependent: o.jsDependent ?? false,
    redirectChain: o.redirectChain ?? [],
    xRobotsTag: o.xRobotsTag ?? null,
    page,
    extras,
    docs,
    hreflangReturn: o.hreflangReturn ?? null,
    mobileParity: o.mobileParity ?? null,
    robotsTxt: { url: 'https://example.test/robots.txt', status: 'not_found', httpStatus: 404, allowedForGooglebot: true, sitemaps: [], ...o.robotsTxt },
    sitemap: { found: false, url: null, checked: [], ...o.sitemap },
    linkCheck: { enabled: false, checked: [], notChecked: 0, uniqueDestinations: 0, reason: 'disabled in test', ...o.linkCheck },
    pageSpeed: { available: false, reason: 'not requested', ...o.pageSpeed },
    language: page.seo.lang,
    scannerLimitations: [],
    timings: {},
  };
}

export const baseInput = (o: Partial<AuditInput> = {}): AuditInput => ({ url: 'https://example.test/blog/seo-guide', options: { aiAssist: false, linkCheck: false, pageSpeed: false }, ...o });

export function evaluate(html: string, scanOpts: MakeScanOpts = {}, input: Partial<AuditInput> = {}): { results: RuleResult[]; by: (id: string) => RuleResult; scan: ScanEvidence } {
  const kb = getKnowledgeBase();
  const scan = makeScan(html, scanOpts);
  const { results } = evaluateRules(kb, baseInput(input), scan, null);
  const by = (id: string) => {
    const r = results.find((x) => x.ruleId === id);
    if (!r) throw new Error(`no result for ${id}`);
    return r;
  };
  return { results, by, scan };
}

export const score = (results: RuleResult[]) => computeScores(getKnowledgeBase(), results);

const para = (n: number, seed = 'word') => Array.from({ length: n }, (_, i) => `${seed}${i % 23} `).join('').trim();

/** A well-formed article page. Overrides let tests break one thing at a time. */
export function articleHtml(o: { head?: string; body?: string; title?: string; lang?: string } = {}): string {
  const title = o.title ?? 'A Complete Guide to Technical SEO Audits for Small Websites';
  return `<!doctype html><html lang="${o.lang ?? 'en'}"><head><meta charset="utf-8"><title>${title}</title>
<meta name="description" content="Learn how to run a technical SEO audit on a small website, what to check first, and how to prioritise fixes without a large budget.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="https://example.test/blog/seo-guide">
<meta name="author" content="Jane Writer"><meta property="article:published_time" content="2026-05-01T08:00:00Z">
${o.head ?? ''}</head><body><header><nav><a href="/">Home</a> <a href="/blog">Blog</a></nav></header>
<main><article><h1>Technical SEO audits for small websites</h1>
<p>A technical SEO audit looks at how search engines crawl and understand your site, and this guide explains the steps in plain language so that you can follow them one at a time.</p>
<h2>Start with crawling</h2><p>${para(70, 'crawl')} See the <a href="/blog/robots-guide">robots guide</a> and <a href="https://developers.google.com/search/docs">Google documentation</a>.</p>
<h2>Check indexing</h2><p>${para(70, 'index')}</p>
<h2>Review content</h2><p>${para(70, 'content')}</p>
<img src="/img/a.jpg" alt="Crawl report screenshot" width="600" height="400">
${o.body ?? ''}</article></main><footer><a href="/about">About</a></footer></body></html>`;
}
