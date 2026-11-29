import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

const inventorySchema = new Schema(
  {
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed'], default: 'queued', index: true },
    request: { type: Schema.Types.Mixed, default: {} },
    progress: { type: Schema.Types.Mixed, default: { phase: 'queued', done: 0, total: 0 } },
    urls: { type: Schema.Types.Mixed, default: [] },
    summary: { type: Schema.Types.Mixed, default: {} },
    notes: { type: [String], default: [] },
    error: { type: Schema.Types.Mixed, default: null },
    actor: { type: String, default: 'anonymous' },
    finishedAt: { type: Date, default: null },
    /** who is working on this job and until when (src/shared/runtime/lease.ts) */
    lease: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
inventorySchema.index({ createdAt: -1 });

export const UrlInventory: Model<LeanDoc> = (mongoose.models.UrlInventory as Model<LeanDoc>) || (mongoose.model('UrlInventory', inventorySchema, 'url_inventories') as unknown as Model<LeanDoc>);

/**
 * The continuous inventory: one document per URL of a property, kept up to date by a daily job (sitemaps, Search
 * Console pages and URL Inspection inside the daily quota). Unlike a one-off run, it scales to tens of thousands of
 * URLs, remembers each URL's history, and notices when a page moves between buckets (e.g. D -> A after a fix).
 */
const inventoryPageSchema = new Schema(
  {
    siteUrl: { type: String, required: true },
    url: { type: String, required: true },
    /** the URL shape it shares with its siblings ("/buy-property/gurgaon/*") */
    template: { type: String, required: true },
    sources: { type: [String], default: [] },
    impressions: { type: Number, default: 0 },
    clicks: { type: Number, default: 0 },
    position: { type: Number, default: null },
    inspected: { type: Boolean, default: false },
    inspectedAt: { type: Date, default: null },
    coverageState: { type: String, default: null },
    indexingState: { type: String, default: null },
    pageFetchState: { type: String, default: null },
    googleCanonical: { type: String, default: null },
    userCanonical: { type: String, default: null },
    lastCrawlTime: { type: String, default: null },
    indexed: { type: Boolean, default: null },
    bucket: { type: String, default: 'unknown' },
    reason: { type: String, default: '' },
    action: { type: String, default: '' },
    /** the last bucket changes: [{ at, from, to }] */
    history: { type: Schema.Types.Mixed, default: [] },
    firstSeenAt: { type: Date, default: () => new Date() },
    lastSeenAt: { type: Date, default: () => new Date() },
    /** set when the URL stopped appearing in the sitemaps and Search Console */
    missingSince: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
inventoryPageSchema.index({ siteUrl: 1, url: 1 }, { unique: true });
inventoryPageSchema.index({ siteUrl: 1, bucket: 1, template: 1 });
inventoryPageSchema.index({ siteUrl: 1, inspected: 1, impressions: -1 });
inventoryPageSchema.index({ siteUrl: 1, inspectedAt: 1 });

/** Per property: when the inventory last collected and inspected, today's quota use, and the summary by bucket and template. */
const inventorySiteSchema = new Schema(
  {
    siteUrl: { type: String, required: true, unique: true },
    lastCollectedAt: { type: Date, default: null },
    collect: { type: Schema.Types.Mixed, default: null },
    /** { day: 'YYYY-MM-DD', used } */
    quota: { type: Schema.Types.Mixed, default: null },
    quotaHitAt: { type: Date, default: null },
    summary: { type: Schema.Types.Mixed, default: null },
    /** the last bucket changes across the site: [{ at, url, from, to }] */
    transitions: { type: Schema.Types.Mixed, default: [] },
    lastRunAt: { type: Date, default: null },
    notes: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

export const InventoryPage: Model<LeanDoc> = (mongoose.models.InventoryPage as Model<LeanDoc>) || (mongoose.model('InventoryPage', inventoryPageSchema, 'rp_inventory_pages') as unknown as Model<LeanDoc>);
export const InventorySite: Model<LeanDoc> = (mongoose.models.InventorySite as Model<LeanDoc>) || (mongoose.model('InventorySite', inventorySiteSchema, 'rp_inventory_sites') as unknown as Model<LeanDoc>);
