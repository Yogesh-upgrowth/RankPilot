import mongoose, { Schema, type Model } from 'mongoose';
import type { CacheStore } from '../providers/instrument';

/** Light document type: fields are validated by the schemas; avoiding InferSchemaType keeps the TS compiler fast. */
export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

const opts = { timestamps: false, versionKey: false } as const;
const reg = <T = LeanDoc>(name: string, schema: Schema): Model<T> => (mongoose.models[name] as Model<T>) || (mongoose.model(name, schema) as unknown as Model<T>);
const objectIdArray = [{ type: Schema.Types.ObjectId, ref: 'CrawledPage' }];

// ---------------------------------------------------------------- SeoResearch
const seoResearchSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'CrawlProject', required: true, index: true },
    targetDomain: { type: String, required: true },
    target: { type: Schema.Types.Mixed, required: true }, // { country, language, location? }
    seedKeywords: { type: [String], default: [] },
    competitors: { type: [String], default: [] },
    businessDescription: { type: String, default: null },
    industry: { type: String, default: null },
    settings: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['pending', 'running', 'completed', 'partial', 'failed'], default: 'pending', index: true },
    schemaVersion: { type: String, required: true },
    providers: { type: Schema.Types.Mixed, default: {} }, // which provider served each capability
    summary: { type: Schema.Types.Mixed, default: null },
    intentDistribution: { type: Schema.Types.Mixed, default: null },
    dataSources: { type: [Schema.Types.Mixed], default: [] },
    providerUsage: { type: [Schema.Types.Mixed], default: [] },
    failedSteps: { type: [Schema.Types.Mixed], default: [] },
    limitations: { type: [String], default: [] },
    comparison: { type: [Schema.Types.Mixed], default: [] },
    paramsHash: { type: String, required: true, index: true },
    createdAt: { type: Date, default: Date.now, index: true },
    updatedAt: { type: Date, default: Date.now },
    generatedAt: { type: Date, default: null },
  },
  opts,
);
export type SeoResearchDoc = LeanDoc;
export const SeoResearch = reg<SeoResearchDoc>('SeoResearch', seoResearchSchema);

// ---------------------------------------------------------------- ResearchJob
const stepSchema = new Schema({ name: String, status: String, error: { type: String, default: null }, detail: { type: String, default: null } }, { _id: false });
const researchJobSchema = new Schema(
  {
    researchId: { type: Schema.Types.ObjectId, ref: 'SeoResearch', required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'CrawlProject', required: true, index: true },
    type: { type: String, enum: ['full', 'refresh_keywords', 'refresh_competitors'], default: 'full' },
    status: { type: String, enum: ['queued', 'active', 'completed', 'failed'], default: 'queued', index: true },
    partial: { type: Boolean, default: false },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    steps: { type: [stepSchema], default: [] },
    failedSteps: { type: [{ step: String, error: String, _id: false }], default: [] },
    providerUsage: { type: [Schema.Types.Mixed], default: [] },
    estimatedCostUsd: { type: Number, default: null },
    retryCount: { type: Number, default: 0 },
    error: { type: String, default: null },
    queuedAt: { type: Date, default: Date.now },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  opts,
);
export type ResearchJobDoc = LeanDoc;
export const ResearchJob = reg<ResearchJobDoc>('ResearchJob', researchJobSchema);

// ---------------------------------------------------------------- Keyword
const keywordSchema = new Schema(
  {
    researchId: { type: Schema.Types.ObjectId, ref: 'SeoResearch', required: true },
    keyword: { type: String, required: true },
    normalizedKeyword: { type: String, required: true },
    sources: { type: [String], default: [] },
    /** { searchVolume, keywordDifficulty, cpc, competition, trend, source, retrievedAt } - every metric nullable */
    metrics: { type: Schema.Types.Mixed, required: true },
    country: { type: String, required: true },
    language: { type: String, required: true },
    searchIntent: { type: String, enum: ['informational', 'navigational', 'commercial', 'transactional', 'local', 'uncertain'], default: 'uncertain' },
    intentConfidence: { type: Number, default: 0 },
    intent: { type: Schema.Types.Mixed },
    relatedKeywords: { type: [String], default: [] },
    clusterId: { type: Schema.Types.ObjectId, ref: 'KeywordCluster', default: null },
    opportunity: { type: Schema.Types.Mixed, default: null },
    /** priority tier * 1000 + score; see opportunityRank() */
    rank: { type: Number, default: -1 },
    ownedSite: { type: Schema.Types.Mixed, default: null },
    /** inputs the opportunity score was computed from, so metric refreshes can re-score without redoing mapping */
    scoreInputs: { type: Schema.Types.Mixed, default: null },
    lastUpdated: { type: Date, default: Date.now },
  },
  opts,
);
keywordSchema.index({ researchId: 1, normalizedKeyword: 1 }, { unique: true });
keywordSchema.index({ researchId: 1, searchIntent: 1 });
keywordSchema.index({ researchId: 1, clusterId: 1 });
keywordSchema.index({ researchId: 1, 'opportunity.priority': 1 });
keywordSchema.index({ researchId: 1, rank: -1 });
keywordSchema.index({ researchId: 1, 'metrics.searchVolume': -1 });
export type KeywordDoc = LeanDoc;
export const KeywordModel = reg<KeywordDoc>('ResearchKeyword', keywordSchema);

// ---------------------------------------------------------------- KeywordCluster
const clusterSchema = new Schema(
  {
    researchId: { type: Schema.Types.ObjectId, ref: 'SeoResearch', required: true },
    name: { type: String, required: true },
    primaryKeyword: { type: String, required: true },
    secondaryKeywords: { type: [String], default: [] },
    searchIntent: { type: String, default: 'uncertain' },
    relatedPageIds: objectIdArray,
    recommendedContentType: { type: String, required: true },
    confidence: { type: Number, default: 0 },
    keywordCount: { type: Number, default: 0 },
  },
  opts,
);
clusterSchema.index({ researchId: 1, primaryKeyword: 1 }, { unique: true });
export type ClusterDoc = LeanDoc;
export const KeywordCluster = reg<ClusterDoc>('KeywordCluster', clusterSchema);

// ---------------------------------------------------------------- Competitor
const competitorSchema = new Schema(
  {
    researchId: { type: Schema.Types.ObjectId, ref: 'SeoResearch', required: true },
    domain: { type: String, required: true },
    rankingPages: { type: [Schema.Types.Mixed], default: [] },
    keywordsRanking: { type: [String], default: [] },
    keywordOverlap: { type: [String], default: [] },
    uniqueKeywordOpportunities: { type: [String], default: [] },
    contentTopics: { type: [Schema.Types.Mixed], default: [] },
    contentFormats: { type: Schema.Types.Mixed, default: {} },
    providerData: { type: Schema.Types.Mixed, default: {} },
    note: { type: String, default: null },
    lastUpdated: { type: Date, default: Date.now },
  },
  opts,
);
competitorSchema.index({ researchId: 1, domain: 1 }, { unique: true });
export type CompetitorDoc = LeanDoc;
export const CompetitorModel = reg<CompetitorDoc>('ResearchCompetitor', competitorSchema);

// ---------------------------------------------------------------- ContentOpportunity
const opportunitySchema = new Schema(
  {
    researchId: { type: Schema.Types.ObjectId, ref: 'SeoResearch', required: true },
    type: { type: String, enum: ['missing_keyword', 'under_optimized_page', 'missing_subtopic', 'missing_question', 'new_content', 'cannibalization'], required: true },
    keywordId: { type: Schema.Types.ObjectId, ref: 'ResearchKeyword', default: null },
    keyword: { type: String, default: null },
    existingPageIds: objectIdArray,
    competitorUrls: { type: [String], default: [] },
    priority: { type: String, enum: ['high', 'medium', 'low'], default: 'low' },
    score: { type: Number, default: null },
    rank: { type: Number, default: -1 },
    scoreDetail: { type: Schema.Types.Mixed, default: null },
    recommendedAction: { type: String, required: true },
    reason: { type: String, required: true },
    evidence: { type: [Schema.Types.Mixed], default: [] },
    confidence: { type: Number, default: 0 },
    status: { type: String, enum: ['open', 'dismissed', 'done'], default: 'open' },
  },
  opts,
);
opportunitySchema.index({ researchId: 1, type: 1 });
opportunitySchema.index({ researchId: 1, priority: 1, score: -1 });
opportunitySchema.index({ researchId: 1, rank: -1 });
export type OpportunityDoc = LeanDoc;
export const ContentOpportunity = reg<OpportunityDoc>('ContentOpportunity', opportunitySchema);

// ---------------------------------------------------------------- PageKeywordMapping
const mappingSchema = new Schema(
  {
    researchId: { type: Schema.Types.ObjectId, ref: 'SeoResearch', required: true },
    pageId: { type: Schema.Types.ObjectId, ref: 'CrawledPage', required: true },
    url: { type: String, required: true },
    title: { type: String, default: null },
    primaryKeyword: { type: String, default: null },
    secondaryKeywords: { type: [String], default: [] },
    searchIntent: { type: String, default: 'uncertain' },
    clusterId: { type: Schema.Types.ObjectId, ref: 'KeywordCluster', default: null },
    titleRelevance: { type: Number, default: 0 },
    headingRelevance: { type: Number, default: 0 },
    missingSubtopics: { type: [String], default: [] },
    recommendations: { type: [String], default: [] },
    matchScore: { type: Number, default: 0 },
  },
  opts,
);
mappingSchema.index({ researchId: 1, pageId: 1 }, { unique: true });
export type MappingDoc = LeanDoc;
export const PageMappingModel = reg<MappingDoc>('PageKeywordMapping', mappingSchema);

// ---------------------------------------------------------------- ProviderCache (TTL)
const cacheSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    provider: { type: String, required: true },
    kind: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    fetchedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  opts,
);
cacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const ProviderCache = reg<{ key: string; payload: unknown; expiresAt: Date }>('ResearchProviderCache', cacheSchema);

export class MongoCacheStore implements CacheStore {
  async get<T>(key: string): Promise<T | null> {
    const doc = await ProviderCache.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
    return (doc?.payload as T) ?? null;
  }
  async set(key: string, value: unknown, ttlMs: number, meta: { provider: string; kind: string }): Promise<void> {
    await ProviderCache.findOneAndUpdate(
      { key },
      { $set: { key, provider: meta.provider, kind: meta.kind, payload: value, fetchedAt: new Date(), expiresAt: new Date(Date.now() + ttlMs) } },
      { upsert: true },
    );
  }
}
