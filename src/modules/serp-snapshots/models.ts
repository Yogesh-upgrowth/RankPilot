import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * One dated copy of what Google showed for a search: every result with its rank, title, address and snippet, plus the
 * questions and related searches. Snapshots are never edited, so two dates can be compared to see who moved.
 */
const serpSnapshotSchema = new Schema(
  {
    keyword: { type: String, required: true },
    /** lower-case, single-spaced, so "Flats in Gurgaon" and "flats  in gurgaon" group together */
    keywordKey: { type: String, required: true, index: true },
    country: { type: String, required: true },
    language: { type: String, required: true },
    location: { type: String, default: null },
    /** how many results were asked for and how many the service gave back */
    requested: { type: Number, required: true },
    returned: { type: Number, required: true },
    /** serper, serpapi, searxng (brave is not Google) */
    source: { type: String, required: true },
    searchEngine: { type: String, required: true },
    results: { type: [Schema.Types.Mixed], default: [] },
    featuredSnippet: { type: Schema.Types.Mixed, default: null },
    relatedQuestions: { type: [String], default: [] },
    relatedSearches: { type: [String], default: [] },
    serpFeatures: { type: [String], default: [] },
    /** where the site we care about ranked: { domain, position, url } or null when it was not in the results */
    ownRank: { type: Schema.Types.Mixed, default: null },
    /** why fewer results than asked came back, in words; null when the count matches */
    note: { type: String, default: null },
    retrievedAt: { type: Date, required: true, index: true },
    /** step 2: { at, top, tried, read, fromCache, failed: [{ url, note }] } */
    crawl: { type: Schema.Types.Mixed, default: null },
    /** step 3: { at, page, profile, ideas, example, usNote } */
    analysis: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: false, versionKey: false },
);
serpSnapshotSchema.index({ keywordKey: 1, country: 1, language: 1, retrievedAt: -1 });

export const SerpSnapshot: Model<LeanDoc> = (mongoose.models.SerpSnapshot as Model<LeanDoc>) || (mongoose.model('SerpSnapshot', serpSnapshotSchema) as unknown as Model<LeanDoc>);

/** What was read from one competitor page: figures only (no page text is kept), reused for a day. */
const serpPageSchema = new Schema(
  {
    url: { type: String, required: true, unique: true },
    domain: { type: String, required: true },
    ok: { type: Boolean, required: true },
    note: { type: String, default: null },
    features: { type: Schema.Types.Mixed, default: null },
    fetchedAt: { type: Date, required: true, index: true },
  },
  { timestamps: false, versionKey: false },
);
export const SerpPage: Model<LeanDoc> = (mongoose.models.SerpPage as Model<LeanDoc>) || (mongoose.model('SerpPage', serpPageSchema) as unknown as Model<LeanDoc>);
