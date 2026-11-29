import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * One proposed text that states a sensitive claim (a price, a listing count, a RERA number or status, a distance, a return, a possession
 * date) and so waits for a person before the closed loop may publish it. Keyed by (hand-off, change): the same change is
 * asked about once. `textHash` pins the decision to the exact words approved; different words need a new approval.
 */
const approvalSchema = new Schema(
  {
    handoffId: { type: String, required: true },
    changeId: { type: String, required: true },
    loopId: { type: String, default: null, index: true },
    /** the cycle that found it */
    cycleId: { type: String, default: null },
    siteUrl: { type: String, default: null, index: true },
    pageUrl: { type: String, required: true },
    type: { type: String, required: true },
    before: { type: String, default: null },
    text: { type: String, required: true },
    textHash: { type: String, required: true },
    origin: { type: String, default: 'deterministic' },
    basis: { type: String, default: null },
    /** [{ kind, text, vague, forbidden? }] */
    claims: { type: Schema.Types.Mixed, default: [] },
    /** what each claim rests on: [{ claim, status, evidence, detail }] (see content-intel/engine/grounding.ts) */
    grounding: { type: Schema.Types.Mixed, default: [] },
    reasons: { type: [String], default: [] },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'expired'], default: 'pending', index: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: null },
    /** the loop cycle that published it after approval */
    publishCycleId: { type: String, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
approvalSchema.index({ handoffId: 1, changeId: 1 }, { unique: true });
approvalSchema.index({ status: 1, createdAt: -1 });

export const Approval: Model<LeanDoc> = (mongoose.models.Approval as Model<LeanDoc>) || (mongoose.model('Approval', approvalSchema, 'rp_approvals') as unknown as Model<LeanDoc>);
