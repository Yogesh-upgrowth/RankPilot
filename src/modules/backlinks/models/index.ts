import mongoose, { Schema, type Model } from 'mongoose';

/**
 * Backlinks from free sources only (Bing Webmaster Tools, Search Console and other CSV exports, the Common Crawl web
 * graph, our own re-checks). Every row says where it came from; nothing is estimated or invented.
 */
type Doc = Record<string, any>;
const opts = { versionKey: false, minimize: false } as const;
const reg = (name: string, schema: Schema): Model<Doc> => (mongoose.models[name] as Model<Doc>) || mongoose.model<Doc>(name, schema);
export const BACKLINK_SOURCES = ['bing', 'gsc', 'csv', 'commoncrawl'] as const;
export type BacklinkSource = (typeof BACKLINK_SOURCES)[number];

/** A site that links to a target domain (ours or a competitor's), per source. */
const domainSchema = new Schema(
  {
    target: { type: String, required: true },
    refDomain: { type: String, required: true },
    source: { type: String, enum: BACKLINK_SOURCES, required: true },
    /** linking pages, when the source says */
    linkingPages: { type: Number, default: null },
    firstSeen: { type: Date, default: () => new Date() },
    lastSeen: { type: Date, default: () => new Date() },
    /** e.g. the Common Crawl graph release */
    release: { type: String, default: null },
  },
  { ...opts, collection: 'backlink_domains' },
);
domainSchema.index({ target: 1, source: 1, refDomain: 1 }, { unique: true });
domainSchema.index({ refDomain: 1 });
export const BacklinkDomain = reg('BacklinkDomain', domainSchema);

/** A page that links to one of our pages, with what our re-check found. */
const linkSchema = new Schema(
  {
    target: { type: String, required: true },
    sourceUrl: { type: String, required: true },
    targetUrl: { type: String, default: null },
    refDomain: { type: String, required: true },
    anchor: { type: String, default: null },
    sources: { type: [String], default: [] },
    status: { type: String, enum: ['unverified', 'live', 'gone', 'error'], default: 'unverified' },
    /** follow, nofollow, ugc, sponsored (what the page says), once checked */
    rel: { type: String, default: null },
    checkedAt: { type: Date, default: null },
    checkNote: { type: String, default: null },
    firstSeen: { type: Date, default: () => new Date() },
    lastSeen: { type: Date, default: () => new Date() },
  },
  { ...opts, collection: 'backlink_links' },
);
linkSchema.index({ target: 1, sourceUrl: 1, targetUrl: 1 }, { unique: true });
linkSchema.index({ target: 1, status: 1, checkedAt: 1 });
export const BacklinkLink = reg('BacklinkLink', linkSchema);

/** Authority of a domain from the Common Crawl web graph (harmonic centrality and PageRank positions). */
const rankSchema = new Schema(
  {
    domain: { type: String, required: true, unique: true },
    harmonicPos: { type: Number, default: null },
    harmonicVal: { type: Number, default: null },
    prPos: { type: Number, default: null },
    prVal: { type: Number, default: null },
    /** domains in that release, to turn a position into a 0-100 score */
    totalDomains: { type: Number, default: null },
    release: { type: String, default: null },
    updatedAt: { type: Date, default: () => new Date() },
  },
  { ...opts, collection: 'domain_ranks' },
);
export const DomainRank = reg('DomainRank', rankSchema);

/** Which domains are ours and which are competitors (one document). */
const settingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    ours: { type: [String], default: [] },
    competitors: { type: [String], default: [] },
    updatedAt: { type: Date, default: () => new Date() },
  },
  { ...opts, collection: 'backlink_settings' },
);
export const BacklinkSettings = reg('BacklinkSettings', settingsSchema);

/** One entry per import or sync, for the status page. */
const runSchema = new Schema(
  {
    source: { type: String, required: true },
    target: { type: String, default: null },
    at: { type: Date, default: () => new Date(), index: true },
    counts: { type: Schema.Types.Mixed, default: {} },
    note: { type: String, default: null },
    error: { type: String, default: null },
  },
  { ...opts, collection: 'backlink_runs' },
);
export const BacklinkRun = reg('BacklinkRun', runSchema);
