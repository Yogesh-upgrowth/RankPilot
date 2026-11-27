import { ContentOpportunity, KeywordCluster, KeywordModel } from '../../seo-research/models';
import { STRATEGY_SCORING_VERSION, type ContentType, type PriorityFactor, type PriorityTier, type SearchIntent, type StrategyTopic, type TopicPriority } from '../types';
import { clamp, round, termCoverage, uniq } from '../utils/text';
import type { PageRef } from './context';
import { suggestInternalLinks } from './internalLinking';

const QUESTION_RE = /^(who|what|why|how|when|where|which|can|could|does|do|is|are|should|will)\b/i;

export const PRIORITY_WEIGHTS = { opportunityScore: 35, businessRelevance: 15, contentGap: 15, intentClarity: 10, competition: 10, existingPage: 10, effort: 5 } as const;
const TIER_HIGH = 65;
const TIER_MEDIUM = 45;

/** Rough relative effort by content type (higher = easier / cheaper to produce). A heuristic, not a measurement. */
const EFFORT_EASE: Record<ContentType, number> = { faq_page: 90, how_to_guide: 75, product_page: 70, blog_article: 65, landing_page: 60, service_page: 55, category_page: 55, comparison_article: 45, guide: 40, case_study: 30 };

const CLUSTER_TYPE: Record<string, ContentType> = {
  category_page: 'category_page',
  product_page: 'product_page',
  blog_article: 'blog_article',
  guide: 'guide',
  landing_page: 'landing_page',
  comparison_page: 'comparison_article',
  faq_page: 'faq_page',
  local_page: 'service_page',
  existing_page_update: 'blog_article',
};

export function inferContentType(keyword: string, intent: SearchIntent, clusterType: string | null): ContentType {
  if (clusterType && CLUSTER_TYPE[clusterType]) return CLUSTER_TYPE[clusterType];
  const k = keyword.toLowerCase();
  if (/^how to\b/.test(k)) return 'how_to_guide';
  if (/\b(vs|versus|compare|comparison|alternatives?)\b/.test(k)) return 'comparison_article';
  if (/\b(best|top|reviews?)\b/.test(k) && (intent === 'commercial' || intent === 'transactional')) return 'comparison_article';
  switch (intent) {
    case 'informational':
      return 'blog_article';
    case 'commercial':
      return 'guide';
    case 'local':
      return 'service_page';
    default:
      return 'landing_page';
  }
}

export function scoreTopic(i: { opportunityScore: number | null; businessRelevance: number | null; contentGap: number | null; intent: SearchIntent; intentConfidence: number | null; difficulty: number | null; action: 'create_new' | 'update_existing'; pageMatch: number | null; contentType: ContentType }): TopicPriority {
  const w = PRIORITY_WEIGHTS;
  const effort = clamp(EFFORT_EASE[i.contentType] + (i.action === 'update_existing' ? 10 : 0), 0, 100);
  const raw: { f: PriorityFactor['factor']; v: number | null; why: string }[] = [
    { f: 'opportunityScore', v: i.opportunityScore, why: i.opportunityScore === null ? 'No Module 2 opportunity score for this keyword.' : `Module 2 opportunity score ${i.opportunityScore}/100.` },
    { f: 'businessRelevance', v: i.businessRelevance, why: i.businessRelevance === null ? 'Business relevance unavailable.' : `Module 2 business-relevance factor ${i.businessRelevance}/100.` },
    { f: 'contentGap', v: i.contentGap, why: i.contentGap === null ? 'Content-gap factor unavailable.' : `Module 2 content-gap factor ${i.contentGap}/100.` },
    {
      f: 'intentClarity',
      v: i.intent === 'uncertain' ? 20 : i.intentConfidence === null ? null : round(i.intentConfidence * 100, 0),
      why: i.intent === 'uncertain' ? 'Search intent is uncertain, so the right content format is less clear.' : `Intent classified as ${i.intent}${i.intentConfidence === null ? ' (confidence unavailable)' : ` (confidence ${round(i.intentConfidence, 2)})`}.`,
    },
    { f: 'competition', v: i.difficulty === null ? null : clamp(100 - i.difficulty, 0, 100), why: i.difficulty === null ? 'Keyword difficulty unavailable; competition is not scored (weight redistributed).' : `Keyword difficulty ${i.difficulty}/100 (lower difficulty scores higher).` },
    {
      f: 'existingPage',
      v: i.action === 'create_new' ? 70 : i.pageMatch === null ? null : round((1 - i.pageMatch) * 100, 0),
      why: i.action === 'create_new' ? 'No existing page covers this keyword well, so new content fills a gap.' : i.pageMatch === null ? 'Existing page strength unavailable.' : `Existing page matches the keyword at ${round(i.pageMatch, 2)}; a weaker match leaves more room to improve.`,
    },
    { f: 'effort', v: effort, why: `Estimated production ease for a ${i.contentType.replace(/_/g, ' ')} (heuristic).` },
  ];
  const totalW = Object.values(w).reduce((a, b) => a + b, 0);
  const availW = raw.filter((r) => r.v !== null).reduce((a, r) => a + w[r.f], 0);
  const factors: PriorityFactor[] = raw.map((r) => ({
    factor: r.f,
    weight: w[r.f],
    effectiveWeight: r.v === null || availW === 0 ? 0 : round((w[r.f] / availW) * 100, 2),
    value: r.v,
    available: r.v !== null,
    explanation: r.why,
  }));
  const score = availW === 0 ? 0 : round(raw.reduce((a, r) => a + (r.v === null ? 0 : (r.v * w[r.f]) / availW), 0), 1);
  const tier: PriorityTier = score >= TIER_HIGH ? 'high' : score >= TIER_MEDIUM ? 'medium' : 'low';
  const top = [...factors].filter((f) => f.available).sort((a, b) => (b.value ?? 0) * b.effectiveWeight - (a.value ?? 0) * a.effectiveWeight)[0];
  return {
    score,
    tier,
    factors,
    explanation: `Priority ${score}/100 (${tier}). Weighted from ${factors.filter((f) => f.available).length}/${factors.length} available factors${top ? `; strongest contribution: ${top.factor}` : ''}. Search volume alone is never used as the reason.`,
    dataCompleteness: round(availW / totalW, 2),
    scoringVersion: STRATEGY_SCORING_VERSION,
  };
}

export interface SelectionResult {
  topics: Omit<StrategyTopic, 'title' | 'angle' | 'targetAudience' | 'rationale'>[];
  refreshOpportunities: { pageId: string; url: string; reason: string; missingSubtopics: string[]; matchScore: number }[];
  skippedAlreadyCovered: number;
  limitations: string[];
}

const TIER_RANK: Record<PriorityTier, number> = { high: 3, medium: 2, low: 1 };

/** Deterministic topic selection and prioritisation from Module 2 research. No AI is involved here. */
export async function selectTopics(opts: {
  research: any;
  inventory: PageRef[];
  mappings: Map<string, any>;
  maxTopics: number;
  contentTypes?: ContentType[];
  strongScore?: number;
}): Promise<SelectionResult> {
  const rid = opts.research._id;
  const strong = opts.strongScore ?? opts.research.settings?.mappingStrongScore ?? 0.7;
  const limitations: string[] = [];
  const [kws, clusters, opps]: [any[], any[], any[]] = await Promise.all([
    KeywordModel.find({ researchId: rid }).sort({ rank: -1 }).limit(600).lean(),
    KeywordCluster.find({ researchId: rid }).lean(),
    ContentOpportunity.find({ researchId: rid, status: 'open' }).lean(),
  ]);
  const clusterById = new Map(clusters.map((c) => [String(c._id), c]));
  const oppsByKeyword = new Map<string, any[]>();
  for (const o of opps) if (o.keywordId) oppsByKeyword.set(String(o.keywordId), [...(oppsByKeyword.get(String(o.keywordId)) ?? []), o]);
  const questions = kws.filter((k) => QUESTION_RE.test(k.keyword));
  const invById = new Map(opts.inventory.map((p) => [p.id, p]));

  if (kws.length === 0) limitations.push('The research contains no keywords; nothing to select topics from.');
  if (!kws.some((k) => k.opportunity?.score != null)) limitations.push('No keyword has a Module 2 opportunity score, so priorities rely on the remaining factors only.');
  if (opps.length === 0) limitations.push('The research has no open content opportunities/gaps; actions are inferred from page matches only.');

  const heads: any[] = [];
  const seen = new Set<string>();
  for (const k of kws) {
    if (QUESTION_RE.test(k.keyword) || k.opportunity?.score == null) continue;
    const key = k.clusterId ? `c:${k.clusterId}` : `k:${k._id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cluster = k.clusterId ? clusterById.get(String(k.clusterId)) : null;
    // Prefer the cluster's own primary keyword as the topic head when it was researched.
    const head = (cluster && kws.find((x) => x.normalizedKeyword === cluster.primaryKeyword && x.opportunity?.score != null)) || k;
    heads.push(head);
  }

  const topics: SelectionResult['topics'] = [];
  let covered = 0;
  for (const k of heads) {
    const cluster = k.clusterId ? clusterById.get(String(k.clusterId)) : null;
    const kOpps = oppsByKeyword.get(String(k._id)) ?? [];
    const best = k.scoreInputs?.bestPage ?? null;
    const mapping = best?.pageId ? opts.mappings.get(String(best.pageId)) : null;
    const updateOpp = kOpps.find((o) => ['under_optimized_page', 'missing_subtopic', 'missing_question', 'cannibalization'].includes(o.type));
    const createOpp = kOpps.find((o) => ['missing_keyword', 'new_content'].includes(o.type));
    const matchScore: number | null = mapping?.matchScore ?? best?.score ?? null;
    let action: 'create_new' | 'update_existing';
    if (updateOpp) action = 'update_existing';
    else if (createOpp) action = 'create_new';
    else if (best && matchScore !== null && matchScore >= strong) {
      covered += 1;
      continue; // an existing page already covers it and research found nothing to add
    } else if (best && matchScore !== null && matchScore >= (opts.research.settings?.mappingMinScore ?? 0.35)) action = 'update_existing';
    else action = 'create_new';

    const existingId: string | null = action === 'update_existing' ? String(updateOpp?.existingPageIds?.[0] ?? best?.pageId ?? '') || null : null;
    const existingPage = existingId ? invById.get(existingId) : null;
    if (action === 'update_existing' && !existingPage) {
      // The page is not in the usable crawl (removed or failed); treat it as a new-content opportunity instead of linking to a ghost.
      action = 'create_new';
    }
    const intent = (k.searchIntent ?? 'uncertain') as SearchIntent;
    const contentType = inferContentType(k.keyword, intent, cluster?.recommendedContentType ?? null);
    if (opts.contentTypes?.length && !opts.contentTypes.includes(contentType)) continue;

    const factor = (name: string): number | null => {
      const f = (k.opportunity?.factors ?? []).find((x: any) => x.factor === name);
      return f && f.available ? (f.value as number) : null;
    };
    const priority = scoreTopic({
      opportunityScore: k.opportunity?.score ?? null,
      businessRelevance: factor('businessRelevance'),
      contentGap: factor('contentGap'),
      intent,
      intentConfidence: k.intentConfidence ?? null,
      difficulty: k.metrics?.keywordDifficulty ?? null,
      action,
      pageMatch: action === 'update_existing' ? matchScore : null,
      contentType,
    });
    const clusterKws: string[] = cluster ? kws.filter((x) => String(x.clusterId) === String(k.clusterId)).map((x) => x.keyword as string) : [];
    const secondary = uniq(clusterKws.filter((x) => x !== k.keyword && !QUESTION_RE.test(x))).slice(0, 5);
    const relatedQuestions = uniq(questions.filter((q) => (k.clusterId && String(q.clusterId) === String(k.clusterId)) || termCoverage(q.keyword, k.keyword) >= 0.6).map((q) => q.keyword as string)).slice(0, 6);
    const links = suggestInternalLinks({
      inventory: opts.inventory,
      keywords: [k.keyword, ...secondary.slice(0, 2)],
      source: existingPage ? { id: existingPage.id, url: existingPage.url } : null,
      excludeUrls: existingPage ? new Set([existingPage.url.toLowerCase()]) : undefined,
      mappings: opts.mappings,
      limit: 3,
    });
    topics.push({
      id: `t_${String(k._id).slice(-8)}`,
      sequence: 0,
      action,
      keyword: k.keyword,
      keywordId: String(k._id),
      clusterId: k.clusterId ? String(k.clusterId) : null,
      secondaryKeywords: secondary,
      relatedQuestions,
      contentType,
      searchIntent: intent,
      existingPageId: existingPage?.id ?? null,
      existingPageUrl: existingPage?.url ?? null,
      priority,
      internalLinks: links,
      evidence: kOpps.slice(0, 3).flatMap((o) => [{ kind: o.type as string, detail: String(o.reason), source: 'module2_opportunity' }, ...((o.evidence ?? []).slice(0, 2).map((e: any) => ({ kind: String(e.kind), detail: String(e.detail), source: String(e.source ?? 'module2'), url: e.url as string | undefined })))]),
      opportunityIds: kOpps.map((o) => String(o._id)),
      metrics: { searchVolume: k.metrics?.searchVolume ?? null, keywordDifficulty: k.metrics?.keywordDifficulty ?? null, cpc: k.metrics?.cpc ?? null, source: k.metrics?.source ?? null },
    });
  }

  topics.sort((a, b) => TIER_RANK[b.priority.tier] - TIER_RANK[a.priority.tier] || b.priority.score - a.priority.score || a.keyword.localeCompare(b.keyword));
  const picked = topics.slice(0, opts.maxTopics).map((t, i) => ({ ...t, sequence: i + 1 }));
  if (topics.length > picked.length) limitations.push(`${topics.length - picked.length} lower-priority topic(s) were left out (maxTopics ${opts.maxTopics}).`);
  if (covered > 0) limitations.push(`${covered} keyword(s) were skipped because an existing page already covers them strongly and research found nothing to add.`);

  const refreshOpportunities = [...opts.mappings.values()]
    .filter((m) => invById.has(String(m.pageId)) && (m.matchScore < strong || (m.missingSubtopics ?? []).length > 0))
    .sort((a, b) => a.matchScore - b.matchScore)
    .slice(0, 20)
    .map((m) => ({ pageId: String(m.pageId), url: String(m.url), reason: (m.missingSubtopics ?? []).length ? `Misses topics covered by comparable results: ${(m.missingSubtopics as string[]).slice(0, 4).join(', ')}` : `Only a partial match (${round(m.matchScore, 2)}) for "${m.primaryKeyword ?? 'its keyword'}"`, missingSubtopics: m.missingSubtopics ?? [], matchScore: m.matchScore }));

  return { topics: picked, refreshOpportunities, skippedAlreadyCovered: covered, limitations };
}
