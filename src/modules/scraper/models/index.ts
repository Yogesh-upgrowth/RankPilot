import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

const opts = { timestamps: false, versionKey: false } as const;

// ---------------------------------------------------------------- CrawlProject
const crawlProjectSchema = new Schema(
  {
    name: { type: String, required: true },
    rootDomain: { type: String, required: true, index: true },
    rootUrl: { type: String, required: true },
    sitemapUrl: { type: String, default: null },
    inputType: { type: String, enum: ['url', 'domain', 'sitemap', 'urls'], required: true },
    seedUrls: { type: [String], default: [] },
    config: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['pending', 'running', 'completed', 'failed'], default: 'pending', index: true },
    createdAt: { type: Date, default: Date.now, index: true },
  },
  opts,
);
export type CrawlProjectDoc = InferSchemaType<typeof crawlProjectSchema> & { _id: mongoose.Types.ObjectId };
export const CrawlProject: Model<CrawlProjectDoc> =
  (mongoose.models.CrawlProject as Model<CrawlProjectDoc>) || mongoose.model<CrawlProjectDoc>('CrawlProject', crawlProjectSchema);

// ---------------------------------------------------------------- CrawledPage
const crawledPageSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'CrawlProject', required: true },
    requestedUrl: { type: String, required: true },
    /** Canonical form used for dedup. Unique per project. */
    normalizedUrl: { type: String, required: true },
    finalUrl: { type: String, required: true },
    httpStatus: { type: Number, required: true },
    depth: { type: Number, default: 0 },
    schemaVersion: { type: String, required: true },
    seo: { type: Schema.Types.Mixed, required: true },
    headings: { type: Schema.Types.Mixed, required: true },
    mainContent: { type: Schema.Types.Mixed, required: true },
    pageContent: { type: Schema.Types.Mixed },
    images: { type: [Schema.Types.Mixed], default: [] },
    links: { type: Schema.Types.Mixed, required: true },
    structuredData: { type: Schema.Types.Mixed, required: true },
    technical: { type: Schema.Types.Mixed, required: true },
    coverage: { type: Schema.Types.Mixed },
    provider: { type: String, enum: ['fetch', 'playwright', 'firecrawl'], required: true },
    extractionStatus: { type: String, enum: ['good', 'thin', 'failed'], required: true },
    qualityReasons: { type: [String], default: [] },
    providerTrail: { type: [Schema.Types.Mixed], default: [] },
    contentHash: { type: String, required: true },
    textHash: { type: String, required: true },
    titleKey: { type: String, default: null },
    descriptionKey: { type: String, default: null },
    rawHtml: { type: String },
    crawledAt: { type: Date, default: Date.now },
    lastChangedAt: { type: Date, default: Date.now },
  },
  opts,
);
crawledPageSchema.index({ projectId: 1, normalizedUrl: 1 }, { unique: true });
crawledPageSchema.index({ projectId: 1, titleKey: 1 });
crawledPageSchema.index({ projectId: 1, descriptionKey: 1 });
crawledPageSchema.index({ projectId: 1, textHash: 1 });
crawledPageSchema.index({ projectId: 1, extractionStatus: 1 });
export type CrawledPageDoc = InferSchemaType<typeof crawledPageSchema> & { _id: mongoose.Types.ObjectId };
export const CrawledPage: Model<CrawledPageDoc> =
  (mongoose.models.CrawledPage as Model<CrawledPageDoc>) || mongoose.model<CrawledPageDoc>('CrawledPage', crawledPageSchema);

// ---------------------------------------------------------------- SEOAudit
const seoAuditSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'CrawlProject', required: true },
    pageId: { type: Schema.Types.ObjectId, ref: 'CrawledPage', required: true },
    pageContentHash: { type: String, required: true },
    schemaVersion: { type: String, required: true },
    scoreType: { type: String, required: true },
    totalScore: { type: Number, required: true, min: 0, max: 100 },
    categoryScores: { type: [Schema.Types.Mixed], default: [] },
    checks: { type: [Schema.Types.Mixed], default: [] },
    issues: { type: [Schema.Types.Mixed], default: [] },
    recommendations: { type: [Schema.Types.Mixed], default: [] },
    offPage: { type: Schema.Types.Mixed },
    semanticAnalysis: { type: Schema.Types.Mixed },
    auditedAt: { type: Date, default: Date.now },
  },
  opts,
);
// One current audit per page (re-audits replace it)
seoAuditSchema.index({ pageId: 1 }, { unique: true });
seoAuditSchema.index({ projectId: 1, totalScore: 1 });
export type SEOAuditDoc = InferSchemaType<typeof seoAuditSchema> & { _id: mongoose.Types.ObjectId };
export const SEOAudit: Model<SEOAuditDoc> =
  (mongoose.models.SEOAudit as Model<SEOAuditDoc>) || mongoose.model<SEOAuditDoc>('SEOAudit', seoAuditSchema);

// ---------------------------------------------------------------- CrawlJob
const crawlJobSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'CrawlProject', required: true, index: true },
    queueJobId: { type: String, default: null },
    status: { type: String, enum: ['queued', 'active', 'completed', 'failed'], default: 'queued', index: true },
    totalDiscovered: { type: Number, default: 0 },
    totalProcessed: { type: Number, default: 0 },
    successfulUrls: { type: Number, default: 0 },
    failedUrls: { type: Number, default: 0 },
    skippedUrls: { type: Number, default: 0 },
    unchangedUrls: { type: Number, default: 0 },
    retryCount: { type: Number, default: 0 },
    providerUsage: {
      type: Schema.Types.Mixed,
      default: () => ({ fetch: 0, playwright: 0, firecrawl: 0 }),
    },
    storedByProvider: {
      type: Schema.Types.Mixed,
      default: () => ({ fetch: 0, playwright: 0, firecrawl: 0 }),
    },
    skippedDetails: {
      type: [{ url: String, reason: String, finalUrl: String, provider: String, _id: false }],
      default: [],
    },
    estimatedCredits: { type: Number, default: 0 },
    estimatedCostUsd: { type: Number, default: 0 },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    failures: { type: [{ url: String, error: String, _id: false }], default: [] },
    error: { type: String, default: null },
    queuedAt: { type: Date, default: Date.now },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  opts,
);
export type CrawlJobDoc = InferSchemaType<typeof crawlJobSchema> & { _id: mongoose.Types.ObjectId };
export const CrawlJob: Model<CrawlJobDoc> =
  (mongoose.models.CrawlJob as Model<CrawlJobDoc>) || mongoose.model<CrawlJobDoc>('CrawlJob', crawlJobSchema);
