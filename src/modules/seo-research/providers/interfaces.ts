import type {
  CompetitorKeyword,
  CompetitorResearchRequest,
  KeywordMetricResult,
  KeywordMetricsOptions,
  KeywordResearchRequest,
  KeywordSuggestion,
  ProviderName,
  SerpResearchRequest,
  SerpResearchResult,
  TargetMarket,
} from '../types';

/** Common surface every adapter exposes. `cacheable:false` is used by the mock so test data never lands in the real cache. */
export interface ProviderBase {
  readonly name: ProviderName;
  readonly cacheable: boolean;
  /** USD per request if the operator configured a price; null means "unknown", never a guess. */
  readonly costPerRequestUsd: number | null;
}

export interface KeywordProvider extends ProviderBase {
  getKeywordSuggestions(request: KeywordResearchRequest): Promise<KeywordSuggestion[]>;
  getKeywordMetrics(keywords: string[], options: KeywordMetricsOptions): Promise<KeywordMetricResult[]>;
}

export interface SerpProvider extends ProviderBase {
  getSearchResults(request: SerpResearchRequest): Promise<SerpResearchResult>;
}

export interface CompetitorProvider extends ProviderBase {
  getCompetitorKeywords(request: CompetitorResearchRequest): Promise<CompetitorKeyword[]>;
}

export interface OwnedSiteQuery {
  query: string;
  page: string | null;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

/** First-party performance data (Search Console). Only valid for sites the operator is authorised for. */
export interface OwnedSiteProvider extends ProviderBase {
  getOwnedSiteQueries(request: { siteUrl: string; target: TargetMarket; limit: number }): Promise<OwnedSiteQuery[]>;
}

export interface ResearchProviders {
  keyword?: KeywordProvider;
  serp?: SerpProvider;
  competitor?: CompetitorProvider;
  ownedSite?: OwnedSiteProvider;
}

/** Error from an adapter; `retryable` drives the shared retry helper. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly provider: string,
    public readonly retryable = false,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
