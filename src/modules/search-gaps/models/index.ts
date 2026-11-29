import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

const scanSchema = new Schema(
  {
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed'], default: 'queued', index: true },
    request: { type: Schema.Types.Mixed, default: {} },
    progress: { type: Schema.Types.Mixed, default: { done: 0, total: 0 } },
    snapshotId: { type: String, default: null },
    pages: { type: Schema.Types.Mixed, default: [] },
    summary: { type: Schema.Types.Mixed, default: { scanned: 0, gaps: 0, unreachable: 0 } },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    finishedAt: { type: Date, default: null },
    /** who is working on this job and until when (src/shared/runtime/lease.ts) */
    lease: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
scanSchema.index({ createdAt: -1 });

export const SearchGapScan: Model<LeanDoc> = (mongoose.models.SearchGapScan as Model<LeanDoc>) || (mongoose.model('SearchGapScan', scanSchema, 'search_gap_scans') as unknown as Model<LeanDoc>);
