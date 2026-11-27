import type { InternalLinkSuggestion } from '../types';
import { clamp, contentTerms, normalizeUrl, round, termCoverage, uniq } from '../utils/text';
import type { PageRef } from './context';

export interface LinkOptions {
  inventory: PageRef[];
  /** Topic keywords of the content (or page) that would carry the links. */
  keywords: string[];
  /** Page that would contain the link; null when the carrier is new/proposed content. */
  source?: { id: string; url: string } | null;
  /** Destination URLs to skip (the page itself, URLs it already links to). */
  excludeUrls?: Set<string>;
  /** Module 2 page-to-keyword mappings keyed by page id (optional extra evidence). */
  mappings?: Map<string, { primaryKeyword: string | null }>;
  limit?: number;
  minScore?: number;
}

const cleanTitle = (t: string) => t.split(/\s[|–—-]\s/)[0].trim();

/**
 * Deterministic internal-link suggestions. Every destination is a page from the Module 1 crawl (never invented), the
 * anchor text comes from that page's own mapped keyword/H1/title, and each suggestion carries its evidence. No AI is used.
 */
export function suggestInternalLinks(opts: LinkOptions): InternalLinkSuggestion[] {
  const limit = opts.limit ?? 5;
  const minScore = opts.minScore ?? 0.34;
  const exclude = opts.excludeUrls ?? new Set<string>();
  const keywords = uniq(opts.keywords.map((k) => k.trim()).filter(Boolean));
  if (keywords.length === 0) return [];
  const topicTerms = new Set(keywords.flatMap(contentTerms));
  const out: InternalLinkSuggestion[] = [];

  for (const page of opts.inventory) {
    if (exclude.has(normalizeUrl(page.url)) || (opts.source && page.id === opts.source.id)) continue;
    const title = page.title ?? '';
    const h1 = page.h1 ?? '';
    const mapped = opts.mappings?.get(page.id)?.primaryKeyword ?? null;
    const titleCov = Math.max(0, ...keywords.map((k) => termCoverage(`${title} ${h1}`, k)));
    const headingCov = Math.max(0, ...keywords.map((k) => Math.max(0, ...[h1, ...page.headings].filter(Boolean).map((h) => termCoverage(h, k)))));
    const mapCov = mapped ? Math.max(0, ...keywords.map((k) => termCoverage(mapped, k))) : 0;
    const relevance = round(clamp(0.5 * titleCov + 0.3 * headingCov + 0.2 * mapCov, 0, 1));
    if (relevance < minScore) continue;

    const anchor = (mapped && mapCov >= 0.5 ? mapped : h1 || (title ? cleanTitle(title) : '')).slice(0, 60).trim();
    if (!anchor) continue;
    const shared = uniq(contentTerms(`${title} ${h1} ${mapped ?? ''}`).filter((t) => topicTerms.has(t)));
    out.push({
      sourcePageId: opts.source?.id ?? null,
      sourceUrl: opts.source?.url ?? null,
      destinationPageId: page.id,
      destinationUrl: page.url,
      anchorText: anchor,
      reason: `${page.url} covers ${mapped ? `"${mapped}"` : `"${cleanTitle(title || h1)}"`}, which is topically related to "${keywords[0]}".`,
      relevanceScore: relevance,
      evidence: [
        `Destination title: "${title || '(none)'}"`,
        shared.length ? `Shared topic terms: ${shared.slice(0, 6).join(', ')}` : 'No shared topic terms recorded',
        mapped ? `Module 2 maps this page to "${mapped}"` : 'No Module 2 keyword mapping for this page',
      ],
    });
  }
  return out.sort((a, b) => b.relevanceScore - a.relevanceScore || a.destinationUrl.localeCompare(b.destinationUrl)).slice(0, limit);
}

/** Links whose destination is not a crawled URL of the project. */
export const unverifiedLinks = (links: Pick<InternalLinkSuggestion, 'destinationUrl'>[], known: Set<string>) => links.filter((l) => !known.has(normalizeUrl(l.destinationUrl)));
