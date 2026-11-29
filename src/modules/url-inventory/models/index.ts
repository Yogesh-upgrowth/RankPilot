import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

const inventorySchema = new Schema(
  {
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed'], default: 'queued', index: true },
    request: { type: Schema.Types.Mixed, default: {} },
    progress: { type: Schema.Types.Mixed, default: { phase: 'queued', done: 0, total: 0 } },
    urls: { type: Schema.Types.Mixed, default: [] },
    summary: { type: Schema.Types.Mixed, default: {} },
    notes: { type: [String], default: [] },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    finishedAt: { type: Date, default: null },
    /** who is working on this job and until when (src/shared/runtime/lease.ts) */
    lease: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
inventorySchema.index({ createdAt: -1 });

export const UrlInventory: Model<LeanDoc> = (mongoose.models.UrlInventory as Model<LeanDoc>) || (mongoose.model('UrlInventory', inventorySchema, 'url_inventories') as unknown as Model<LeanDoc>);
