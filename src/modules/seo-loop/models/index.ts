import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/** The closed loop for one Search Console property: what to run, how often, and where to publish. */
const loopSchema = new Schema(
  {
    siteUrl: { type: String, required: true, unique: true },
    enabled: { type: Boolean, default: true },
    cadenceDays: { type: Number, default: 7 },
    /** autopilot settings for each cycle: { days, top, minImpressions, useAi } */
    autopilot: { type: Schema.Types.Mixed, default: {} },
    /** { installationId, repo, base } or null (cycles then stop at the change pack) */
    github: { type: Schema.Types.Mixed, default: null },
    autoMerge: { type: Boolean, default: false },
    autoRevert: { type: Boolean, default: true },
    impactWindowDays: { type: Number, default: 28 },
    requiredCheck: { type: String, default: 'vercel' },
    /** open the preview deployment and check the changed pages before an automatic merge */
    previewCheck: { type: Boolean, default: true },
    /** keep the URL inventory, the opportunity backlog and page quality scores up to date on a schedule */
    discovery: { type: Boolean, default: true },
    nextRunAt: { type: Date, default: null, index: true },
    lastCycleAt: { type: Date, default: null },
    note: { type: String, default: null },
    updatedBy: { type: String, default: 'anonymous' },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

/**
 * One turn of the loop: autopilot on the weakest pages, a change pack, one pull request with the title and description
 * changes, the merge (guarded), impact tracking from the merge date, measurement, and a revert of pages that got worse.
 */
const cycleSchema = new Schema(
  {
    loopId: { type: String, required: true, index: true },
    siteUrl: { type: String, required: true },
    /** "scheduled": the full cycle; "approved": publishes changes a person approved in the inbox, from their change pack */
    kind: { type: String, enum: ['scheduled', 'approved'], default: 'scheduled' },
    /** approved cycles: the changes to publish */
    changeIds: { type: [String], default: undefined },
    /** changes that state a sensitive claim and wait for a person (never published by this cycle) */
    held: { type: [String], default: [] },
    /** changes that failed a check (src/modules/verification): never published by this cycle */
    blocked: { type: [String], default: [] },
    /** the site's title template suffix used when the pull request was written (for the preview check) */
    titleSuffix: { type: String, default: null },
    /** the last preview check: { status, url, note, pages, checkedAt } */
    preview: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ['active', 'completed', 'failed', 'cancelled'], default: 'active', index: true },
    stage: { type: String, default: 'autopilot' },
    /** when the cycle should be looked at next (null once finished) */
    nextCheckAt: { type: Date, default: () => new Date(), index: true },
    runId: { type: String, default: null, index: true },
    reauditRetries: { type: Number, default: 0 },
    reauditId: { type: String, default: null },
    handoffId: { type: String, default: null },
    /** { number, url, branch, base, headSha, files, openedAt, mergedAt, mergeCommitSha } */
    pullRequest: { type: Schema.Types.Mixed, default: null },
    /** changes the pull request applied: [{ changeId, pageUrl, type }] */
    applied: { type: Schema.Types.Mixed, default: [] },
    /** overrides data file and per page key the entry before and after (what a revert restores) */
    overrides: { type: Schema.Types.Mixed, default: null },
    impactId: { type: String, default: null },
    measureAfter: { type: String, default: null },
    verdicts: { type: Schema.Types.Mixed, default: [] },
    /** { pullRequest, pages, skipped } */
    revert: { type: Schema.Types.Mixed, default: null },
    checkPolls: { type: Number, default: 0 },
    /** the last reason the cycle gave for waiting (repeated waits are not logged again) */
    lastWaitReason: { type: String, default: null },
    stageAttempts: { type: Number, default: 0 },
    outcome: { type: String, default: null },
    log: { type: Schema.Types.Mixed, default: [] },
    lease: { type: Schema.Types.Mixed, default: null },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'schedule' },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
cycleSchema.index({ loopId: 1, createdAt: -1 });

export const SeoLoop: Model<LeanDoc> = (mongoose.models.SeoLoop as Model<LeanDoc>) || (mongoose.model('SeoLoop', loopSchema, 'seo_loops') as unknown as Model<LeanDoc>);
export const SeoLoopCycle: Model<LeanDoc> = (mongoose.models.SeoLoopCycle as Model<LeanDoc>) || (mongoose.model('SeoLoopCycle', cycleSchema, 'seo_loop_cycles') as unknown as Model<LeanDoc>);
