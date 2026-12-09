import { GscSnapshot } from '../../search-console/models';
import type { PageMetrics, QueryMetrics } from '../../search-console/engine/opportunities';
import { extractPage } from '../../scraper/extractors';
import { safeFetch } from '../../scraper/utils/safeHttp';
import { GoogleSeoAudit } from '../../seo-auditor/models';
import type { SeoAuditReport } from '../../seo-auditor/types';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import { normUrl } from '../../seo-improvement-strategist/engine/searchConsole';
import { inProperty } from '../../url-inventory/engine/sitemap';
import { resolveKeyword, type KeywordChoice } from '../engine/keyword';
import { hostKey } from '../engine/serp';

export interface GscPageQueries {
  queries: QueryMetrics[];
  snapshotId: string;
  siteUrl: string;
  days: number | null;
}

const sameHost = (url: string, siteUrl: string) => {
  const h = hostKey(url);
  const s = siteUrl.startsWith('sc-domain:') ? siteUrl.slice('sc-domain:'.length).toLowerCase().replace(/^www\./, '') : hostKey(siteUrl);
  return !!h && !!s && (h === s || h.endsWith(`.${s}`));
};

/**
 * Search Console data for a set of URLs from one snapshot: the one given, else the newest stored snapshot whose property
 * covers the first URL. Read from the database only; Google is not asked. Null entries mean "no data for this page".
 */
export async function gscQueriesForUrls(urls: string[], snapshotId?: string | null): Promise<Map<string, GscPageQueries>> {
  const out = new Map<string, GscPageQueries>();
  if (!urls.length) return out;
  let snap: Record<string, any> | null = null;
  if (snapshotId) snap = await GscSnapshot.findById(snapshotId).lean().catch(() => null);
  else {
    const recent = (await GscSnapshot.find({}, { siteUrl: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(20).lean()) as Record<string, any>[];
    const match = recent.find((s) => inProperty(urls[0]!, s.siteUrl) || sameHost(urls[0]!, s.siteUrl));
    if (match) snap = await GscSnapshot.findById(match._id).lean();
  }
  if (!snap) return out;
  const byUrl = new Map(((snap.pages ?? []) as PageMetrics[]).map((p) => [normUrl(p.url), p]));
  for (const u of urls) {
    const p = byUrl.get(normUrl(u));
    if (p?.queries?.length) out.set(normUrl(u), { queries: p.queries, snapshotId: String(snap._id), siteUrl: snap.siteUrl, days: typeof snap.days === 'number' ? snap.days : null });
  }
  return out;
}

export interface PageHeadline {
  title: string | null;
  h1: string | null;
  siteName: string | null;
}

/** Title, H1 and site name from an audit report's stored snapshot. */
export function headlineOf(report: SeoAuditReport): PageHeadline {
  const x = report.extracted;
  return {
    title: x?.seo?.title ?? report.overview.pageTitle ?? null,
    h1: x?.headings?.items?.find((h) => h.level === 1)?.text ?? null,
    siteName: x?.structuredData?.openGraph?.['og:site_name'] ?? null,
  };
}

const recent = new Map<string, { at: number; v: PageHeadline }>();
const RECENT_MS = 10 * 60_000;

/** Title and H1 of a page: from its latest completed audit, else one quick fetch (8 s), remembered for 10 minutes. */
async function headlineFor(url: string): Promise<PageHeadline | null> {
  const hit = recent.get(url);
  if (hit && Date.now() - hit.at < RECENT_MS) return hit.v;
  const audit = (await GoogleSeoAudit.findOne({ submittedUrl: url, status: 'completed' }, { report: 1 }).sort({ createdAt: -1 }).lean().catch(() => null)) as { report?: SeoAuditReport } | null;
  let v: PageHeadline | null = audit?.report?.extracted ? headlineOf(audit.report) : null;
  if (!v) {
    try {
      const res = await safeFetch(url, { timeoutMs: 8000 });
      if (res.status < 400 && (!res.contentType || /html/i.test(res.contentType))) {
        const p = extractPage({ html: res.body, requestedUrl: url, finalUrl: res.finalUrl, statusCode: res.status, contentType: res.contentType, xRobotsTag: null, redirectChain: res.redirectChain });
        v = { title: p.seo.title, h1: p.headings.items.find((h) => h.level === 1)?.text ?? null, siteName: p.structuredData.openGraph['og:site_name'] ?? null };
      }
    } catch {
      v = null;
    }
  }
  if (v) {
    if (recent.size > 200) recent.clear();
    recent.set(url, { at: Date.now(), v });
  }
  return v;
}

export interface KeywordSuggestion extends KeywordChoice {
  url: string;
  searchConsole: { siteUrl: string; snapshotId: string; days: number | null; queries: number } | null;
}

/**
 * The keyword the form pre-fills for a URL: the page's top non-branded Search Console query, else its title without the
 * brand, else its H1. The user can always change it.
 */
export async function suggestKeyword(rawUrl: string, snapshotId?: string): Promise<KeywordSuggestion> {
  const { url } = await validateAuditUrl(rawUrl);
  const gsc = (await gscQueriesForUrls([url], snapshotId)).get(normUrl(url)) ?? null;
  const host = hostKey(url) ?? '';
  let choice = resolveKeyword({ gscQueries: gsc?.queries ?? null, gscDays: gsc?.days ?? null, title: null, h1: null, host });
  if (choice.source !== 'search_console') {
    const head = await headlineFor(url);
    choice = resolveKeyword({ gscQueries: gsc?.queries ?? null, gscDays: gsc?.days ?? null, title: head?.title ?? null, h1: head?.h1 ?? null, host, siteName: head?.siteName ?? null });
  }
  return { url, ...choice, searchConsole: gsc ? { siteUrl: gsc.siteUrl, snapshotId: gsc.snapshotId, days: gsc.days, queries: gsc.queries.length } : null };
}
