import mongoose from 'mongoose';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';
import { parseCsv } from '../../backlinks/services/sources';
import { KeywordVolume } from '../models/keywordVolume';
import type { KeywordTail, TargetMarket, VolumeDetail, VolumeObservation } from '../types';
import { isUsableKeyword, normalizeKeyword } from '../utils/keywordNormalizer';

/**
 * Keyword volumes from several free sources, combined and cross-checked. Pure functions first (tested on their own),
 * then the store. A figure is never invented: no source means null, an estimate is labelled an estimate, and a
 * disagreement between sources is reported, not averaged away.
 */

// ------------------------------------------------------------------------------------------------ sources
/** Sources whose figures are Google's own (Keyword Planner data), best first. Uploaded exports come first. */
export const GOOGLE_SOURCES = ['googleads', 'dataforseo', 'apify'] as const;
export const isGoogleSource = (s: string) => s.startsWith('import:') || (GOOGLE_SOURCES as readonly string[]).includes(s);
const rankOf = (s: string) => (s === 'import:keyword_planner' ? 0 : s.startsWith('import:') ? 4 : 1 + (GOOGLE_SOURCES as readonly string[]).indexOf(s));

export interface StoredObservation extends VolumeObservation {
  keyword: string;
  monthly?: { year: number; month: number; searches: number | null }[];
  competition?: number | null;
  cpc?: number | null;
}

// ------------------------------------------------------------------------------------------------ tail
const QUESTION = /^(how|what|which|where|why|when|who|whom|whose|is|are|can|could|should|does|do|will|kya|kaise|kab|kahan|kitna)\b/i;
/** Words that do not make a search more specific ("flats in wakad" is as broad as "flats wakad"). */
const FILLER = new Set(['in', 'for', 'of', 'the', 'a', 'an', 'at', 'to', 'on', 'near', 'and', 'with', 'from', 'by', 'me', 'mein', 'ka', 'ke', 'ki']);
/**
 * Short tail: 1-2 meaningful words ("flats in wakad"); medium: 3 ("2 bhk flats in wakad", "flats in wakad for rent");
 * long tail: 4 or more, or a question. Filler words and bare numbers ("2" of "2 bhk") are not counted.
 */
export function tailOf(keyword: string): KeywordTail {
  const all = normalizeKeyword(keyword).split(' ').filter(Boolean);
  if (all.length >= 2 && QUESTION.test(keyword.trim())) return 'long';
  const words = all.filter((w) => !FILLER.has(w) && !/^\d+(\.\d+)?$/.test(w)).length;
  if (words >= 4) return 'long';
  return words <= 2 ? 'short' : 'medium';
}
export const isQuestion = (keyword: string) => QUESTION.test(keyword.trim());

// ------------------------------------------------------------------------------------------------ combining
const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');
const geoMid = (lo: number, hi: number) => (lo <= 0 ? hi / 2 : Math.sqrt(lo * hi));
const label = (s: string) => (s.startsWith('import:') ? `${s.slice(7).replace(/_/g, ' ')} upload` : s === 'googleads' ? 'Google Ads API' : s === 'dataforseo' ? 'DataForSEO' : s === 'apify' ? 'Apify (Keyword Planner)' : s);

/** Do two Google figures (or ranges) say the same? Keyword Planner rounds into buckets about 20% apart, so 1.5x is "the same". */
export function compare(a: VolumeObservation, b: VolumeObservation): 'agree' | 'close' | 'disagree' {
  const span = (o: VolumeObservation): [number, number] | null => (o.value !== null ? [o.value, o.value] : o.low !== null && o.high !== null ? [o.low, o.high] : null);
  const x = span(a);
  const y = span(b);
  if (!x || !y) return 'agree';
  if (x[0] <= y[1] * 1.5 && y[0] <= x[1] * 1.5) return 'agree';
  const gap = Math.max(x[0], y[0]) / Math.max(1, Math.min(x[1], y[1]));
  return gap <= 3 ? 'close' : 'disagree';
}

/**
 * One keyword's observations -> the figure to use and how far it is confirmed. Google's own figures win; among them an
 * uploaded Keyword Planner export first, then the APIs in chain order. Bing is used only when no Google figure exists,
 * scaled by `ratio` (Google searches per Bing search) and labelled an estimate.
 */
export function combine(observations: VolumeObservation[], ratio: number): { searchVolume: number | null; source: string | null; volume: VolumeDetail } {
  const google = observations.filter((o) => isGoogleSource(o.source) && (o.value !== null || (o.low !== null && o.high !== null))).sort((a, b) => rankOf(a.source) - rankOf(b.source));
  const bing = observations.find((o) => o.source === 'bing' && o.value !== null) ?? null;
  const base = { observations };

  if (google.length) {
    const best = google.find((o) => o.value !== null) ?? google[0]!;
    const others = google.filter((o) => o !== best && o.source !== best.source);
    const verdicts = others.map((o) => ({ o, v: compare(best, o) }));
    const disagree = verdicts.find((x) => x.v === 'disagree');
    const agreeing = verdicts.filter((x) => x.v === 'agree').map((x) => label(x.o.source));
    const shown = best.value !== null ? fmt(best.value) : `${fmt(best.low!)}-${fmt(best.high!)}`;
    let agreement: VolumeDetail['agreement'] = 'single';
    let detail = `${shown} a month from ${label(best.source)}; no second source has checked it yet.`;
    if (disagree) {
      agreement = 'disagree';
      const d = disagree.o;
      detail = `Sources disagree: ${label(best.source)} says ${shown}, ${label(d.source)} says ${d.value !== null ? fmt(d.value) : `${fmt(d.low!)}-${fmt(d.high!)}`}. Check it in Keyword Planner before relying on it.`;
    } else if (agreeing.length) {
      agreement = 'agree';
      detail = `${shown} a month from ${label(best.source)}, confirmed by ${agreeing.join(' and ')}.`;
    } else if (verdicts.length) {
      detail = `${shown} a month from ${label(best.source)}; ${verdicts.map((x) => label(x.o.source)).join(' and ')} gave a somewhat different figure (within 3x).`;
    }
    if (bing && best.value !== null && best.value >= 100) {
      const est = bing.value! * ratio;
      if (est > 0 && (best.value / est > 10 || est / best.value > 10)) detail += ` Bing's figure points to about ${fmt(est)}, far from it; worth a look.`;
    }
    const range = best.value === null;
    return {
      searchVolume: range ? Math.round(geoMid(best.low!, best.high!)) : best.value,
      source: best.source,
      volume: { ...base, kind: range ? 'range' : 'measured', low: range ? best.low : best.value, high: range ? best.high : best.value, agreement, detail },
    };
  }

  if (bing) {
    if (bing.value === 0) {
      return { searchVolume: null, source: 'bing', volume: { ...base, kind: 'estimate', low: 0, high: Math.round(ratio), agreement: 'estimate_only', detail: `No Bing searches in India in the period, so probably fewer than about ${fmt(ratio)} Google searches a month. An estimate, not Google's figure.` } };
    }
    const est = Math.round(bing.value! * ratio);
    return {
      searchVolume: est,
      source: 'bing',
      volume: { ...base, kind: 'estimate', low: Math.round(est / 2), high: est * 2, agreement: 'estimate_only', detail: `About ${fmt(est)} a month, estimated from ${fmt(bing.value!)} Bing searches x ${ratio.toFixed(0)}. An estimate: no Google figure yet.` },
    };
  }
  const nothing = observations.length ? 'The sources asked have no figure for it (usually very few searches).' : 'No source has been asked yet.';
  return { searchVolume: null, source: null, volume: { ...base, kind: 'none', low: null, high: null, agreement: 'none', detail: nothing } };
}

/** Google searches per Bing search, learnt from keywords that have both; the configured default until there are enough. */
export function calibrate(pairs: { google: number; bing: number }[], fallback: number): { ratio: number; pairs: number; calibrated: boolean } {
  const ratios = pairs.filter((p) => p.google >= 100 && p.bing >= 5).map((p) => p.google / p.bing).sort((a, b) => a - b);
  if (ratios.length < 8) return { ratio: fallback, pairs: ratios.length, calibrated: false };
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[mid]! : (ratios[mid - 1]! + ratios[mid]!) / 2;
  return { ratio: Math.round(median * 10) / 10, pairs: ratios.length, calibrated: true };
}

// ------------------------------------------------------------------------------------------------ uploads
/** "1K – 10K", "1,000", "1.5k", "10k-100k" -> {value} or {low, high}; null when it is not a volume. */
export function parseVolumeCell(raw: string | undefined): { value: number | null; low: number | null; high: number | null } | null {
  if (raw === undefined) return null;
  const s = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (!s || s === '-' || s === '--' || s === 'n/a') return null;
  const one = (x: string): number | null => {
    const m = /^(\d+(?:[.,]\d+)*)([km]?)$/.exec(x.replace(/[<>~]/g, ''));
    if (!m) return null;
    const n = Number(m[1]!.replace(/,/g, ''));
    return Number.isFinite(n) ? Math.round(n * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1)) : null;
  };
  const parts = s.split(/[–—-]/);
  if (parts.length === 2) {
    const lo = one(parts[0]!);
    const hi = one(parts[1]!);
    return lo !== null && hi !== null ? { value: null, low: lo, high: hi } : null;
  }
  const v = one(s);
  return v === null ? null : { value: v, low: null, high: null };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A keyword export -> observations. Reads Google Keyword Planner's "Keyword Stats" export (tab-separated, two title
 * lines, "Avg. monthly searches", "Searches: Mon YYYY" columns) and other tools' exports (Semrush, Ahrefs, Ubersuggest,
 * Keywords Everywhere): columns are found by name.
 */
export function parseKeywordExport(text: string, source: string): { rows: StoredObservation[]; skipped: number; columns: { keyword: string; volume: string } } {
  const table = parseCsv(text);
  const headerAt = table.findIndex((r) => r.some((c) => /^\s*(keyword|keywords|query|search term|search query)\s*$/i.test(c)));
  if (headerAt < 0) throw new AppError(400, 'UNKNOWN_COLUMNS', 'No "Keyword" column found. Upload the export as it comes from Keyword Planner (Download keyword ideas or Keyword Stats) or from another keyword tool.');
  const header = table[headerAt]!.map((h) => h.trim().toLowerCase());
  // patterns in order of preference: the first pattern any column matches wins
  const find = (...res: RegExp[]) => {
    for (const re of res) {
      const i = header.findIndex((h) => re.test(h));
      if (i >= 0) return i;
    }
    return -1;
  };
  const kCol = header.findIndex((h) => /^(keyword|keywords|query|search term|search query)$/.test(h));
  const vCol = find(/^avg\.? monthly searches/, /^search volume/, /^volume$/, /^avg\.? search volume/, /^monthly volume/, /^global volume/);
  if (vCol < 0) throw new AppError(400, 'UNKNOWN_COLUMNS', 'No volume column found (for example "Avg. monthly searches" or "Search Volume").');
  const compCol = find(/^competition \(indexed value\)$/, /^competition index$/, /^competition$/, /^competitive density$/);
  const cpcCol = find(/^top of page bid \(low range\)/, /^cpc/);
  const monthCols = header.map((h, i) => ({ i, m: /^searches:\s*([a-z]{3})\w*\s+(\d{4})$/.exec(h) })).filter((x) => x.m);
  const rows: StoredObservation[] = [];
  let skipped = 0;
  const now = new Date().toISOString();
  for (const r of table.slice(headerAt + 1, headerAt + 1 + 50_000)) {
    const keyword = normalizeKeyword(r[kCol] ?? '');
    const v = parseVolumeCell(r[vCol]);
    if (!keyword || !isUsableKeyword(keyword) || !v) {
      skipped += 1;
      continue;
    }
    const compRaw = compCol >= 0 ? Number(String(r[compCol] ?? '').replace(/,/g, '')) : NaN;
    const cpcRaw = cpcCol >= 0 ? Number(String(r[cpcCol] ?? '').replace(/[^\d.]/g, '')) : NaN;
    rows.push({
      keyword,
      source,
      ...v,
      measuredAt: now,
      monthly: monthCols.map(({ i, m }) => ({ year: Number(m![2]), month: MONTHS.indexOf(m![1]!) + 1, searches: parseVolumeCell(r[i])?.value ?? null })),
      competition: Number.isFinite(compRaw) ? (compRaw > 1 ? Math.min(1, compRaw / 100) : compRaw) : null,
      cpc: Number.isFinite(cpcRaw) && cpcRaw > 0 ? cpcRaw : null,
    });
  }
  return { rows, skipped, columns: { keyword: table[headerAt]![kCol]!, volume: table[headerAt]![vCol]! } };
}

// ------------------------------------------------------------------------------------------------ store
const dbUp = () => mongoose.connection.readyState === 1;
const mkt = (t: TargetMarket) => ({ country: t.country.toUpperCase(), language: t.language.toLowerCase() });

export async function loadObservations(keywords: string[], target: TargetMarket): Promise<Map<string, StoredObservation[]>> {
  const out = new Map<string, StoredObservation[]>();
  if (!dbUp() || !keywords.length) return out;
  const rows = (await KeywordVolume.find({ keyword: { $in: keywords }, ...mkt(target) }).lean()) as Record<string, any>[];
  for (const r of rows) {
    const o: StoredObservation = { keyword: r.keyword, source: r.source, value: r.value ?? null, low: r.low ?? null, high: r.high ?? null, measuredAt: new Date(r.measuredAt).toISOString(), monthly: r.monthly ?? [], competition: r.competition ?? null, cpc: r.cpc ?? null };
    (out.get(r.keyword) ?? out.set(r.keyword, []).get(r.keyword)!).push(o);
  }
  return out;
}

export async function saveObservations(rows: StoredObservation[], target: TargetMarket): Promise<number> {
  if (!dbUp() || !rows.length) return 0;
  const m = mkt(target);
  const ops = rows.map((r) => ({
    updateOne: {
      filter: { keyword: r.keyword, ...m, source: r.source },
      update: { $set: { value: r.value, low: r.low, high: r.high, monthly: r.monthly ?? [], competition: r.competition ?? null, cpc: r.cpc ?? null, measuredAt: new Date(r.measuredAt) } },
      upsert: true,
    },
  }));
  for (let i = 0; i < ops.length; i += 1000) await KeywordVolume.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  return rows.length;
}

let ratioCache: { at: number; key: string; value: ReturnType<typeof calibrate> } | null = null;
/** The Bing-to-Google ratio for a market, learnt from stored pairs (cached for an hour). */
export async function bingRatio(target: TargetMarket): Promise<ReturnType<typeof calibrate>> {
  const key = `${target.country}:${target.language}`;
  if (ratioCache && ratioCache.key === key && Date.now() - ratioCache.at < 3600_000) return ratioCache.value;
  const fallback = config.research.keywords.bingRatio;
  if (!dbUp()) return { ratio: fallback, pairs: 0, calibrated: false };
  const m = mkt(target);
  const bing = (await KeywordVolume.find({ ...m, source: 'bing', value: { $gte: 5 } }, { keyword: 1, value: 1 }).limit(5000).lean()) as Record<string, any>[];
  const google = (await KeywordVolume.find({ ...m, keyword: { $in: bing.map((b) => b.keyword) }, source: { $ne: 'bing' }, value: { $gte: 100 } }, { keyword: 1, value: 1, source: 1 }).lean()) as Record<string, any>[];
  const g = new Map<string, number>();
  for (const r of google.sort((a, b) => rankOf(a.source) - rankOf(b.source))) if (!g.has(r.keyword)) g.set(r.keyword, r.value);
  const value = calibrate(bing.filter((b) => g.has(b.keyword)).map((b) => ({ google: g.get(b.keyword)!, bing: b.value })), fallback);
  ratioCache = { at: Date.now(), key, value };
  return value;
}
export const resetRatioCache = () => {
  ratioCache = null;
};

/** Upload a keyword export (Keyword Planner or another tool). */
export async function importKeywordExport(body: { csv: string; tool?: string; country?: string; language?: string }) {
  const tool = (body.tool ?? 'keyword_planner').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40) || 'other';
  const target = { country: (body.country ?? 'IN').toUpperCase(), language: (body.language ?? 'en').toLowerCase() };
  const parsed = parseKeywordExport(body.csv, `import:${tool}`);
  const saved = await saveObservations(parsed.rows, target);
  resetRatioCache();
  return { tool, target, keywords: saved, skipped: parsed.skipped, columns: parsed.columns, ranges: parsed.rows.filter((r) => r.value === null).length };
}

/** Lookup for the API and the checker. */
export async function lookupVolumes(keywords: string[], target: TargetMarket) {
  const norms = [...new Set(keywords.map(normalizeKeyword).filter(Boolean))].slice(0, 500);
  const [obs, r] = await Promise.all([loadObservations(norms, target), bingRatio(target)]);
  return { ratio: r, keywords: norms.map((k) => ({ keyword: k, tail: tailOf(k), ...combine(obs.get(k) ?? [], r.ratio) })) };
}

/** What is stored, per source, for the status page. */
export async function keywordStoreSummary(): Promise<{ bySource: { source: string; keywords: number; latest: string | null }[] }> {
  if (!dbUp()) return { bySource: [] };
  const rows = (await KeywordVolume.aggregate([{ $group: { _id: '$source', keywords: { $sum: 1 }, latest: { $max: '$measuredAt' } } }, { $sort: { keywords: -1 } }])) as { _id: string; keywords: number; latest: Date | null }[];
  return { bySource: rows.map((r) => ({ source: r._id, keywords: r.keywords, latest: r.latest ? new Date(r.latest).toISOString() : null })) };
}
