import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/** The quality score of one audited page (see engine/quality.ts), kept per audit so changes over time are visible. */
const qualitySchema = new Schema(
  {
    host: { type: String, required: true, index: true },
    url: { type: String, required: true },
    template: { type: String, required: true },
    auditId: { type: String, required: true },
    siteAuditId: { type: String, default: null, index: true },
    score: { type: Number, required: true },
    grade: { type: String, required: true },
    dimensions: { type: Schema.Types.Mixed, default: [] },
    findings: { type: Schema.Types.Mixed, default: [] },
    strengths: { type: [String], default: [] },
    signals: { type: Schema.Types.Mixed, default: {} },
    scoredAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false, versionKey: false, minimize: false },
);
qualitySchema.index({ url: 1, auditId: 1 }, { unique: true });
qualitySchema.index({ host: 1, scoredAt: -1 });

export const PageQuality: Model<LeanDoc> = (mongoose.models.PageQuality as Model<LeanDoc>) || (mongoose.model('PageQuality', qualitySchema, 'rp_page_quality') as unknown as Model<LeanDoc>);
