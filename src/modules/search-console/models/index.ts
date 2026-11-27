import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/** The one Search Console authorisation of this deployment. The refresh token is stored encrypted, never in plain text. */
const connectionSchema = new Schema(
  {
    key: { type: String, default: 'default', unique: true },
    refreshTokenEnc: { type: String, required: true },
    scope: { type: String, default: '' },
    connectedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true, versionKey: false },
);

/** One pull of Search Console data for one property and period (history is kept). */
const snapshotSchema = new Schema(
  {
    siteUrl: { type: String, required: true, index: true },
    startDate: { type: String, required: true },
    endDate: { type: String, required: true },
    days: { type: Number, required: true },
    totals: { type: Schema.Types.Mixed, default: {} },
    pages: { type: Schema.Types.Mixed, default: [] },
    truncated: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
snapshotSchema.index({ siteUrl: 1, createdAt: -1 });

export const GscConnection: Model<LeanDoc> = (mongoose.models.GscConnection as Model<LeanDoc>) || (mongoose.model('GscConnection', connectionSchema, 'gsc_connections') as unknown as Model<LeanDoc>);
export const GscSnapshot: Model<LeanDoc> = (mongoose.models.GscSnapshot as Model<LeanDoc>) || (mongoose.model('GscSnapshot', snapshotSchema, 'gsc_snapshots') as unknown as Model<LeanDoc>);
