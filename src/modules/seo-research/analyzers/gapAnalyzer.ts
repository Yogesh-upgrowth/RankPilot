import type { EvidenceItem, OpportunityType, PageKeywordMapping, RecommendedAction, SearchIntent, SerpAnalysis } from '../types';
import { jaccard, round } from '../utils/text';
import { INTENT_FAMILY } from './clustering';
import { questionCoverage, missingSubtopics, type KeywordMatch, type PageIndexEntry } from './pageMapping';

export interface CompetitorEvidence {
  domain: string;
  url: string | null;
  position: number | null;
  source: string;
}

export interface OwnedQueryEvidence {
  page: string | null;
  impressions: number;
  clicks: number;
  position: number;
}

export interface GapKeyword {
  id: string;
  keyword: string;
  normalized: string;
  intent: SearchIntent;
  searchVolume: number | null;
  clusterId: string | null;
  match: KeywordMatch;
  competitors: CompetitorEvidence[];
  serp?: SerpAnalysis;
  owned?: OwnedQueryEvidence[];
}

export interface GapCluster {
  id: string;
  name: string;
  primaryId: string;
  memberIds: string[];
}

export interface GapFinding {
  type: OpportunityType;
  keywordId: string | null;
  keyword: string | null;
  recommendedAction: RecommendedAction;
  existingPageIds: string[];
  competitorUrls: string[];
  reason: string;
  evidence: EvidenceItem[];
  confidence: number;
}

export interface GapOptions {
  minScore: number;
  strongScore: number;
}

/** Two pages are treated as covering the same topic when their H1/title topic terms overlap at least this much. */
const SAME_TOPIC = 0.8;
const pct = (n: number) => `${Math.round(n * 100)}%`;
const uniq = <T>(a: T[]) => [...new Set(a)];

function competitorEvidenceItems(c: CompetitorEvidence[]): EvidenceItem[] {
  return c.slice(0, 5).map((e) => ({ kind: 'competitor_ranking', detail: `${e.domain} ranks${e.position ? ` at position ${e.position}` : ''} for this keyword`, source: e.source, url: e.url ?? undefined }));
}

/** Builds primary/secondary keyword mappings from per-keyword matches. Pure; never touches the site. */
export function buildPageMappings(index: PageIndexEntry[], kws: GapKeyword[], clusters: GapCluster[], opts: GapOptions): PageKeywordMapping[] {
  const byPage = new Map<string, GapKeyword[]>();
  for (const k of kws) {
    if (!k.match.best || k.match.best.breakdown.total < opts.minScore) continue;
    const list = byPage.get(k.match.best.pageId) ?? [];
    list.push(k);
    byPage.set(k.match.best.pageId, list);
  }
  const entryById = new Map(index.map((e) => [e.page.id, e]));
  const out: PageKeywordMapping[] = [];

  for (const [pageId, assigned] of byPage) {
    const entry = entryById.get(pageId)!;
    const score = (k: GapKeyword) => k.match.candidates.find((c) => c.pageId === pageId)!.breakdown.total;
    const sorted = [...assigned].sort((a, b) => score(b) - score(a) || (b.searchVolume ?? -1) - (a.searchVolume ?? -1) || a.normalized.localeCompare(b.normalized));
    const primary = sorted[0];
    const b = primary.match.candidates.find((c) => c.pageId === pageId)!.breakdown;
    const topics = primary.serp?.commonTopics ?? [];
    const missing = missingSubtopics(topics, entry);
    const unanswered = (primary.serp?.questions ?? []).filter((q) => questionCoverage(q, entry, primary.keyword) < 0.6);
    const recs: string[] = [];
    if (b.title < 0.67) recs.push(`Work the terms of "${primary.keyword}" into the title (it currently covers ${pct(b.title)} of them).`);
    if (entry.page.h1.length === 0) recs.push(`Add an H1 that names the topic ("${primary.keyword}").`);
    else if (b.h1 < 0.67) recs.push(`Reflect "${primary.keyword}" in the H1 (it covers ${pct(b.h1)} of the terms).`);
    if (b.total < opts.strongScore) recs.push(`Strengthen on-page coverage of "${primary.keyword}": overall match is ${b.total.toFixed(2)} (strong >= ${opts.strongScore}).`);
    if (missing.length) recs.push(`Add sections covering topics common in the top results but absent here: ${missing.join(', ')}.`);
    if (unanswered.length) recs.push(`Answer related questions the page does not address: ${unanswered.slice(0, 3).join(' | ')}`);
    out.push({
      pageId,
      url: entry.page.url,
      title: entry.page.title,
      primaryKeyword: primary.keyword,
      secondaryKeywords: sorted.slice(1, 9).map((k) => k.keyword),
      searchIntent: primary.intent,
      clusterId: primary.clusterId,
      titleRelevance: round(b.title),
      headingRelevance: round(b.headings),
      missingSubtopics: missing,
      recommendations: recs,
      matchScore: round(b.total),
    });
  }
  // Pages that are never a keyword's single best match but still match one strongly (e.g. a second guide on the same
  // topic) still get a row, so every relevant page is represented.
  const done = new Set(out.map((m) => m.pageId));
  for (const e of index) {
    if (done.has(e.page.id)) continue;
    const strongFor = kws
      .map((k) => ({ k, c: k.match.candidates.find((x) => x.pageId === e.page.id) }))
      .filter((x): x is { k: GapKeyword; c: NonNullable<typeof x.c> } => !!x.c && x.c.breakdown.total >= opts.strongScore)
      .sort((a, b) => b.c.breakdown.total - a.c.breakdown.total || (b.k.searchVolume ?? -1) - (a.k.searchVolume ?? -1));
    if (!strongFor.length) continue;
    const primary = strongFor[0].k;
    const b = strongFor[0].c.breakdown;
    out.push({
      pageId: e.page.id,
      url: e.page.url,
      title: e.page.title,
      primaryKeyword: primary.keyword,
      secondaryKeywords: strongFor.slice(1, 9).map((x) => x.k.keyword),
      searchIntent: primary.intent,
      clusterId: primary.clusterId,
      titleRelevance: round(b.title),
      headingRelevance: round(b.headings),
      missingSubtopics: missingSubtopics(primary.serp?.commonTopics ?? [], e),
      recommendations: [`This page also matches "${primary.keyword}" strongly, but another page is a closer match; make sure the two pages serve clearly different purposes.`],
      matchScore: round(b.total),
    });
  }
  void clusters;
  return out.sort((a, b) => b.matchScore - a.matchScore || a.url.localeCompare(b.url));
}

/**
 * Finds the six gap types. Every finding carries traceable evidence (page match scores, competitor URLs and where the
 * competitor data came from, SERP topics/questions, Search Console rows). Findings state what the data shows; they do not
 * claim a page "will rank" or that cannibalisation is certain.
 */
export function findGaps(args: { index: PageIndexEntry[]; kws: GapKeyword[]; clusters: GapCluster[]; mappings: PageKeywordMapping[]; opts: GapOptions; hasPages: boolean }): GapFinding[] {
  const { index, kws, clusters, mappings, opts, hasPages } = args;
  const out: GapFinding[] = [];
  const kwById = new Map(kws.map((k) => [k.id, k]));
  const entryById = new Map(index.map((e) => [e.page.id, e]));

  // ---- A + E: clusters with no sufficiently matching page
  for (const c of clusters) {
    const members = c.memberIds.map((id) => kwById.get(id)!).filter(Boolean);
    const isMapped = (m: GapKeyword) => !!m.match.best && m.match.best.breakdown.total >= opts.minScore;
    // A cluster counts as covered only if its primary keyword has a page, or a strict majority of its members do; one loosely
    // related member matching a page must not hide a gap for the cluster's main topic.
    const primaryKw = kwById.get(c.primaryId);
    const mapped = (primaryKw ? isMapped(primaryKw) : false) || members.filter(isMapped).length > members.length / 2;
    if (mapped || !hasPages) continue;
    const primary = kwById.get(c.primaryId)!;
    const withComp = members.filter((m) => m.competitors.length > 0);
    const compUrls = uniq(withComp.flatMap((m) => m.competitors.map((e) => e.url).filter((u): u is string => !!u)));
    if (withComp.length > 0) {
      const domains = uniq(withComp.flatMap((m) => m.competitors.map((e) => e.domain)));
      out.push({
        type: 'missing_keyword',
        keywordId: primary.id,
        keyword: primary.keyword,
        recommendedAction: 'create_new_page',
        existingPageIds: [],
        competitorUrls: compUrls.slice(0, 10),
        reason: `Competitors (${domains.join(', ')}) rank for "${withComp[0].keyword}"${withComp.length > 1 ? ` and ${withComp.length - 1} related keyword(s)` : ''}, but no crawled page matches this topic (best match ${(primary.match.best?.breakdown.total ?? 0).toFixed(2)} < ${opts.minScore}).`,
        evidence: [
          ...withComp.slice(0, 3).flatMap((m) => competitorEvidenceItems(m.competitors).map((e) => ({ ...e, detail: `${e.detail} ("${m.keyword}")` }))),
          { kind: 'no_matching_page', detail: `${index.length} crawled page(s) compared; none reached the match threshold ${opts.minScore}`, source: 'module1_crawl' },
        ],
        confidence: round(Math.min(0.9, 0.6 + (domains.length > 1 ? 0.15 : 0) + (primary.serp ? 0.1 : 0))),
      });
    } else {
      out.push({
        type: 'new_content',
        keywordId: primary.id,
        keyword: primary.keyword,
        recommendedAction: 'create_new_page',
        existingPageIds: [],
        competitorUrls: [],
        reason: `No crawled page covers the "${c.name}" topic (${members.length} related keyword${members.length > 1 ? 's' : ''}). No competitor ranking data was available for it, so this is based on the absence of a matching page only.`,
        evidence: [
          { kind: 'no_matching_page', detail: `${index.length} crawled page(s) compared; none reached the match threshold ${opts.minScore}`, source: 'module1_crawl' },
          { kind: 'cluster', detail: `Cluster "${c.name}": ${members.map((m) => m.keyword).slice(0, 6).join(', ')}`, source: 'rankpilot_clustering' },
        ],
        confidence: round(Math.min(0.75, 0.4 + (primary.searchVolume !== null ? 0.1 : 0) + (members.length >= 3 ? 0.1 : 0))),
      });
    }
  }

  // ---- B + C + D: existing pages (via mappings)
  for (const m of mappings) {
    const primary = kws.find((k) => k.keyword === m.primaryKeyword && k.match.best?.pageId === m.pageId);
    if (!primary) continue;
    const entry = entryById.get(m.pageId);
    if (m.matchScore < opts.strongScore) {
      const b = primary.match.best!.breakdown;
      out.push({
        type: 'under_optimized_page',
        keywordId: primary.id,
        keyword: primary.keyword,
        recommendedAction: 'optimize_existing_page',
        existingPageIds: [m.pageId],
        competitorUrls: primary.competitors.map((e) => e.url).filter((u): u is string => !!u).slice(0, 5),
        reason: `${m.url} is the closest page to "${primary.keyword}" but only partly covers it (match ${b.total.toFixed(2)}, strong >= ${opts.strongScore}).`,
        evidence: [
          { kind: 'page_match', detail: `title ${pct(b.title)}, H1 ${pct(b.h1)}, URL ${pct(b.url)}, headings ${pct(b.headings)}, body ${pct(b.body)} of keyword terms present`, source: 'module1_crawl', url: m.url },
          ...competitorEvidenceItems(primary.competitors).slice(0, 2),
        ],
        confidence: round(0.55 + Math.min(0.25, (opts.strongScore - b.total))),
      });
    }
    if (m.missingSubtopics.length) {
      out.push({
        type: 'missing_subtopic',
        keywordId: primary.id,
        keyword: primary.keyword,
        recommendedAction: 'add_section',
        existingPageIds: [m.pageId],
        competitorUrls: [],
        reason: `Top results for "${primary.keyword}" repeatedly cover ${m.missingSubtopics.join(', ')}; ${m.url} does not mention them.`,
        evidence: m.missingSubtopics.map((t) => ({ kind: 'serp_topic', detail: `"${t}" appears across ranking results/questions but not on the page`, source: primary.serp ? 'serp' : 'unknown', url: m.url })),
        confidence: round(Math.min(0.8, 0.45 + 0.07 * m.missingSubtopics.length)),
      });
    }
    const unanswered = entry ? (primary.serp?.questions ?? []).filter((q) => questionCoverage(q, entry, primary.keyword) < 0.6) : [];
    if (unanswered.length) {
      out.push({
        type: 'missing_question',
        keywordId: primary.id,
        keyword: primary.keyword,
        recommendedAction: 'add_faq',
        existingPageIds: [m.pageId],
        competitorUrls: [],
        reason: `${unanswered.length} related question(s) from the SERP are not answered on ${m.url}.`,
        evidence: unanswered.map((q) => ({ kind: 'people_also_ask', detail: q, source: 'serp', url: m.url })),
        confidence: 0.55,
      });
    }
  }

  // ---- F: cannibalisation candidates (need overlap on >= 2 keywords, or Search Console showing both pages for a query)
  const seenPairs = new Map<string, { overlap: number; finding: GapFinding }>();
  for (const c of clusters) {
    const members = c.memberIds.map((id) => kwById.get(id)!).filter(Boolean);
    // Pages compete only if (1) they serve the cluster's intent (a category page and a how-to guide target different
    // needs; unknown intent is kept) and (2) their own topics are near-equivalent (a generic "running shoes" page and a
    // specific "trail running shoes" page are parent/child, not duplicates).
    const clusterFamily = INTENT_FAMILY[kwById.get(c.primaryId)?.intent ?? 'uncertain'];
    const intentOk = (pageId: string) => {
      const pf = INTENT_FAMILY[entryById.get(pageId)?.intent ?? 'uncertain'];
      return pf === 'any' || clusterFamily === 'any' || pf === clusterFamily;
    };
    const strongIds = new Set<string>();
    for (const m of members) for (const cand of m.match.candidates) if (cand.breakdown.total >= opts.strongScore && intentOk(cand.pageId)) strongIds.add(cand.pageId);
    const ids = [...strongIds];
    const conflict = new Set<string>();
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = entryById.get(ids[i]);
        const b = entryById.get(ids[j]);
        if (a && b && jaccard(a.topic, b.topic) >= SAME_TOPIC) {
          conflict.add(ids[i]);
          conflict.add(ids[j]);
        }
      }
    }
    const strongOf = (m: GapKeyword) => m.match.candidates.filter((x) => x.breakdown.total >= opts.strongScore && conflict.has(x.pageId));
    const pageIds = [...conflict];
    if (pageIds.length < 2) continue;
    // keywords on which at least two of the competing pages overlap
    const overlapKw = members.filter((m) => strongOf(m).length >= 2);
    const gscKw = members.filter((m) => new Set((m.owned ?? []).filter((o) => o.page && o.impressions > 0).map((o) => o.page)).size >= 2);
    if (overlapKw.length < 2 && gscKw.length === 0) continue;
    const involved = uniq(overlapKw.flatMap((m) => strongOf(m).map((x) => x.pageId)));
    const pagesInvolved = (involved.length ? involved : pageIds).slice(0, 5);
    const evidence: EvidenceItem[] = [
      ...overlapKw.slice(0, 4).map((m) => ({
        kind: 'keyword_overlap',
        detail: `"${m.keyword}": ${strongOf(m).map((x) => `${entryById.get(x.pageId)?.page.url ?? x.pageId} (${x.breakdown.total.toFixed(2)})`).join(' vs ')}`,
        source: 'module1_crawl',
      })),
      ...gscKw.slice(0, 3).map((m) => ({ kind: 'search_console', detail: `"${m.keyword}" has impressions for ${new Set((m.owned ?? []).map((o) => o.page)).size} different pages`, source: 'google_search_console' })),
    ];
    const pairKey = [...pagesInvolved].sort().join('|');
    const prev = seenPairs.get(pairKey);
    if (prev && prev.overlap >= overlapKw.length) continue;
    if (prev) out.splice(out.indexOf(prev.finding), 1);
    const finding: GapFinding = {
      type: 'cannibalization',
      keywordId: c.primaryId,
      keyword: kwById.get(c.primaryId)?.keyword ?? null,
      recommendedAction: 'consolidate_pages',
      existingPageIds: pagesInvolved,
      competitorUrls: [],
      reason: `${pagesInvolved.length} pages each match multiple keywords of the "${c.name}" cluster strongly${gscKw.length ? ' and Search Console shows both receiving impressions for the same queries' : ''}. This is a candidate, not a confirmed ranking conflict${gscKw.length ? '' : ' (no ranking data to confirm)'}.`,
      evidence,
      confidence: round(Math.min(gscKw.length ? 0.85 : 0.7, 0.45 + 0.1 * overlapKw.length + (gscKw.length ? 0.2 : 0))),
    };
    out.push(finding);
    seenPairs.set(pairKey, { overlap: overlapKw.length, finding });
  }
  return out;
}
