import mongoose, { Schema, type Model } from 'mongoose';

/**
 * The checks ledger: every check RankPilot ran on its own data and output, one row per subject and check, with the
 * result, the reason in plain words and the evidence. Re-running a check updates its row.
 *
 * subjectType: keyword_volume (subject "keyword|IN|en"), serp (subject "keyword|IN|en"), page (subject: the URL as
 * audited), change (subject "<handoffId>:<changeId>").
 */
type Doc = Record<string, any>;
const reg = (name: string, schema: Schema): Model<Doc> => (mongoose.models[name] as Model<Doc>) || mongoose.model<Doc>(name, schema);

export const CHECK_STATUSES = ['pass', 'warn', 'fail', 'unverified'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];
export const SUBJECT_TYPES = ['keyword_volume', 'serp', 'page', 'change'] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

const checkSchema = new Schema(
  {
    subjectType: { type: String, enum: SUBJECT_TYPES, required: true },
    subject: { type: String, required: true },
    checkId: { type: String, required: true },
    status: { type: String, enum: CHECK_STATUSES, required: true },
    title: { type: String, required: true },
    detail: { type: String, default: '' },
    evidence: { type: Schema.Types.Mixed, default: null },
    /** where it belongs: researchId, handoffId, cycleId, siteUrl, pageUrl */
    context: { type: Schema.Types.Mixed, default: {} },
    checkedAt: { type: Date, required: true },
  },
  { versionKey: false, minimize: false, collection: 'checks' },
);
checkSchema.index({ subjectType: 1, subject: 1, checkId: 1 }, { unique: true });
checkSchema.index({ status: 1, checkedAt: -1 });
checkSchema.index({ 'context.handoffId': 1 });
export const Check = reg('Check', checkSchema);
