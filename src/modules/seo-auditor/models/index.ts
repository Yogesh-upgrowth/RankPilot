import mongoose, { Schema, type Model } from 'mongoose';
import { STAGES } from '../types';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };
const opts = { timestamps: true, versionKey: false, minimize: false } as const;

/**
 * One SEO & AIO audit of one page. The full structured report (the object a future Agent 2 consumes) is stored in
 * `report`; the top-level fields exist so history can be listed and filtered without loading the report.
 * Raw HTML is never stored; page text and link/image lists are truncated (see AUDIT_EVIDENCE_MAX_TEXT_CHARS).
 * `expiresAt` implements retention (AUDIT_RETENTION_DAYS; unset = kept).
 */
const stageSchema = new Schema(
  {
    name: { type: String, enum: STAGES, required: true },
    label: { type: String, required: true },
    status: { type: String, enum: ['pending', 'running', 'done', 'failed', 'skipped'], default: 'pending' },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    detail: { type: String, default: null },
  },
  { _id: false },
);

const auditSchema = new Schema(
  {
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed'], default: 'queued', index: true },
    input: { type: Schema.Types.Mixed, required: true },
    submittedUrl: { type: String, required: true, index: true },
    finalUrl: { type: String, default: null },
    pageTitle: { type: String, default: null },
    httpStatus: { type: Number, default: null },
    knowledgeBaseVersion: { type: String, default: null },
    scoringVersion: { type: String, default: null },
    overallSeoScore: { type: Number, default: null, min: 0, max: 100 },
    aioReadinessScore: { type: Number, default: null, min: 0, max: 100 },
    coveragePct: { type: Number, default: null },
    counts: { type: Schema.Types.Mixed, default: null },
    stages: { type: [stageSchema], default: [] },
    report: { type: Schema.Types.Mixed, default: null },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    /** who is working on this job and until when (src/shared/runtime/lease.ts) */
    lease: { type: Schema.Types.Mixed, default: null },
    /** executions started (a re-run after an interruption counts again) */
    attempts: { type: Number, default: 1 },
  },
  opts,
);
auditSchema.index({ createdAt: -1 });
auditSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** Named GoogleSeoAudit (collection googleseoaudits): Module 1 already owns the 'SEOAudit' model, which maps to the same lower-cased 'seoaudits' collection. */
export const GoogleSeoAudit: Model<LeanDoc> = (mongoose.models.GoogleSeoAudit as Model<LeanDoc>) || (mongoose.model('GoogleSeoAudit', auditSchema) as unknown as Model<LeanDoc>);

/**
 * A site-sample audit: several pages of one site audited together. The pages are ordinary audits (GoogleSeoAudit); this document
 * records the request, how the pages were chosen, and the combined summary once every page has finished.
 */
const siteAuditSchema = new Schema(
  {
    status: { type: String, enum: ['queued', 'selecting', 'auditing', 'completed', 'failed'], default: 'queued', index: true },
    input: { type: Schema.Types.Mixed, required: true },
    startUrl: { type: String, required: true, index: true },
    mode: { type: String, enum: ['single', 'site', 'list'], required: true },
    pagesRequested: { type: Number, required: true },
    selection: { type: Schema.Types.Mixed, default: null },
    pages: { type: [Schema.Types.Mixed], default: [] },
    summary: { type: Schema.Types.Mixed, default: null },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    finishedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    /** who is working on this job and until when (src/shared/runtime/lease.ts) */
    lease: { type: Schema.Types.Mixed, default: null },
    attempts: { type: Number, default: 1 },
  },
  opts,
);
siteAuditSchema.index({ createdAt: -1 });
siteAuditSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const GoogleSeoSiteAudit: Model<LeanDoc> = (mongoose.models.GoogleSeoSiteAudit as Model<LeanDoc>) || (mongoose.model('GoogleSeoSiteAudit', siteAuditSchema) as unknown as Model<LeanDoc>);
