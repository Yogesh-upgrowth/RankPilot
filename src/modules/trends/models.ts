import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * One look at what is trending for a topic: what each of the three sources gave, the tags counted from them, the pages
 * of the site the tags point at, and the brief that the draft writer receives. Never edited afterwards, so two runs on
 * different days can be compared.
 */
const trendRunSchema = new Schema(
  {
    siteUrl: { type: String, required: true, index: true },
    topic: { type: String, required: true },
    topicKey: { type: String, required: true, index: true },
    /** the kind of page the topic is about (sector, developer, project) */
    kind: { type: String, required: true },
    sources: { type: Schema.Types.Mixed, default: {} },
    tags: { type: [Schema.Types.Mixed], default: [] },
    context: { type: [Schema.Types.Mixed], default: [] },
    questions: { type: [Schema.Types.Mixed], default: [] },
    targets: { type: [Schema.Types.Mixed], default: [] },
    brief: { type: String, default: '' },
    /** the phrases people search about this topic, ranked, with monthly searches where a Keyword Planner source gave them */
    searches: { type: [Schema.Types.Mixed], default: [] },
    ownRank: { type: Schema.Types.Mixed, default: null },
    notes: { type: [String], default: [] },
    /** set when a campaign was made from this run */
    campaignId: { type: String, default: null },
  },
  { timestamps: true },
);

export const TrendRun: Model<any> = (mongoose.models.TrendRun as Model<any>) ?? mongoose.model('TrendRun', trendRunSchema);

/**
 * A new page RankPilot wrote for a topic the site had no page for: the text (checked), the pages it links to, what was
 * left out and why, and where it went. draft: waiting for a pull request; in_pr: a pull request is open.
 */
const guidePageSchema = new Schema(
  {
    siteUrl: { type: String, required: true, index: true },
    slug: { type: String, required: true },
    topic: { type: String, required: true },
    trendId: { type: String, default: null },
    status: { type: String, enum: ['draft', 'in_pr', 'merged', 'declined'], default: 'draft', index: true },
    entry: { type: Schema.Types.Mixed, required: true },
    evidence: { type: [String], default: [] },
    dropped: { type: [String], default: [] },
    ai: { type: Schema.Types.Mixed, default: null },
    pr: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);
guidePageSchema.index({ siteUrl: 1, slug: 1 }, { unique: true });

export const GuidePage: Model<any> = (mongoose.models.GuidePage as Model<any>) ?? mongoose.model('GuidePage', guidePageSchema);
