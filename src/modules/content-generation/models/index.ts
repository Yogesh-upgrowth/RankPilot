import mongoose, { Schema, type Model } from 'mongoose';
import { BRIEF_STATUSES, CONTENT_STATUSES, CONTENT_TYPES, JOB_STATUSES, JOB_TYPES, OUTLINE_STATUSES, POINTS_OF_VIEW, STRATEGY_STATUSES, TONES } from '../types';
import type { ResponseCache } from '../providers/interfaces';

/** Light document type: shapes are enforced by the schemas below and by Zod at the API/LLM boundaries. */
export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };
/** `minimize: false` keeps empty objects (e.g. `extras: {}`) so stored snapshots round-trip byte-for-byte and their hashes stay verifiable. */
const opts = { timestamps: false, versionKey: false, minimize: false } as const;
const reg = <T = LeanDoc>(name: string, schema: Schema): Model<T> => (mongoose.models[name] as Model<T>) || (mongoose.model(name, schema) as unknown as Model<T>);
const usageField = { type: Schema.Types.Mixed, default: () => ({ inputTokens: 0, outputTokens: 0, calls: 0, cacheHits: 0, estimatedCostUsd: 0 }) };
const ref = (to: string, required = false) => ({ type: Schema.Types.ObjectId, ref: to, required, default: required ? undefined : null });

// ---------------------------------------------------------------- BrandVoice
const brandVoiceSchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    name: { type: String, required: true },
    brandName: { type: String, required: true },
    businessDescription: { type: String, default: null },
    targetAudience: { type: String, default: null },
    industry: { type: String, default: null },
    tone: { type: String, enum: TONES, required: true },
    writingStyle: { type: String, default: null },
    preferredVocabulary: { type: [String], default: [] },
    wordsToAvoid: { type: [String], default: [] },
    formattingPreferences: { type: String, default: null },
    readingLevel: { type: String, default: null },
    pointOfView: { type: String, enum: [...POINTS_OF_VIEW, null], default: null },
    ctaStyle: { type: String, default: null },
    guidelines: { type: String, default: null },
    sampleContent: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  opts,
);
brandVoiceSchema.index({ projectId: 1, name: 1 }, { unique: true });
export const BrandVoice = reg('ContentBrandVoice', brandVoiceSchema);

// ---------------------------------------------------------------- ContentStrategy
const strategySchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    researchId: { ...ref('SeoResearch', true), index: true },
    status: { type: String, enum: STRATEGY_STATUSES, default: 'generating', index: true },
    input: { type: Schema.Types.Mixed, default: {} },
    brandVoiceId: ref('ContentBrandVoice'),
    summary: { type: String, default: null },
    topics: { type: [Schema.Types.Mixed], default: [] },
    existingPageUpdates: { type: [Schema.Types.Mixed], default: [] },
    newPages: { type: [Schema.Types.Mixed], default: [] },
    refreshOpportunities: { type: [Schema.Types.Mixed], default: [] },
    limitations: { type: [String], default: [] },
    scoringVersion: { type: String, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    synthetic: { type: Boolean, default: false },
    usage: usageField,
    error: { type: String, default: null },
    paramsHash: { type: String, required: true, index: true },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    generatedAt: { type: Date, default: null },
  },
  opts,
);
export const ContentStrategy = reg('ContentStrategy', strategySchema);

// ---------------------------------------------------------------- ContentBrief
const briefSchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    researchId: { ...ref('SeoResearch', true), index: true },
    strategyId: ref('ContentStrategy'),
    topicId: { type: String, default: null },
    contentType: { type: String, enum: CONTENT_TYPES, required: true },
    topic: { type: String, required: true },
    primaryKeyword: { type: String, required: true },
    secondaryKeywords: { type: [String], default: [] },
    searchIntent: { type: String, required: true },
    targetAudience: { type: String, default: null },
    target: { type: Schema.Types.Mixed, required: true }, // { country, language }
    competitorUrls: { type: [String], default: [] },
    brandVoiceId: ref('ContentBrandVoice'),
    existingPageId: ref('CrawledPage'),
    /** Facts supplied by the user (product specs, case-study details). The only source for specifics. */
    facts: { type: [String], default: [] },
    note: { type: String, default: null },
    status: { type: String, enum: BRIEF_STATUSES, default: 'generating', index: true },
    brief: { type: Schema.Types.Mixed, default: null },
    /** Snapshot of the research metrics used (nullable, with source) instead of copying whole Module 2 documents. */
    keywordData: { type: Schema.Types.Mixed, default: null },
    internalLinks: { type: [Schema.Types.Mixed], default: [] },
    relatedQuestions: { type: [String], default: [] },
    dataNotes: { type: [String], default: [] },
    outline: { type: Schema.Types.Mixed, default: null },
    outlineStatus: { type: String, enum: OUTLINE_STATUSES, default: 'none' },
    revisionNotes: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    synthetic: { type: Boolean, default: false },
    usage: usageField,
    error: { type: String, default: null },
    paramsHash: { type: String, required: true, index: true },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  opts,
);
export const ContentBrief = reg('ContentBrief', briefSchema);

// ---------------------------------------------------------------- GeneratedContent
const generatedSchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    researchId: { ...ref('SeoResearch', true), index: true },
    briefId: { ...ref('ContentBrief', true), index: true },
    contentType: { type: String, enum: CONTENT_TYPES, required: true },
    purpose: { type: String, enum: ['new_content', 'improve_existing'], default: 'new_content' },
    sourcePageId: ref('CrawledPage'),
    title: { type: String, default: '' },
    slug: { type: String, default: '' },
    seoTitle: { type: String, default: '' },
    metaDescription: { type: String, default: '' },
    body: { type: Schema.Types.Mixed, default: () => ({ introduction: '', sections: [], conclusion: '' }) },
    faqs: { type: [Schema.Types.Mixed], default: [] },
    extras: { type: Schema.Types.Mixed, default: {} },
    claimsToVerify: { type: [String], default: [] },
    internalLinks: { type: [Schema.Types.Mixed], default: [] },
    targeting: { type: Schema.Types.Mixed, required: true },
    quality: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: CONTENT_STATUSES, default: 'generating', index: true },
    statusHistory: { type: [Schema.Types.Mixed], default: [] },
    version: { type: Number, default: 0 },
    reviewNotes: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    synthetic: { type: Boolean, default: false },
    usage: usageField,
    error: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    generatedAt: { type: Date, default: null },
  },
  opts,
);
generatedSchema.index({ projectId: 1, status: 1 });
export const GeneratedContent = reg('GeneratedContent', generatedSchema);

// ---------------------------------------------------------------- ContentVersion (append-only history)
const versionSchema = new Schema(
  {
    contentId: { ...ref('GeneratedContent', true), index: true },
    version: { type: Number, required: true },
    changeType: { type: String, enum: ['generated', 'edited', 'regenerated', 'section_regenerated', 'restored'], required: true },
    changeDescription: { type: String, required: true },
    actor: { type: String, required: true },
    previousSnapshot: { type: Schema.Types.Mixed, default: null },
    snapshot: { type: Schema.Types.Mixed, required: true },
    /** sha256 of the snapshot at write time; lets integrity be verified later. */
    snapshotHash: { type: String, required: true },
    restoredFromVersion: { type: Number, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  opts,
);
versionSchema.index({ contentId: 1, version: 1 }, { unique: true });
export const ContentVersion = reg('ContentVersion', versionSchema);

// ---------------------------------------------------------------- ContentJob
const stepSchema = new Schema({ name: String, status: String, detail: { type: String, default: null }, error: { type: String, default: null } }, { _id: false });
const jobSchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    researchId: ref('SeoResearch'),
    type: { type: String, enum: JOB_TYPES, required: true },
    status: { type: String, enum: JOB_STATUSES, default: 'queued', index: true },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    steps: { type: [stepSchema], default: [] },
    input: { type: Schema.Types.Mixed, default: {} },
    refs: { type: Schema.Types.Mixed, default: {} }, // { strategyId, briefId, contentId, refreshId }
    partial: { type: Boolean, default: false },
    usage: usageField,
    estimate: { type: Schema.Types.Mixed, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    synthetic: { type: Boolean, default: false },
    cancelRequested: { type: Boolean, default: false },
    error: { type: String, default: null },
    paramsHash: { type: String, required: true, index: true },
    actor: { type: String, default: 'api' },
    queuedAt: { type: Date, default: Date.now, index: true },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  opts,
);
export const ContentJob = reg('ContentJob', jobSchema);

// ---------------------------------------------------------------- ContentRefresh (refresh plans)
const refreshSchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    researchId: { ...ref('SeoResearch', true), index: true },
    status: { type: String, enum: ['generating', 'completed', 'failed'], default: 'generating' },
    params: { type: Schema.Types.Mixed, default: {} },
    brandVoiceId: ref('ContentBrandVoice'),
    summary: { type: Schema.Types.Mixed, default: null },
    pages: { type: [Schema.Types.Mixed], default: [] },
    limitations: { type: [String], default: [] },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    synthetic: { type: Boolean, default: false },
    usage: usageField,
    error: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    generatedAt: { type: Date, default: null },
  },
  opts,
);
export const ContentRefresh = reg('ContentRefresh', refreshSchema);

// ---------------------------------------------------------------- LLM response cache (TTL)
const cacheSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    provider: { type: String, required: true },
    model: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    expiresAt: { type: Date, required: true },
  },
  opts,
);
cacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const LlmCache = reg('ContentLlmCache', cacheSchema);

export class MongoResponseCache implements ResponseCache {
  async get(key: string) {
    const d: any = await LlmCache.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
    return d ? { data: d.payload, model: d.model, provider: d.provider } : null;
  }
  async set(key: string, value: { data: unknown; model: string; provider: string }, ttlMs: number) {
    await LlmCache.findOneAndUpdate({ key }, { $set: { key, provider: value.provider, model: value.model, payload: value.data, expiresAt: new Date(Date.now() + ttlMs) } }, { upsert: true });
  }
}
