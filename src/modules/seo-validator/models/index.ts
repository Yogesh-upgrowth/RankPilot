import mongoose, { Schema, type Model } from 'mongoose';
import { CATEGORIES, RATINGS, SEVERITIES, VALIDATION_STATUSES } from '../types';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };
/** `minimize: false` keeps empty objects so stored reports round-trip exactly. */
const opts = { timestamps: false, versionKey: false, minimize: false } as const;
const reg = <T = LeanDoc>(name: string, schema: Schema): Model<T> => (mongoose.models[name] as Model<T>) || (mongoose.model(name, schema) as unknown as Model<T>);
const ref = (to: string, required = false) => ({ type: Schema.Types.ObjectId, ref: to, required, default: required ? undefined : null });
const usageField = { type: Schema.Types.Mixed, default: () => ({ inputTokens: 0, outputTokens: 0, calls: 0, cacheHits: 0, estimatedCostUsd: 0 }) };

// ---------------------------------------------------------------- SeoValidation
/**
 * One validation report for ONE content version. `contentVersion`/`contentVersionId`/`snapshotHash` pin the exact text
 * that was checked, so a report can never be mistaken for a verdict on newer, unvalidated content.
 */
const validationSchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    contentId: { ...ref('GeneratedContent', true), index: true },
    contentVersion: { type: Number, required: true },
    contentVersionId: ref('ContentVersion'),
    snapshotHash: { type: String, required: true },
    researchId: ref('SeoResearch'),
    briefId: ref('ContentBrief'),
    contentStatusAtValidation: { type: String, default: null },

    /** Lifecycle of the run (queued | running | completed | partial | failed). */
    validationStatus: { type: String, enum: VALIDATION_STATUSES, default: 'running', index: true },
    aiStatus: { type: String, enum: ['not_requested', 'pending', 'completed', 'failed'], default: 'not_requested' },
    /** Quality band from the score. Not a Google ranking score. */
    rating: { type: String, enum: [...RATINGS, null], default: null },
    overallScore: { type: Number, default: null, min: 0, max: 100 },
    categoryScores: { type: [Schema.Types.Mixed], default: [] },
    checkCoverage: { type: Schema.Types.Mixed, default: null },
    checks: { type: [Schema.Types.Mixed], default: [] },

    criticalIssueCount: { type: Number, default: 0 },
    highIssueCount: { type: Number, default: 0 },
    mediumIssueCount: { type: Number, default: 0 },
    lowIssueCount: { type: Number, default: 0 },
    issues: { type: [Schema.Types.Mixed], default: [] },
    recommendations: { type: [Schema.Types.Mixed], default: [] },
    readyForNextStage: { type: Boolean, default: false },
    blockingReasons: { type: [String], default: [] },

    intent: { type: Schema.Types.Mixed, default: null },
    briefCompliance: { type: Schema.Types.Mixed, default: null },
    claims: { type: [Schema.Types.Mixed], default: [] },
    linkChecks: { type: [Schema.Types.Mixed], default: [] },
    keywordPlacement: { type: Schema.Types.Mixed, default: null },
    ai: { type: Schema.Types.Mixed, default: null },
    dataNotes: { type: [String], default: [] },
    options: { type: Schema.Types.Mixed, default: {} },
    rulesFingerprint: { type: String, default: null },

    /** { provider, model, synthetic, usage } of the optional AI step. Null when no AI was used. */
    providerMetadata: { type: Schema.Types.Mixed, default: null },
    usage: usageField,
    /** Everything that makes two runs "the same work"; used to prevent duplicate validation. */
    paramsHash: { type: String, required: true, index: true },
    engineVersion: { type: String, required: true },
    schemaVersion: { type: String, required: true },
    error: { type: String, default: null },
    actor: { type: String, default: 'api' },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    validatedAt: { type: Date, default: null },
  },
  opts,
);
validationSchema.index({ contentId: 1, contentVersion: -1, createdAt: -1 });
validationSchema.index({ projectId: 1, createdAt: -1 });
export const SeoValidation = reg('SeoValidation', validationSchema);

// ---------------------------------------------------------------- ValidationRule (operator overrides)
/** Overrides of the built-in rule definitions. `projectId: null` = global; a project row beats a global row beats the default. */
const ruleSchema = new Schema(
  {
    ruleId: { type: String, required: true },
    projectId: { ...ref('CrawlProject'), index: true },
    name: { type: String, required: true },
    category: { type: String, enum: CATEGORIES, required: true },
    description: { type: String, default: '' },
    enabled: { type: Boolean, default: null },
    severity: { type: String, enum: [...SEVERITIES, null], default: null },
    configuration: { type: Schema.Types.Mixed, default: {} },
    updatedBy: { type: String, default: 'api' },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  opts,
);
ruleSchema.index({ ruleId: 1, projectId: 1 }, { unique: true });
export const ValidationRule = reg('ValidationRule', ruleSchema);

// ---------------------------------------------------------------- ValidationJob (AI semantic runs only)
const stepSchema = new Schema({ name: String, status: String, detail: { type: String, default: null }, error: { type: String, default: null } }, { _id: false });
const jobSchema = new Schema(
  {
    projectId: { ...ref('CrawlProject', true), index: true },
    contentId: { ...ref('GeneratedContent', true), index: true },
    validationId: { ...ref('SeoValidation', true), index: true },
    type: { type: String, enum: ['validation', 'revalidation'], default: 'validation' },
    status: { type: String, enum: ['queued', 'active', 'completed', 'failed', 'cancelled'], default: 'queued', index: true },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    steps: { type: [stepSchema], default: [] },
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
export const ValidationJob = reg('ValidationJob', jobSchema);

// ---------------------------------------------------------------- ValidationAuditLog
const auditSchema = new Schema(
  {
    action: { type: String, required: true, index: true },
    projectId: { ...ref('CrawlProject'), index: true },
    contentId: ref('GeneratedContent'),
    validationId: ref('SeoValidation'),
    actor: { type: String, default: 'api' },
    details: { type: Schema.Types.Mixed, default: {} },
    at: { type: Date, default: Date.now, index: true },
  },
  opts,
);
export const ValidationAuditLog = reg('ValidationAuditLog', auditSchema);
