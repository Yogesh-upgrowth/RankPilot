import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

const schema = new Schema(
  {
    handoffId: { type: String, required: true, index: true },
    siteUrl: { type: String, required: true },
    publishedAt: { type: String, required: true },
    windowDays: { type: Number, required: true },
    baselineStart: { type: String, required: true },
    baselineEnd: { type: String, required: true },
    afterStart: { type: String, required: true },
    afterEnd: { type: String, required: true },
    measureAfter: { type: String, required: true },
    status: { type: String, enum: ['tracking', 'measured'], default: 'tracking' },
    measuredAt: { type: Date, default: null },
    pages: { type: Schema.Types.Mixed, default: [] },
    caveat: { type: String, default: '' },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
schema.index({ createdAt: -1 });

export const ImpactDoc: Model<LeanDoc> = (mongoose.models.ImpactDoc as Model<LeanDoc>) || (mongoose.model('ImpactDoc', schema, 'seo_impact_tracking') as unknown as Model<LeanDoc>);
