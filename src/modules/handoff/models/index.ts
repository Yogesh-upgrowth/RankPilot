import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/** A change pack for one re-audit plus the user's own decisions. It is the only place a person marks something published. */
const schema = new Schema(
  {
    reauditId: { type: String, required: true, index: true },
    draftId: { type: String, required: true },
    planId: { type: String, required: true },
    url: { type: String, required: true },
    onlyVerified: { type: Boolean, default: false },
    engineVersion: { type: String, required: true },
    counts: { type: Schema.Types.Mixed, default: null },
    report: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
schema.index({ createdAt: -1 });

export const HandoffDoc: Model<LeanDoc> = (mongoose.models.HandoffDoc as Model<LeanDoc>) || (mongoose.model('HandoffDoc', schema, 'seo_handoffs') as unknown as Model<LeanDoc>);
