import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * One improvement plan generated from one stored audit (a page audit or a site-sample audit). The audit it was built from is
 * referenced by id and never modified; the full plan is stored in `report` and a few fields are copied to the top level so plans
 * can be listed and filtered without loading it. Plans are kept as history: generating again adds a new plan.
 * Recommendation statuses live inside `report.recommendations` and are changed one at a time (see planService.setStatus).
 */
const planSchema = new Schema(
  {
    mode: { type: String, enum: ['page', 'site'], required: true },
    status: { type: String, enum: ['completed', 'failed'], default: 'completed', index: true },
    /** the Agent 1 audit this plan was built from (page mode) or the site audit (site mode) */
    auditId: { type: String, default: null, index: true },
    siteAuditId: { type: String, default: null, index: true },
    gscSnapshotId: { type: String, default: null },
    /** the competitor analysis the plan was built with (engine 1.1.0+) */
    competitorBenchmarkId: { type: String, default: null },
    url: { type: String, required: true, index: true },
    domain: { type: String, default: '' },
    knowledgeBaseVersion: { type: String, default: null },
    engineVersion: { type: String, required: true },
    promptVersion: { type: String, default: null },
    aiProvider: { type: String, default: null },
    aiModel: { type: String, default: null },
    aiSynthetic: { type: Boolean, default: false },
    userContext: { type: Schema.Types.Mixed, default: {} },
    options: { type: Schema.Types.Mixed, default: {} },
    counts: { type: Schema.Types.Mixed, default: null },
    report: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
planSchema.index({ createdAt: -1 });
planSchema.index({ auditId: 1, createdAt: -1 });
planSchema.index({ siteAuditId: 1, createdAt: -1 });
planSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ImprovementPlan: Model<LeanDoc> = (mongoose.models.ImprovementPlan as Model<LeanDoc>) || (mongoose.model('ImprovementPlan', planSchema, 'seo_improvement_plans') as unknown as Model<LeanDoc>);
