/**
 * Module 2 (SEO Research Agent) types. This file is the source of truth for the versioned output contract that
 * Modules 3-5 consume. Additive changes keep 1.x; renames/removals/semantic changes bump the major version.
 *
 * Data-honesty rules enforced throughout: provider metrics are `number | null` (null = unavailable, never zero),
 * every provider-backed value carries its `source`, and nothing is invented to fill a gap.
 */
export const RESEARCH_SCHEMA_VERSION = '1.0';
export const OPPORTUNITY_SCORING_VERSION = 'rankpilot_research_v1';

// ------------------------------------------------------------------ shared
export type SearchIntent = 'informational' | 'navigational' | 'commercial' | 'transactional' | 'local' | 'uncertain';
export type ProviderName =
  | 'mock' | 'dataforseo' | 'google_search_console' | 'site_content' | 'user' | 'serp' | 'competitor'
  | 'free' | 'serper' | 'serpapi' | 'searxng' | 'brave'
  | 'googleads' | 'apify' | 'bing' | 'import' | 'google_suggest' | 'ddg_suggest';

/** Short tail: 1-2 words; medium: 3; long tail: 4 or more (or a question). */
export type KeywordTail = 'short' | 'medium' | 'long';

/** One service's answer for one keyword, kept with where and when it came from. */
export interface VolumeObservation {
  /** googleads, dataforseo, apify, bing, or import:<what was uploaded> */
  source: string;
  /** average monthly searches; for bing, Bing's own searches (not Google's) */
  value: number | null;
  /** a range instead of a number (Keyword Planner shows "1K-10K" to accounts without ad spend) */
  low: number | null;
  high: number | null;
  measuredAt: string;
}

/** How a keyword's volume was arrived at, and whether independent sources agree. */
export interface VolumeDetail {
  /** measured: Google's own figure; range: Google gave only a range; estimate: from Bing, scaled; none */
  kind: 'measured' | 'range' | 'estimate' | 'none';
  low: number | null;
  high: number | null;
  /** agree: two independent Google figures match; single: one Google figure, not cross-checked yet; disagree; estimate_only; none */
  agreement: 'agree' | 'single' | 'disagree' | 'estimate_only' | 'none';
  detail: string;
  observations: VolumeObservation[];
}
export type Priority = 'high' | 'medium' | 'low';

export interface TargetMarket {
  country: string;
  language: string;
  location?: string;
}

// ------------------------------------------------------------------ keywords
export interface KeywordMetrics {
  searchVolume: number | null;
  keywordDifficulty: number | null; // 0-100
  cpc: number | null;
  competition: number | null; // 0-1
  trend: number[];
  /** Which provider produced these numbers; null when no provider returned data. */
  source: ProviderName | null;
  retrievedAt: string | null;
  /** Where the volume came from and how far it is cross-checked (free keyword chain only). */
  volume?: VolumeDetail;
  tail?: KeywordTail;
}

export const EMPTY_METRICS: KeywordMetrics = {
  searchVolume: null,
  keywordDifficulty: null,
  cpc: null,
  competition: null,
  trend: [],
  source: null,
  retrievedAt: null,
};

export interface IntentClassification {
  intent: SearchIntent;
  confidence: number; // 0-1
  method: 'rules' | 'serp' | 'rules+serp' | 'llm' | 'none';
  explanation: string;
  evidence: string[];
}

export interface KeywordSuggestion {
  keyword: string;
  source: ProviderName;
  /** Seed this suggestion was derived from, when known. */
  seed?: string;
  kind?: 'related' | 'long_tail' | 'question' | 'seed';
}

export interface KeywordResearchRequest {
  seeds: string[];
  target: TargetMarket;
  limit: number;
}

export interface KeywordMetricsOptions {
  target: TargetMarket;
  /** Skip the cache and re-fetch (used by the refresh endpoints). */
  force?: boolean;
}

export interface KeywordMetricResult extends KeywordMetrics {
  keyword: string;
}

// ------------------------------------------------------------------ SERP
export interface SerpResult {
  position: number;
  title: string;
  url: string;
  domain: string;
  snippet: string | null;
  type: 'organic' | 'featured_snippet' | 'other';
}

export interface SerpResearchRequest {
  keyword: string;
  target: TargetMarket;
  depth: number;
  force?: boolean;
}

export interface SerpResearchResult {
  keyword: string;
  /** google, except Brave's own index (the last, optional link of the free chain) */
  searchEngine: 'google' | 'brave';
  country: string;
  language: string;
  location: string | null;
  results: SerpResult[];
  featuredSnippet: { url: string; title: string; text: string | null } | null;
  relatedQuestions: string[];
  relatedSearches: string[];
  serpFeatures: string[];
  source: ProviderName;
  retrievedAt: string;
  /** a Google URL that reproduces this result page (DataForSEO check_url), when the provider returns one */
  checkUrl?: string | null;
  /** what the provider itself charged for this request in USD, when it reports it (null = not reported) */
  costUsd?: number | null;
}

export interface SerpAnalysis {
  keyword: string;
  dominantIntent: IntentClassification;
  contentFormats: Record<string, number>;
  commonTopics: { term: string; count: number }[];
  questions: string[];
  domains: { domain: string; count: number; bestPosition: number }[];
  serpFeatures: string[];
}

// ------------------------------------------------------------------ competitors
export interface CompetitorKeyword {
  domain: string;
  keyword: string;
  position: number | null;
  url: string | null;
  searchVolume: number | null;
  source: ProviderName;
  retrievedAt: string;
}

export interface CompetitorResearchRequest {
  domain: string;
  target: TargetMarket;
  limit: number;
  force?: boolean;
}

export interface CompetitorRankingPage {
  keyword: string;
  url: string;
  title: string | null;
  position: number | null;
  source: ProviderName;
  headings?: string[];
  wordCount?: number | null;
}

export interface CompetitorAnalysisResult {
  domain: string;
  rankingPages: CompetitorRankingPage[];
  keywordsRanking: string[];
  keywordOverlap: string[]; // ranks AND is in our research set
  uniqueKeywordOpportunities: string[]; // competitor ranks, our site has no page
  contentTopics: { term: string; count: number }[];
  contentFormats: Record<string, number>;
  providerData: { keywordsFromProvider: number; serpAppearances: number; metricsAvailable: boolean };
  note: string | null;
  lastUpdated: string;
}

// ------------------------------------------------------------------ keywords (stored)
export interface KeywordResearchResult {
  id: string;
  keyword: string;
  normalizedKeyword: string;
  sources: ProviderName[];
  metrics: KeywordMetrics;
  country: string;
  language: string;
  searchIntent: SearchIntent;
  intentConfidence: number;
  intent: IntentClassification;
  relatedKeywords: string[];
  clusterId: string | null;
  opportunity: OpportunityScore | null;
  lastUpdated: string;
}

// ------------------------------------------------------------------ clusters
export interface KeywordClusterResult {
  id: string;
  name: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  searchIntent: SearchIntent;
  relatedPageIds: string[];
  recommendedContentType: 'category_page' | 'product_page' | 'blog_article' | 'guide' | 'landing_page' | 'comparison_page' | 'faq_page' | 'local_page' | 'existing_page_update';
  confidence: number;
  keywordCount: number;
}

// ------------------------------------------------------------------ page mapping
export interface PageKeywordMapping {
  pageId: string;
  url: string;
  title: string | null;
  primaryKeyword: string | null;
  secondaryKeywords: string[];
  searchIntent: SearchIntent;
  clusterId: string | null;
  titleRelevance: number; // 0-1, share of primary-keyword terms present in title
  headingRelevance: number; // 0-1, same for H1/H2/H3
  missingSubtopics: string[];
  recommendations: string[];
  /** Match strength of the primary keyword to this page, 0-1. */
  matchScore: number;
}

// ------------------------------------------------------------------ opportunities / gaps
export type OpportunityType = 'missing_keyword' | 'under_optimized_page' | 'missing_subtopic' | 'missing_question' | 'new_content' | 'cannibalization';
export type RecommendedAction = 'create_new_page' | 'optimize_existing_page' | 'add_section' | 'add_faq' | 'consolidate_pages' | 'review';

export interface EvidenceItem {
  kind: string;
  detail: string;
  source: string;
  url?: string;
}

export interface ScoreFactor {
  factor: 'businessRelevance' | 'searchDemand' | 'rankingFeasibility' | 'searchIntentMatch' | 'contentGap' | 'existingContent';
  weight: number; // configured weight
  effectiveWeight: number; // after redistribution (0 if unavailable)
  value: number | null; // 0-100, null = unavailable
  available: boolean;
  explanation: string;
}

export interface OpportunityScore {
  score: number; // 0-100
  priority: Priority;
  factors: ScoreFactor[];
  explanation: string;
  dataCompleteness: number; // 0-1, share of configured weight backed by real data
  scoringVersion: string;
}

export interface ContentOpportunityResult {
  id: string;
  type: OpportunityType;
  keyword: string | null;
  priority: Priority;
  score: number | null;
  scoreDetail: OpportunityScore | null;
  recommendedAction: RecommendedAction;
  existingPageIds: string[];
  competitorUrls: string[];
  reason: string;
  evidence: EvidenceItem[];
  confidence: number;
  status: 'open' | 'dismissed' | 'done';
}

export type ContentGapResult = ContentOpportunityResult;

// ------------------------------------------------------------------ settings / run input
export interface ResearchSettings {
  maxKeywords: number;
  maxSerpRequests: number;
  serpDepth: number;
  includeCompetitors: boolean;
  includeContentGaps: boolean;
  includeKeywordClustering: boolean;
  includeSiteKeywords: boolean;
  fetchCompetitorPages: boolean;
  useSearchConsole: boolean;
  clusterSimilarityThreshold: number;
  mappingMinScore: number;
  mappingStrongScore: number;
}

export interface ResearchInput {
  projectId: string;
  target: TargetMarket;
  seedKeywords: string[];
  competitors: string[];
  businessDescription?: string;
  industry?: string;
  settings: ResearchSettings;
}

// ------------------------------------------------------------------ run bookkeeping
export type StepName = 'load_site' | 'keyword_discovery' | 'keyword_metrics' | 'intent' | 'serp' | 'competitors' | 'clustering' | 'page_mapping' | 'content_gaps' | 'scoring' | 'report';
export type StepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface StepState {
  name: StepName;
  status: StepStatus;
  error: string | null;
  detail: string | null;
}

export interface ProviderUsageEntry {
  provider: string;
  kind: 'keyword_suggestions' | 'keyword_metrics' | 'serp' | 'competitor_keywords' | 'owned_site_performance';
  requests: number;
  cacheHits: number;
  failures: number;
  estimatedCostUsd: number | null; // null = no price configured
}

// ------------------------------------------------------------------ output contract
export interface ResearchSummary {
  totalKeywords: number;
  keywordsWithMetrics: number;
  keywordClusters: number;
  contentOpportunities: number;
  competitorsAnalyzed: number;
  pagesMapped: number;
  serpRequests: number;
}

export interface SeoResearchOutput {
  schemaVersion: string;
  researchId: string;
  projectId: string;
  targetDomain: string;
  target: TargetMarket;
  keywordResearch: KeywordResearchResult[];
  keywordClusters: KeywordClusterResult[];
  competitorAnalysis: CompetitorAnalysisResult[];
  contentGaps: ContentGapResult[];
  pageKeywordMappings: PageKeywordMapping[];
  opportunities: ContentOpportunityResult[];
  summary: ResearchSummary;
  intentDistribution: Record<SearchIntent, number>;
  dataSources: { name: string; kind: string; retrievedAt: string | null; note?: string }[];
  providerUsage: ProviderUsageEntry[];
  failedSteps: { step: StepName; error: string }[];
  limitations: string[];
  generatedAt: string;
}
