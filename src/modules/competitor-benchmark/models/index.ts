import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * One competitor analysis: for each page of an audit (or a site audit), the keyword checked, what Google showed, the
 * competitor pages read and what they have that the page does not. Only headings, counts and types of competitor pages
 * are stored, never their text. Pages are saved one by one (and each competitor as soon as it is read), so a run that
 * continues in a fresh serverless invocation never repeats work. `expiresAt` follows AUDIT_RETENTION_DAYS.
 */
const benchmarkSchema = new Schema(
  {
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed', 'skipped'], default: 'queued', index: true },
    mode: { type: String, enum: ['page', 'site'], required: true },
    auditId: { type: String, default: null },
    siteAuditId: { type: String, default: null },
    market: { type: Schema.Types.Mixed, required: true },
    /** whether Google results could be used for this run, and why not */
    serpSource: { type: Schema.Types.Mixed, required: true },
    userUrls: { type: [String], default: [] },
    contentType: { type: String, default: null },
    gscSnapshotId: { type: String, default: null },
    /** identical requests within COMPETITOR_REUSE_HOURS return this run instead of starting another */
    requestKey: { type: String, required: true },
    /** the request as given (keywords per page), so a continuation resolves exactly the same inputs */
    input: { type: Schema.Types.Mixed, default: {} },
    pages: { type: Schema.Types.Mixed, default: [] },
    usage: { type: Schema.Types.Mixed, default: () => ({ serpRequests: 0, serpCacheHits: 0, serpFailures: 0, estimatedCostUsd: null, firecrawlCredits: 0, pagesFetched: 0, pageCacheHits: 0 }) },
    limitations: { type: [String], default: [] },
    notes: { type: [String], default: [] },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    continuations: { type: Number, default: 0 },
    /** who is working on this job and until when (src/shared/runtime/lease.ts) */
    lease: { type: Schema.Types.Mixed, default: null },
    finishedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false, collection: 'competitor_benchmarks' },
);
benchmarkSchema.index({ auditId: 1, createdAt: -1 });
benchmarkSchema.index({ siteAuditId: 1, createdAt: -1 });
benchmarkSchema.index({ requestKey: 1, createdAt: -1 });
benchmarkSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const CompetitorBenchmark: Model<LeanDoc> =
  (mongoose.models.CompetitorBenchmark as Model<LeanDoc>) || (mongoose.model('CompetitorBenchmark', benchmarkSchema) as unknown as Model<LeanDoc>);
