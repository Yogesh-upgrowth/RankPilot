import { classifyResultFormat, type ResultFormat } from '../../seo-research/analyzers/serpAnalyzer';
import type { SerpResearchResult } from '../../seo-research/types';
import { normUrl } from '../../seo-improvement-strategist/engine/searchConsole';
import { SERP_SERVICE_LABEL, type CompetitorTarget, type Market, type SerpService, type SerpSummary } from '../types';

export function hostKey(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Same site: the host itself, or one a subdomain of the other ("blog.example.com" and "example.com"). */
export function sameSite(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

const ordinal = (n: number) => `#${n}`;

/** A service whose results are Google's (DataForSEO, Serper, SerpAPI, SearXNG asked for Google). Brave Search is not. */
export function isGoogleService(source: string): source is SerpService {
  return Object.prototype.hasOwnProperty.call(SERP_SERVICE_LABEL, source);
}

/** Which service answered (the free chain reports the member that did). The benchmark refuses other sources before this. */
export function serpServiceOf(source: string): SerpService {
  return isGoogleService(source) ? source : 'dataforseo';
}

/**
 * What Google showed for the keyword, with our own page's place in it. `organic` keeps every parsed result (up to the
 * requested depth) so competitors can still be picked when the top results are our own site or one portal; formats are
 * counted over the top 10 only. Formats are labels from title/URL wording, not facts about the pages.
 */
export function summarizeSerp(serp: SerpResearchResult, ownUrl: string, market: Market, cached: boolean): SerpSummary {
  const ownHost = hostKey(ownUrl) ?? '';
  const ownKey = normUrl(ownUrl);
  const organic = serp.results
    .filter((r) => /^https?:\/\//i.test(r.url))
    .slice(0, 30)
    .map((r) => ({ position: r.position, url: r.url, domain: r.domain || hostKey(r.url) || '', title: r.title, snippet: r.snippet, format: classifyResultFormat(r.title, r.url, r.snippet) }));
  const formats: Partial<Record<ResultFormat, number>> = {};
  for (const o of organic.slice(0, 10)) formats[o.format] = (formats[o.format] ?? 0) + 1;
  const top = Object.entries(formats).sort((a, b) => b[1] - a[1])[0];
  const dominantFormat = top && top[1] >= 4 ? (top[0] as ResultFormat) : null;

  const exact = organic.find((o) => normUrl(o.url) === ownKey);
  const sameSiteHit = organic.find((o) => sameSite(hostKey(o.url) ?? '', ownHost));
  const checked = organic.length;
  let ownNote: string;
  if (exact) ownNote = `This page ranks ${ordinal(exact.position)} for this search.`;
  else if (sameSiteHit) ownNote = `This page is not in the top ${checked}, but your site ranks ${ordinal(sameSiteHit.position)} with another page (${sameSiteHit.url}).`;
  else ownNote = `Your site is not in the top ${checked} results checked.`;

  return {
    keyword: serp.keyword,
    market,
    provider: serpServiceOf(serp.source),
    retrievedAt: serp.retrievedAt,
    cached,
    checkUrl: serp.checkUrl ?? null,
    organic,
    ownPosition: exact?.position ?? null,
    ownRankedUrl: exact ? exact.url : (sameSiteHit?.url ?? null),
    ownNote,
    featuredSnippet: serp.featuredSnippet,
    peopleAlsoAsk: [...new Set(serp.relatedQuestions)].slice(0, 8),
    relatedSearches: [...new Set(serp.relatedSearches)].slice(0, 10),
    features: serp.serpFeatures,
    formats,
    dominantFormat,
  };
}

export interface PickOptions {
  topN: number;
  onePerDomain: boolean;
  maxUserUrls: number;
}

/**
 * The pages to compare: the first `topN` organic results that are not our own site (one per domain by default, so two
 * pages of one portal cannot double-count a topic), then the URLs the user pasted (de-duplicated against the results
 * and each other; a pasted URL already among the results is marked as both).
 */
export function pickCompetitors(serp: SerpSummary | null, ownUrl: string, userUrls: string[], o: PickOptions): { targets: CompetitorTarget[]; skipped: { url: string; reason: string }[] } {
  const ownHost = hostKey(ownUrl) ?? '';
  const skipped: { url: string; reason: string }[] = [];
  const targets: CompetitorTarget[] = [];
  const byKey = new Map<string, CompetitorTarget>();
  const domains = new Set<string>();
  const all = serp?.organic ?? [];

  for (const r of all) {
    if (targets.length >= o.topN) break;
    const host = hostKey(r.url);
    if (!host) continue;
    if (sameSite(host, ownHost)) continue;
    if (o.onePerDomain && [...domains].some((d) => sameSite(d, host))) continue;
    const t: CompetitorTarget = { url: r.url, domain: host, source: 'serp', alsoAddedByUser: false, position: r.position, serpTitle: r.title, serpSnippet: r.snippet, format: r.format };
    targets.push(t);
    byKey.set(normUrl(r.url), t);
    domains.add(host);
  }

  let userCount = 0;
  for (const raw of userUrls) {
    const url = raw.trim();
    const host = hostKey(url);
    if (!host || !/^https?:\/\//i.test(url)) {
      skipped.push({ url, reason: 'Not a valid http(s) URL.' });
      continue;
    }
    if (sameSite(host, ownHost)) {
      skipped.push({ url, reason: 'This is your own site, so it is not compared as a competitor.' });
      continue;
    }
    const key = normUrl(url);
    const existing = byKey.get(key);
    if (existing) {
      if (existing.source === 'serp') existing.alsoAddedByUser = true;
      else skipped.push({ url, reason: 'Listed twice.' });
      continue;
    }
    if (userCount >= o.maxUserUrls) {
      skipped.push({ url, reason: `Only the first ${o.maxUserUrls} URLs you add are compared.` });
      continue;
    }
    const inSerp = all.find((r) => normUrl(r.url) === key);
    const t: CompetitorTarget = {
      url,
      domain: host,
      source: 'user',
      alsoAddedByUser: true,
      position: inSerp?.position ?? null,
      serpTitle: inSerp?.title ?? null,
      serpSnippet: inSerp?.snippet ?? null,
      format: inSerp?.format ?? null,
    };
    targets.push(t);
    byKey.set(key, t);
    userCount += 1;
  }
  return { targets, skipped };
}
