import mongoose, { Schema, type Model } from 'mongoose';
import { VERDICTS } from '../engine/judge';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };
const Mixed = Schema.Types.Mixed;

/** The expert's study of one website: where it stands, and everything it found that is about the site as a whole. */
const studySchema = new Schema(
  {
    siteUrl: { type: String, required: true, unique: true },
    enabled: { type: Boolean, default: true },
    /** the step the study is at (see services/study.ts); 'done' between two studies */
    stage: { type: String, default: 'pages' },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    note: { type: String, default: null },
    error: { type: String, default: null },
    /** pages read today, so a site is never read faster than it can bear */
    reads: { type: Mixed, default: null },
    /** the site turned RankPilot away (services/study.ts, Refused) */
    refused: { type: Mixed, default: null },
    /** pages that got links from other pages of the site already */
    linked: { type: [String], default: [] },
    /** when the whole site did not answer (services/uptime.ts), and when RankPilot last looked */
    outages: { type: [Mixed], default: [] },
    watchedAt: { type: Date, default: null },
    /** health, demand, competitors, AI search, counts, what a person has to do: written by the steps, shown as is */
    data: { type: Mixed, default: {} },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

/** One page of the site: what the expert knows about it and what it decided. */
const pageSchema = new Schema(
  {
    siteUrl: { type: String, required: true },
    url: { type: String, required: true },
    type: { type: String, default: '' },
    name: { type: String, default: '' },
    verdict: { type: String, enum: VERDICTS, default: 'unseen' },
    who: { type: String, default: 'nobody' },
    why: { type: String, default: '' },
    next: { type: String, default: '' },
    /** more clicks a month, carefully estimated */
    gain: { type: Number, default: 0 },
    value: { type: Number, default: 0 },
    order: { type: Number, default: 0 },
    clicks: { type: Number, default: 0 },
    impressions: { type: Number, default: 0 },
    position: { type: Number, default: null },
    focus: { type: Mixed, default: null },
    /** what people type about the page's subject, and when Google's suggestions were last asked */
    wanted: { type: [String], default: [] },
    wantedAt: { type: Date, default: null },
    /** what the page itself says (services/read.ts) */
    read: { type: Mixed, default: null },
    readAt: { type: Date, default: null },
    /** fingerprint of its text, and hashes of the pages it links to */
    sim: { type: String, default: null },
    links: { type: [Number], default: [] },
    /** hashes of the names of other pages that its text uses */
    mentions: { type: [Number], default: [] },
    /** since when it has this verdict, and the one before */
    since: { type: Date, default: null },
    before: { type: String, default: null },
    judgedAt: { type: Date, default: null },
  },
  { versionKey: false, minimize: false },
);
pageSchema.index({ siteUrl: 1, url: 1 }, { unique: true });
pageSchema.index({ url: 1 });
pageSchema.index({ siteUrl: 1, verdict: 1, order: 1 });
pageSchema.index({ siteUrl: 1, order: 1 });

export const ExpertStudy: Model<LeanDoc> = (mongoose.models.ExpertStudy as Model<LeanDoc>) || (mongoose.model('ExpertStudy', studySchema, 'expert_studies') as unknown as Model<LeanDoc>);
export const ExpertPage: Model<LeanDoc> = (mongoose.models.ExpertPage as Model<LeanDoc>) || (mongoose.model('ExpertPage', pageSchema, 'expert_pages') as unknown as Model<LeanDoc>);
