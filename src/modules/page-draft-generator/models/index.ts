import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * One generated set of page drafts for one improvement plan. The plan and the audits it came from are read, never changed; the
 * draft report (changes, previews, what was not drafted, AI usage) is stored whole. Generating again adds a new document.
 */
const draftSchema = new Schema(
  {
    planId: { type: String, required: true, index: true },
    auditId: { type: String, default: null },
    siteAuditId: { type: String, default: null },
    url: { type: String, required: true },
    domain: { type: String, default: '' },
    status: { type: String, enum: ['completed', 'failed'], default: 'completed' },
    engineVersion: { type: String, required: true },
    promptVersion: { type: String, default: null },
    aiProvider: { type: String, default: null },
    aiModel: { type: String, default: null },
    aiSynthetic: { type: Boolean, default: false },
    options: { type: Schema.Types.Mixed, default: {} },
    counts: { type: Schema.Types.Mixed, default: null },
    report: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
draftSchema.index({ planId: 1, createdAt: -1 });
draftSchema.index({ createdAt: -1 });

export const PageDraftDoc: Model<LeanDoc> = (mongoose.models.PageDraftDoc as Model<LeanDoc>) || (mongoose.model('PageDraftDoc', draftSchema, 'seo_page_drafts') as unknown as Model<LeanDoc>);
