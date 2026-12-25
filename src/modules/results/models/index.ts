import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * The change ledger: one row per page and pull request, from the moment RankPilot proposes a change until its effect is
 * known. It answers four questions the pull request list could not: which pages already have a change waiting (so a page
 * never gets two), what a merge really put on the site, whether it is live and Google has read it again, and what the
 * clicks did next to pages that were left alone.
 *
 *   in_pr     waiting in an open pull request
 *   merged    merged; RankPilot is waiting for the page to show it
 *   live      the page shows it (liveAt), and results are being measured
 *   measured  28 days of results are in
 *   not_live  merged, but the page did not show it in time (a person has to look)
 *   left_out  the pull request was merged without this page's file
 *   closed    the pull request was closed without merging
 *   undone    it was live and was taken back
 *   withdrawn RankPilot took it out of the pull request again itself: its newer rules would not propose it
 */
export const CHANGE_STATUSES = ['in_pr', 'merged', 'live', 'measured', 'not_live', 'left_out', 'closed', 'undone', 'withdrawn'] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

const changeSchema = new Schema(
  {
    /** the Search Console property (sc-domain:example.com or https://www.example.com/) */
    siteUrl: { type: String, required: true },
    /** the page's host without www. */
    host: { type: String, required: true },
    installationId: { type: Number, required: true },
    repo: { type: String, required: true },
    base: { type: String, required: true },
    pageUrl: { type: String, required: true },
    /** lower-case path without a trailing slash (the key of the page's file) */
    path: { type: String, required: true },
    /** { kind: 'campaign' | 'loop' | 'handoff' | 'guide' | 'hub' | 'links', id } */
    source: { type: Schema.Types.Mixed, default: { kind: 'handoff', id: null } },
    handoffId: { type: String, default: null },
    /** [{ changeId, type, before, after, edited? }] */
    changes: { type: Schema.Types.Mixed, default: [] },
    /** who read these words in RankPilot before the pull request, or null when nobody has */
    readBy: { type: String, default: null },
    /** the rules (verification/better.ts, RULES) these words were last held against */
    rules: { type: Number, default: 0 },
    /** why this page was chosen, in words */
    why: { type: String, default: null },
    /** the file that holds the change */
    file: { type: String, default: null },
    /** a route this change needed had to be connected by hand: nothing shows until then */
    unwired: { type: Boolean, default: false },
    /** the site's title template suffix when this was proposed (" | Brand") */
    titleSuffix: { type: String, default: null },
    /** set at the merge, from what really landed: what the page must show (see engine/entry.ts) */
    expect: { type: Schema.Types.Mixed, default: null },
    /** { number, url, branch } */
    pr: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: CHANGE_STATUSES, default: 'in_pr' },
    openedAt: { type: Date, default: () => new Date() },
    mergedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    /** first time RankPilot saw the change on the live page */
    liveAt: { type: Date, default: null },
    /** Google's first crawl after liveAt */
    crawledAt: { type: Date, default: null },
    /** what Google said about the page the last time it was asked, and when that was: { at, state, lastCrawlTime } */
    google: { type: Schema.Types.Mixed, default: null },
    googleAskedAt: { type: Date, default: null },
    /** the last look at the live page: { at, status, ok, title, problems } */
    live: { type: Schema.Types.Mixed, default: null },
    /** what search engines were told once it was live: { at, steps } */
    told: { type: Schema.Types.Mixed, default: null },
    /** results at 7, 14 and 28 days (see engine/measure.ts) */
    checkpoints: { type: Schema.Types.Mixed, default: [] },
    note: { type: String, default: null },
    /** next time the follow job has something to do for this row */
    nextCheckAt: { type: Date, default: null },
    tries: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
changeSchema.index({ repo: 1, 'pr.number': 1 });
changeSchema.index({ status: 1, nextCheckAt: 1 });
changeSchema.index({ host: 1, path: 1, status: 1 });
changeSchema.index({ siteUrl: 1, openedAt: -1 });

export const SeoChange: Model<LeanDoc> = (mongoose.models.SeoChange as Model<LeanDoc>) || (mongoose.model('SeoChange', changeSchema, 'seo_changes') as unknown as Model<LeanDoc>);
