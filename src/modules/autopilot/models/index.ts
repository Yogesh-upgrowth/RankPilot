import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/** One autopilot run: the request, the steps as they progress, and the ids of everything it created (all of which are ordinary plans, drafts and re-audits). */
const runSchema = new Schema(
  {
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed'], default: 'queued', index: true },
    stage: { type: String, default: 'queued' },
    request: { type: Schema.Types.Mixed, default: {} },
    steps: { type: Schema.Types.Mixed, default: [] },
    weakPages: { type: Schema.Types.Mixed, default: [] },
    snapshotId: { type: String, default: null },
    siteAuditId: { type: String, default: null },
    planId: { type: String, default: null },
    draftId: { type: String, default: null },
    reauditId: { type: String, default: null },
    summary: { type: Schema.Types.Mixed, default: {} },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
runSchema.index({ createdAt: -1 });

export const AutopilotRun: Model<LeanDoc> = (mongoose.models.AutopilotRun as Model<LeanDoc>) || (mongoose.model('AutopilotRun', runSchema, 'autopilot_runs') as unknown as Model<LeanDoc>);
