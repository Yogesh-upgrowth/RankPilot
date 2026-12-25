import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * A campaign: pages a person chose (a URL group, Search Console's best chances or a pasted list), what the top Google
 * results have that they lack, which kinds of change to make, the drafts (autopilot runs in batches), and what happened
 * when it was published. Each step is saved, so a campaign can be left and picked up again.
 */
const campaignSchema = new Schema(
  {
    siteUrl: { type: String, required: true, index: true },
    name: { type: String, required: true },
    /** template: a URL group from the inventory; gsc: Search Console's page-2 pages; paste: a person's own list */
    source: { type: String, enum: ['template', 'gsc', 'paste'], required: true },
    template: { type: String, default: null },
    urls: { type: [String], default: [] },
    /** pages, competitors, fixes, drafting, review, published */
    stage: { type: String, default: 'pages' },
    /** { at, searches: [...], share: [...], ideas: [...], gap, notes } */
    competitors: { type: Schema.Types.Mixed, default: null },
    /** change type -> on/off */
    fixes: { type: Schema.Types.Mixed, default: {} },
    useAi: { type: Boolean, default: true },
    /** one entry per autopilot batch: { runId, urls, status, handoffId, held, blocked, checks, note } */
    batches: { type: Schema.Types.Mixed, default: [] },
    /** what to do when publishing: { github, sitemap, inspect, indexnow, track } */
    submit: { type: Schema.Types.Mixed, default: {} },
    /** { at, actor, pullRequests: [...], steps: [{ id, status, detail }] } */
    published: { type: Schema.Types.Mixed, default: null },
    notes: { type: [String], default: [] },
    /** set by the automatic run: when the drafts finish, open the pull request without waiting for a click { installationId, repo, base, userId } */
    autoPublish: { type: Schema.Types.Mixed, default: null },
    /** who published, and where: batches that found the pull request full are added with this once it is merged or closed */
    publishWith: { type: Schema.Types.Mixed, default: null },
    /** a worker moving the campaign on (one at a time) holds it until then */
    lockUntil: { type: Date, default: null },
    actor: { type: String, default: 'anonymous' },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
campaignSchema.index({ updatedAt: -1 });

export const Campaign: Model<LeanDoc> = (mongoose.models.Campaign as Model<LeanDoc>) || (mongoose.model('Campaign', campaignSchema, 'campaigns') as unknown as Model<LeanDoc>);
