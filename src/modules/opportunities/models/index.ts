import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * The opportunity backlog of a property: one place for everything RankPilot found beyond the pages it improves in the
 * closed loop. Each item has a stable key, so a refresh updates it instead of adding a copy, and an item that is no
 * longer found is marked resolved.
 *
 *   new_page         a listing hub people search for, with inventory behind it and no page (Phase 3)
 *   technical        URLs Google cannot or may not index (URL inventory bucket C): a developer task
 *   indexing         URLs crawled or discovered but not indexed (bucket D), by template
 *   no_impressions   indexed URLs never shown (bucket B), by template
 *   content_quality  page templates whose pages score weak on the quality model
 */
const opportunitySchema = new Schema(
  {
    siteUrl: { type: String, required: true },
    kind: { type: String, required: true },
    key: { type: String, required: true },
    status: { type: String, enum: ['open', 'accepted', 'in_review', 'live', 'dismissed', 'resolved'], default: 'open' },
    title: { type: String, required: true },
    summary: { type: String, default: '' },
    action: { type: String, default: '' },
    score: { type: Number, default: 0 },
    developerTask: { type: Boolean, default: false },
    template: { type: String, default: null },
    url: { type: String, default: null },
    /** the kind's own evidence (demand, supply, samples, findings) */
    evidence: { type: Schema.Types.Mixed, default: {} },
    /** new pages: the hub to publish (see site-model/adapters HubSpec) */
    spec: { type: Schema.Types.Mixed, default: null },
    /** new pages: { pullRequest: { number, url, branch }, mergedAt, liveCheckedAt, live } */
    publish: { type: Schema.Types.Mixed, default: null },
    firstSeenAt: { type: Date, default: () => new Date() },
    lastSeenAt: { type: Date, default: () => new Date() },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
opportunitySchema.index({ siteUrl: 1, key: 1 }, { unique: true });
opportunitySchema.index({ siteUrl: 1, status: 1, score: -1 });

/** The last refresh of a property's backlog: what was considered and why candidates were turned down. */
const refreshSchema = new Schema(
  {
    siteUrl: { type: String, required: true, unique: true },
    at: { type: Date, default: () => new Date() },
    adapter: { type: String, default: 'generic' },
    demandRows: { type: Number, default: 0 },
    considered: { type: Number, default: 0 },
    rejected: { type: Schema.Types.Mixed, default: [] },
    notes: { type: [String], default: [] },
  },
  { versionKey: false, minimize: false },
);

export const Opportunity: Model<LeanDoc> = (mongoose.models.Opportunity as Model<LeanDoc>) || (mongoose.model('Opportunity', opportunitySchema, 'rp_opportunities') as unknown as Model<LeanDoc>);
export const OpportunityRefresh: Model<LeanDoc> = (mongoose.models.OpportunityRefresh as Model<LeanDoc>) || (mongoose.model('OpportunityRefresh', refreshSchema, 'rp_opportunity_refreshes') as unknown as Model<LeanDoc>);
