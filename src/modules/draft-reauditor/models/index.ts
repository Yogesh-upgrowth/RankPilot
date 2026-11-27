import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/** One independent re-audit of one stored draft set. Drafts, plans and the original audits are read, never changed. */
const schema = new Schema(
  {
    draftId: { type: String, required: true, index: true },
    planId: { type: String, required: true },
    url: { type: String, required: true },
    include: { type: String, default: 'accepted' },
    status: { type: String, enum: ['completed', 'failed'], default: 'completed' },
    engineVersion: { type: String, required: true },
    counts: { type: Schema.Types.Mixed, default: null },
    report: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
schema.index({ draftId: 1, createdAt: -1 });
schema.index({ createdAt: -1 });

export const DraftReaudit: Model<LeanDoc> = (mongoose.models.DraftReaudit as Model<LeanDoc>) || (mongoose.model('DraftReaudit', schema, 'seo_draft_audits') as unknown as Model<LeanDoc>);
