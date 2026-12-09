import mongoose, { Schema, type Model } from 'mongoose';

/**
 * Keyword search volumes, one row per keyword, market and source, kept with where and when each figure came from.
 * Several sources for one keyword are kept side by side so they can be cross-checked; none overwrites another.
 */
type Doc = Record<string, any>;
const reg = (name: string, schema: Schema): Model<Doc> => (mongoose.models[name] as Model<Doc>) || mongoose.model<Doc>(name, schema);

const keywordVolumeSchema = new Schema(
  {
    /** normalised keyword */
    keyword: { type: String, required: true },
    country: { type: String, required: true },
    language: { type: String, required: true },
    /** googleads, dataforseo, apify, bing, or import:<keyword_planner|semrush|ahrefs|...> */
    source: { type: String, required: true },
    /** average monthly searches (for bing: Bing's own searches); null = the source has no figure for it */
    value: { type: Number, default: null },
    low: { type: Number, default: null },
    high: { type: Number, default: null },
    /** [{ year, month (1-12), searches }] when the source gives them */
    monthly: { type: [Schema.Types.Mixed], default: [] },
    /** 0-1 */
    competition: { type: Number, default: null },
    cpc: { type: Number, default: null },
    currency: { type: String, default: null },
    measuredAt: { type: Date, required: true },
  },
  { versionKey: false, minimize: false, collection: 'keyword_volumes' },
);
keywordVolumeSchema.index({ keyword: 1, country: 1, language: 1, source: 1 }, { unique: true });
keywordVolumeSchema.index({ source: 1, measuredAt: -1 });
export const KeywordVolume = reg('KeywordVolume', keywordVolumeSchema);
