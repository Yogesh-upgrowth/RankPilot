import { z } from 'zod';
import { config } from '../../../config';
import { logger } from '../../../shared/logger';
import { healthOf, recordUse, rest, restingUntil } from '../../../shared/quota/serviceHealth';
import { bingRatio, combine, isGoogleSource, isQuestion, loadObservations, lookupVolumes, saveObservations, tailOf, type StoredObservation } from '../services/keywordVolumes';
import type { KeywordMetricResult, KeywordMetricsOptions, KeywordResearchRequest, KeywordSuggestion, ProviderName, TargetMarket } from '../types';
import { isUsableKeyword, normalizeKeyword } from '../utils/keywordNormalizer';
import { DataForSeoVolumes } from './dataForSeoProvider';
import { requestJson, type HttpOptions } from './http';
import { ProviderError, type KeywordProvider } from './interfaces';

/**
 * Keyword search volumes at ₹0. Several services each give some volumes for free; they are tried in order
 * (KEYWORD_CHAIN), each one's limit is respected (a service that is out of credit rests), and every figure is stored
 * with its source and date (keyword_volumes) so it is never bought twice and can be cross-checked later.
 *
 * Google's own figures (Google Ads API, DataForSEO and Apify both read Keyword Planner) come first; Bing's searches are
 * used only for keywords no Google source answered, scaled and labelled an estimate. Long-tail ideas come from Google
 * Ads keyword ideas, Bing's related keywords and Google/DuckDuckGo autocomplete (KEYWORD_IDEAS_CHAIN).
 *
 * Responses are untrusted and parsed defensively; a missing field is null, never a guess.
 */
export type VolumeSourceName = 'googleads' | 'dataforseo' | 'apify' | 'bing';
export const VOLUME_SOURCES: VolumeSourceName[] = ['googleads', 'dataforseo', 'apify', 'bing'];
export type IdeaSourceName = 'googleads' | 'bing' | 'google_suggest' | 'ddg_suggest';
export const IDEA_SOURCES: IdeaSourceName[] = ['googleads', 'bing', 'google_suggest', 'ddg_suggest'];

const str = z.string().nullish().catch(null);
const numish = z.union([z.number(), z.string()]).nullish().catch(null);
const toNum = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const monthOf = (v: unknown): number | null => {
  if (typeof v === 'number') return v >= 1 && v <= 12 ? v : null;
  if (typeof v !== 'string') return null;
  if (/^\d+$/.test(v)) return monthOf(Number(v));
  const i = MONTHS.findIndex((m) => m.startsWith(v.trim().toUpperCase().slice(0, 3)));
  return i >= 0 ? i + 1 : null;
};
type Monthly = { year: number; month: number; searches: number | null };
const monthlyFrom = (rows: unknown): Monthly[] => {
  if (!Array.isArray(rows)) return [];
  const out: Monthly[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    const year = toNum(r?.year as number | string);
    const month = monthOf(r?.month);
    if (!year || !month) continue;
    out.push({ year, month, searches: toNum((r.monthlySearches ?? r.searches ?? r.searchVolume ?? r.search_volume ?? r.volume) as number | string) });
  }
  return out.sort((a, b) => a.year - b.year || a.month - b.month);
};
const COMPETITION: Record<string, number> = { LOW: 0.2, MEDIUM: 0.5, HIGH: 0.8 };

/** Google Ads and DataForSEO refuse keywords longer than 80 characters or 10 words. */
export const googleAsks = (k: string) => k.length <= 80 && k.split(' ').length <= 10;

// ------------------------------------------------------------------------------------------------ sources
export interface VolumeSource {
  readonly name: VolumeSourceName;
  /** keywords per request */
  readonly batch: number;
  configured(): boolean;
  /** One observation per keyword the service answered (value null = it has no figure). Keywords left out were not answered. */
  volumes(keywords: string[], target: TargetMarket): Promise<StoredObservation[]>;
}

// ---- Google Ads API (Keyword Planner) -----------------------------------------------------------------------------
/** Google Ads geo target ids are 2000 + the country's ISO 3166 numeric code. */
const GEO: Record<string, number> = { IN: 2356, US: 2840, GB: 2826, UK: 2826, AU: 2036, CA: 2124, AE: 2784, SG: 2702, NZ: 2554, ZA: 2710, DE: 2276, FR: 2250 };
/** Google Ads language constants (en and hi; others are not used by RankPilot yet). */
const LANG: Record<string, number> = { en: 1000, hi: 1023 };
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
let adsToken: { token: string; exp: number } | null = null;
export const resetAdsToken = () => {
  adsToken = null;
};

function adsTarget(t: TargetMarket) {
  const geo = GEO[t.country.toUpperCase()];
  const lang = LANG[t.language.toLowerCase()];
  if (!geo || !lang) throw new ProviderError(`googleads: no geo/language id for ${t.country}/${t.language}`, 'googleads', false, 400);
  return { language: `languageConstants/${lang}`, geoTargetConstants: [`geoTargetConstants/${geo}`], keywordPlanNetwork: 'GOOGLE_SEARCH', includeAdultKeywords: false };
}

const adsMetrics = z
  .object({
    avgMonthlySearches: numish,
    monthlySearchVolumes: z.array(z.unknown()).nullish().catch(null),
    competition: str,
    competitionIndex: numish,
    lowTopOfPageBidMicros: numish,
    highTopOfPageBidMicros: numish,
  })
  .passthrough();
const adsRow = z.object({ text: str, closeVariants: z.array(z.string()).nullish().catch(null), keywordMetrics: adsMetrics.nullish().catch(null), keywordIdeaMetrics: adsMetrics.nullish().catch(null) }).passthrough();

function adsObservation(keyword: string, m: z.infer<typeof adsMetrics> | null | undefined, at: string): StoredObservation {
  const ci = toNum(m?.competitionIndex);
  const low = toNum(m?.lowTopOfPageBidMicros);
  return {
    keyword,
    source: 'googleads',
    value: m ? toNum(m.avgMonthlySearches) ?? 0 : null,
    low: null,
    high: null,
    measuredAt: at,
    monthly: monthlyFrom(m?.monthlySearchVolumes),
    competition: ci !== null ? Math.min(1, ci / 100) : m?.competition ? COMPETITION[m.competition] ?? null : null,
    cpc: low !== null && low > 0 ? Math.round(low / 10_000) / 100 : null,
  };
}

export class GoogleAdsSource implements VolumeSource {
  readonly name = 'googleads' as const;
  readonly batch = 1000;
  constructor(private readonly http: HttpOptions = { retries: 0 }) {}
  configured() {
    const g = config.research.keywords.googleAds;
    return Boolean(g.customerId && g.refreshToken && g.developerToken && config.research.google.clientId && config.research.google.clientSecret);
  }
  missing(): string | null {
    const g = config.research.keywords.googleAds;
    const m = [!g.customerId && 'GOOGLE_ADS_CUSTOMER_ID', !g.refreshToken && 'GOOGLE_ADS_REFRESH_TOKEN', !g.developerToken && 'GOOGLE_ADS_DEVELOPER_TOKEN', !config.research.google.clientId && 'GOOGLE_CLIENT_ID', !config.research.google.clientSecret && 'GOOGLE_CLIENT_SECRET'].filter(Boolean);
    return m.length ? m.join(', ') : null;
  }
  private async token(): Promise<string> {
    if (adsToken && adsToken.exp > Date.now() + 60_000) return adsToken.token;
    const g = config.research.google;
    let raw: unknown;
    try {
      raw = await requestJson('googleads', TOKEN_URL, { method: 'POST', body: { client_id: g.clientId, client_secret: g.clientSecret, refresh_token: config.research.keywords.googleAds.refreshToken, grant_type: 'refresh_token' } }, this.http);
    } catch (e) {
      const s = e instanceof ProviderError ? e.status : undefined;
      if (s === 400 || s === 401) throw new ProviderError('googleads: the refresh token was refused (expired, revoked or for another client)', 'googleads', false, 401);
      throw e;
    }
    const p = z.object({ access_token: z.string(), expires_in: z.number().optional() }).safeParse(raw);
    if (!p.success) throw new ProviderError('googleads: no access token in the token response', 'googleads', false, 401);
    adsToken = { token: p.data.access_token, exp: Date.now() + (p.data.expires_in ?? 3600) * 1000 };
    return adsToken.token;
  }
  async post(method: 'generateKeywordHistoricalMetrics' | 'generateKeywordIdeas', body: Record<string, unknown>): Promise<unknown> {
    const g = config.research.keywords.googleAds;
    const headers: Record<string, string> = { authorization: `Bearer ${await this.token()}`, 'developer-token': g.developerToken ?? '' };
    if (g.loginCustomerId) headers['login-customer-id'] = g.loginCustomerId;
    return requestJson('googleads', `https://googleads.googleapis.com/${g.version}/customers/${g.customerId}:${method}`, { method: 'POST', headers, body }, { ...this.http, timeoutMs: 60_000 });
  }
  async volumes(keywords: string[], target: TargetMarket): Promise<StoredObservation[]> {
    const raw = await this.post('generateKeywordHistoricalMetrics', { ...adsTarget(target), keywords });
    const rows = z.object({ results: z.array(z.unknown()).nullish().catch(null) }).passthrough().parse(raw ?? {}).results ?? [];
    const at = new Date().toISOString();
    const asked = new Set(keywords.map(normalizeKeyword));
    const out = new Map<string, StoredObservation>();
    for (const r of rows) {
      const p = adsRow.safeParse(r);
      if (!p.success || !p.data.text) continue;
      // Google groups close variants ("flat in pune" / "flats in pune") under one figure: it is the figure for each of them
      for (const k of [p.data.text, ...(p.data.closeVariants ?? [])].map(normalizeKeyword)) {
        if (asked.has(k) && !out.has(k)) out.set(k, adsObservation(k, p.data.keywordMetrics ?? p.data.keywordIdeaMetrics, at));
      }
    }
    // the API leaves out keywords it has no data for: those were answered, with no figure
    for (const k of asked) if (!out.has(k)) out.set(k, { keyword: k, source: 'googleads', value: null, low: null, high: null, measuredAt: at });
    return [...out.values()];
  }
  async ideas(seeds: string[], target: TargetMarket): Promise<{ suggestions: string[]; observations: StoredObservation[] }> {
    const raw = await this.post('generateKeywordIdeas', { ...adsTarget(target), keywordSeed: { keywords: seeds.slice(0, 20) }, pageSize: 1000 });
    const rows = z.object({ results: z.array(z.unknown()).nullish().catch(null) }).passthrough().parse(raw ?? {}).results ?? [];
    const at = new Date().toISOString();
    const suggestions: string[] = [];
    const observations: StoredObservation[] = [];
    for (const r of rows) {
      const p = adsRow.safeParse(r);
      if (!p.success || !p.data.text) continue;
      const k = normalizeKeyword(p.data.text);
      if (!k || !isUsableKeyword(k)) continue;
      suggestions.push(k);
      observations.push(adsObservation(k, p.data.keywordIdeaMetrics ?? p.data.keywordMetrics, at));
    }
    return { suggestions, observations };
  }
}

// ---- DataForSEO (one-time free credit) ----------------------------------------------------------------------------
export class DataForSeoSource implements VolumeSource {
  readonly name = 'dataforseo' as const;
  readonly batch = 1000;
  constructor(private readonly http: HttpOptions = { retries: 0 }) {}
  configured = () => Boolean(config.research.dataforseo.username && config.research.dataforseo.password);
  async volumes(keywords: string[], target: TargetMarket): Promise<StoredObservation[]> {
    const rows = await new DataForSeoVolumes(this.http).volumes(keywords, target);
    const at = new Date().toISOString();
    const asked = new Set(keywords.map(normalizeKeyword));
    const out = new Map<string, StoredObservation>();
    for (const r of rows) {
      const k = normalizeKeyword(r.keyword);
      if (!asked.has(k) || out.has(k)) continue;
      out.set(k, { keyword: k, source: 'dataforseo', value: r.searchVolume, low: null, high: null, measuredAt: at, monthly: [...r.monthly].sort((a, b) => a.year - b.year || a.month - b.month), competition: r.competitionIndex !== null ? Math.min(1, r.competitionIndex / 100) : null, cpc: r.cpc });
    }
    return [...out.values()];
  }
}

// ---- Apify (free monthly credit) ----------------------------------------------------------------------------------
export class ApifySource implements VolumeSource {
  readonly name = 'apify' as const;
  readonly batch = 200;
  constructor(private readonly http: HttpOptions = { retries: 0 }) {}
  configured = () => Boolean(config.research.keywords.apify.token);
  async volumes(keywords: string[], target: TargetMarket): Promise<StoredObservation[]> {
    const { token, actor } = config.research.keywords.apify;
    const raw = await requestJson('apify', `https://api.apify.com/v2/acts/${encodeURIComponent(actor)}/run-sync-get-dataset-items?timeout=120`, { method: 'POST', headers: { authorization: `Bearer ${token ?? ''}` }, body: { keywords, country: target.country.toUpperCase() } }, { ...this.http, timeoutMs: 130_000 });
    if (!Array.isArray(raw)) throw new ProviderError('apify: the Actor returned no list of results', 'apify', false);
    const at = new Date().toISOString();
    const asked = new Set(keywords.map(normalizeKeyword));
    const out = new Map<string, StoredObservation>();
    for (const item of raw as Record<string, unknown>[]) {
      const kw = item?.keyword ?? item?.text ?? item?.query;
      if (typeof kw !== 'string') continue;
      const k = normalizeKeyword(kw);
      if (!asked.has(k) || out.has(k)) continue;
      const vol = toNum((item.searchVolume ?? item.avgMonthlySearches ?? item.search_volume) as number | string);
      const ci = toNum(item.competitionIndex as number | string);
      const low = toNum(item.lowTopOfPageBid as number | string);
      out.set(k, {
        keyword: k,
        source: 'apify',
        value: item.hasData === false ? null : vol,
        low: null,
        high: null,
        measuredAt: at,
        monthly: monthlyFrom(item.monthly ?? item.monthlySearchVolumes ?? item.monthlySearches),
        competition: ci !== null ? Math.min(1, ci / 100) : typeof item.competition === 'string' ? COMPETITION[item.competition.toUpperCase()] ?? null : null,
        cpc: low !== null && low > 0 ? low : null,
      });
    }
    return [...out.values()];
  }
}

// ---- Bing Webmaster (an estimate) --------------------------------------------------------------------------------
const BING = 'https://ssl.bing.com/webmaster/api.svc/json';
const bingDate = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const m = /\/Date\((-?\d+)/.exec(v);
  if (m) return Number(m[1]);
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const bingRows = z.array(z.object({ Query: str, Impressions: numish, BroadImpressions: numish, Date: str }).passthrough());

/**
 * Bing's searches a month from its impression history: the history is weekly, so the per-day average over the
 * spacing between the rows is scaled to a month. A constant error in that scale does not matter in the end: the
 * Bing-to-Google ratio is learnt from keywords that have both figures.
 */
export function bingMonthly(rows: { Impressions?: number | string | null; Date?: string | null }[]): number {
  const pts = rows.map((r) => ({ t: bingDate(r.Date), v: toNum(r.Impressions) ?? 0 })).filter((p) => p.t !== null) as { t: number; v: number }[];
  if (!pts.length) return 0;
  pts.sort((a, b) => a.t - b.t);
  const gaps = pts.slice(1).map((p, i) => (p.t - pts[i]!.t) / 86_400_000).filter((g) => g > 0).sort((a, b) => a - b);
  const days = gaps.length ? gaps[Math.floor(gaps.length / 2)]! : 7;
  const mean = pts.reduce((s, p) => s + p.v, 0) / pts.length;
  return Math.round((mean / days) * 30.4);
}

export class BingSource implements VolumeSource {
  readonly name = 'bing' as const;
  readonly batch = 1_000;
  constructor(private readonly http: HttpOptions = { retries: 0 }) {}
  configured = () => Boolean(config.backlinks.bingKey);
  async call(method: string, params: Record<string, string>): Promise<unknown> {
    const q = new URLSearchParams({ ...params, apikey: config.backlinks.bingKey ?? '' });
    const raw = await requestJson('bing', `${BING}/${method}?${q}`, { method: 'GET' }, this.http);
    return (raw as { d?: unknown } | null)?.d ?? raw;
  }
  private market(t: TargetMarket) {
    return { country: t.country.toLowerCase(), language: `${t.language.toLowerCase()}-${t.country.toUpperCase()}` };
  }
  async volumes(keywords: string[], target: TargetMarket): Promise<StoredObservation[]> {
    const at = new Date().toISOString();
    const out: StoredObservation[] = [];
    const list = keywords.slice(0, config.research.keywords.bingMax);
    for (let i = 0; i < list.length; i += 4) {
      const part = await Promise.all(
        list.slice(i, i + 4).map(async (k) => {
          const rows = bingRows.safeParse(await this.call('GetKeywordStats', { q: k, ...this.market(target) }));
          return { keyword: normalizeKeyword(k), source: 'bing', value: rows.success ? bingMonthly(rows.data) : 0, low: null, high: null, measuredAt: at } satisfies StoredObservation;
        }),
      );
      out.push(...part);
    }
    return out;
  }
  async related(seed: string, target: TargetMarket): Promise<string[]> {
    const end = new Date(Date.now() - 3 * 86_400_000);
    const start = new Date(end.getTime() - 30 * 86_400_000);
    const d = (x: Date) => `${x.toISOString().slice(0, 10)}T00:00:00`;
    const rows = bingRows.safeParse(await this.call('GetRelatedKeywords', { q: seed, ...this.market(target), startDate: d(start), endDate: d(end) }));
    return rows.success ? rows.data.map((r) => (r.Query ? normalizeKeyword(r.Query) : '')).filter((k) => k && isUsableKeyword(k)) : [];
  }
}

// ---- autocomplete (ideas only, no volumes) -----------------------------------------------------------------------
const QUESTION_PREFIXES = ['how to', 'what is', 'which', 'best', 'is', 'can', 'why'];
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');

export class SuggestSource {
  constructor(
    readonly name: 'google_suggest' | 'ddg_suggest',
    private readonly http: HttpOptions = { retries: 0 },
  ) {}
  configured = () => true;
  async suggest(q: string, target: TargetMarket): Promise<string[]> {
    const lang = target.language.toLowerCase();
    const cc = target.country.toLowerCase();
    const url =
      this.name === 'google_suggest'
        ? `https://suggestqueries.google.com/complete/search?${new URLSearchParams({ client: 'firefox', hl: lang, gl: cc, ie: 'utf-8', oe: 'utf-8', q })}`
        : `https://duckduckgo.com/ac/?${new URLSearchParams({ q, type: 'list', kl: `${cc}-${lang}` })}`;
    const raw = await requestJson(this.name, url, { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0 (compatible; RankPilot keyword research)' } }, { ...this.http, timeoutMs: 10_000 });
    const list = Array.isArray(raw) && Array.isArray(raw[1]) ? (raw[1] as unknown[]) : [];
    return list.filter((s): s is string => typeof s === 'string').map(normalizeKeyword).filter((k) => k && isUsableKeyword(k));
  }
  /** The queries to send for one seed, most useful first: the seed, question forms, then seed + each letter. */
  static queries(seed: string): string[] {
    return [seed, ...QUESTION_PREFIXES.map((p) => `${p} ${seed}`), `${seed} near me`, ...LETTERS.map((l) => `${seed} ${l}`)];
  }
}

// ------------------------------------------------------------------------------------------------ chain
const KEY_VAR: Record<VolumeSourceName | IdeaSourceName, string> = {
  googleads: 'GOOGLE_ADS_CUSTOMER_ID, GOOGLE_ADS_REFRESH_TOKEN (with GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)',
  dataforseo: 'DATAFORSEO_USERNAME / DATAFORSEO_PASSWORD',
  apify: 'APIFY_TOKEN',
  bing: 'BING_WEBMASTER_API_KEY',
  google_suggest: '',
  ddg_suggest: '',
};
export const FREE_KEYWORD_NOTES: Record<VolumeSourceName | IdeaSourceName, string> = {
  googleads: "Google's own Keyword Planner figures. Free with any Google Ads account (no ad spend), once the Google Cloud project has Basic access.",
  dataforseo: '$1 of free credit once (no card), enough for roughly 16,000 keywords; then it rests.',
  apify: '$5 of free credit every month (no card); the default Actor costs about $0.30 per 1,000 keywords, so roughly 15,000 keywords a month.',
  bing: "Free with the Bing Webmaster key. Bing's own searches, scaled to an estimate of Google's; used only when no Google figure exists.",
  google_suggest: "Free, no key: Google's autocomplete (ideas only, no volumes).",
  ddg_suggest: "Free, no key: DuckDuckGo's autocomplete (ideas only, no volumes).",
};

export function buildVolumeSource(name: VolumeSourceName, http?: HttpOptions): VolumeSource {
  if (name === 'googleads') return new GoogleAdsSource(http);
  if (name === 'dataforseo') return new DataForSeoSource(http);
  if (name === 'apify') return new ApifySource(http);
  return new BingSource(http);
}

/** Replaceable in tests. */
export const freeKeywordDeps = {
  build: buildVolumeSource,
  suggest: (name: 'google_suggest' | 'ddg_suggest') => new SuggestSource(name),
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

export const kwKey = (n: string) => `kw:${n}`;
const nextUtcMonth = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - now;
};

/** How long a keyword service rests after a failure. Credit that is used up rests until it can come back. */
export function keywordRestMs(name: string, err: unknown, now = Date.now()): { reason: string; restMs: number } {
  const s = err instanceof ProviderError ? err.status : undefined;
  if (s === 402) {
    if (name === 'apify') return { reason: 'free credit for this month used up', restMs: nextUtcMonth(now) };
    return { reason: 'credit used up', restMs: 30 * 86_400_000 };
  }
  if (s === 429) return { reason: 'rate-limited or out of quota for now', restMs: 60 * 60_000 };
  if (s === 401) return { reason: 'key or token refused', restMs: 6 * 3600_000 };
  if (s === 403) return name === 'googleads' ? { reason: 'no API access yet (the Google Cloud project needs Basic access)', restMs: 24 * 3600_000 } : { reason: 'access refused', restMs: 6 * 3600_000 };
  if (s === 400) return { reason: 'request refused (400)', restMs: 60 * 60_000 };
  return { reason: 'unreachable or failed', restMs: 5 * 60_000 };
}

const providerOf = (source: string | null): ProviderName | null => (source === null ? null : source.startsWith('import:') ? 'import' : (source as ProviderName));

/** The free keyword chain as one KeywordProvider (SEO_RESEARCH_PROVIDER=free). */
export class FreeKeywordChain implements KeywordProvider {
  readonly name: ProviderName = 'free';
  /** keyword_volumes is its own store (with sources and dates), so the generic cache is not used on top of it */
  readonly cacheable = false;
  readonly costPerRequestUsd = 0;
  private readonly members: VolumeSource[];
  private readonly ideaOrder: IdeaSourceName[];
  /** what happened in the last calls, for the run log */
  readonly notes: string[] = [];
  constructor(order: string[] = config.research.keywords.chain, ideas: string[] = config.research.keywords.ideasChain) {
    this.members = order.filter((n): n is VolumeSourceName => (VOLUME_SOURCES as string[]).includes(n)).map((n) => freeKeywordDeps.build(n));
    this.ideaOrder = ideas.filter((n): n is IdeaSourceName => (IDEA_SOURCES as string[]).includes(n));
  }

  private async use<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
    const r = await restingUntil(kwKey(name));
    if (r) {
      this.notes.push(`${name}: ${r.reason}, resting until ${new Date(r.until).toISOString()}`);
      return null;
    }
    try {
      const res = await fn();
      void recordUse(kwKey(name), { ok: true });
      return res;
    } catch (err) {
      const v = keywordRestMs(name, err, freeKeywordDeps.now());
      logger.warn({ service: name, reason: v.reason, err: (err as Error).message }, 'keywords: service failed, trying the next one');
      void recordUse(kwKey(name), { ok: false, error: `${v.reason}: ${(err as Error).message}` });
      await rest(kwKey(name), v.restMs, v.reason);
      this.notes.push(`${name}: ${v.reason}`);
      return null;
    }
  }

  async getKeywordMetrics(keywords: string[], options: KeywordMetricsOptions): Promise<KeywordMetricResult[]> {
    const target = options.target;
    const norms = [...new Set(keywords.map(normalizeKeyword).filter(Boolean))];
    const obs = await loadObservations(norms, target);
    const ttl = config.research.keywords.ttlDays * 86_400_000;
    const now = freeKeywordDeps.now();
    const fresh = (k: string, pick: (o: StoredObservation) => boolean) => !options.force && (obs.get(k) ?? []).some((o) => pick(o) && now - Date.parse(o.measuredAt) < ttl);
    const hasGoogle = (k: string) => fresh(k, (o) => isGoogleSource(o.source));
    const add = (rows: StoredObservation[]) => {
      for (const r of rows) {
        const list = (obs.get(r.keyword) ?? obs.set(r.keyword, []).get(r.keyword)!).filter((o) => o.source !== r.source);
        list.push(r);
        obs.set(r.keyword, list);
      }
    };

    for (const m of this.members) {
      if (!m.configured()) continue;
      const pending = norms.filter((k) => !hasGoogle(k) && (m.name === 'bing' ? !fresh(k, (o) => o.source === 'bing') : googleAsks(k)));
      if (!pending.length) continue;
      for (let i = 0; i < pending.length; i += m.batch) {
        const part = pending.slice(i, i + m.batch);
        const rows = await this.use(m.name, () => m.volumes(part, target));
        if (!rows) break;
        await saveObservations(rows, target).catch((e) => logger.warn({ err: (e as Error).message }, 'keyword volumes not saved'));
        add(rows);
      }
    }

    const ratio = (await bingRatio(target)).ratio;
    return keywords.map((raw) => {
      const k = normalizeKeyword(raw);
      const list = obs.get(k) ?? [];
      const c = combine(list, ratio);
      const best = list.find((o) => o.source === c.source) ?? null;
      return {
        keyword: raw,
        searchVolume: c.searchVolume,
        keywordDifficulty: null,
        cpc: best?.cpc ?? null,
        competition: best?.competition ?? null,
        trend: (best?.monthly ?? []).map((x) => x.searches ?? 0),
        source: providerOf(c.source),
        retrievedAt: best?.measuredAt ?? null,
        volume: c.volume,
        tail: tailOf(k),
      };
    });
  }

  async getKeywordSuggestions(req: KeywordResearchRequest): Promise<KeywordSuggestion[]> {
    const seeds = [...new Set(req.seeds.map(normalizeKeyword).filter(Boolean))];
    const seen = new Set(seeds);
    const out: KeywordSuggestion[] = [];
    const push = (k: string, source: ProviderName, seed?: string) => {
      if (!k || seen.has(k) || !isUsableKeyword(k)) return;
      seen.add(k);
      out.push({ keyword: k, source, seed, kind: isQuestion(k) ? 'question' : tailOf(k) === 'long' ? 'long_tail' : 'related' });
    };
    const enough = () => out.length >= req.limit;

    for (const name of this.ideaOrder) {
      if (enough() || !seeds.length) break;
      if (name === 'googleads') {
        const ads = this.members.find((m) => m.name === 'googleads') ?? freeKeywordDeps.build('googleads');
        if (!ads.configured()) continue;
        const res = await this.use('googleads', () => (ads as GoogleAdsSource).ideas(seeds, req.target));
        if (!res) continue;
        // ideas come with Google's figures: kept, so the volume lookup later costs nothing
        await saveObservations(res.observations, req.target).catch(() => undefined);
        for (const k of res.suggestions) push(k, 'googleads');
      } else if (name === 'bing') {
        const bing = freeKeywordDeps.build('bing') as BingSource;
        if (!bing.configured()) continue;
        for (const seed of seeds.slice(0, 10)) {
          if (enough()) break;
          const res = await this.use('bing', () => bing.related(seed, req.target));
          if (!res) break;
          for (const k of res) push(k, 'bing', seed);
        }
      } else {
        const s = freeKeywordDeps.suggest(name);
        let budget = config.research.keywords.suggestMaxRequests;
        const perSeed = Math.max(1, Math.floor(budget / seeds.length));
        outer: for (const seed of seeds) {
          for (const q of SuggestSource.queries(seed).slice(0, perSeed)) {
            if (enough() || budget <= 0) break outer;
            budget -= 1;
            const res = await this.use(name, () => s.suggest(q, req.target));
            if (!res) break outer;
            for (const k of res) push(k, name, seed);
            await freeKeywordDeps.sleep(150);
          }
        }
      }
    }
    return out.slice(0, req.limit);
  }
}

/** For the status page: order, what is missing, what rests, today's use, and what is stored. No network calls. */
export async function freeKeywordStatus() {
  const order = config.research.keywords.chain.filter((n): n is VolumeSourceName => (VOLUME_SOURCES as string[]).includes(n));
  const ideas = config.research.keywords.ideasChain.filter((n): n is IdeaSourceName => (IDEA_SOURCES as string[]).includes(n));
  const names = [...new Set<string>([...order, ...ideas])];
  const h = await healthOf(names.map(kwKey));
  const one = (n: VolumeSourceName | IdeaSourceName) => {
    const x = h.get(kwKey(n))!;
    const src = n === 'google_suggest' || n === 'ddg_suggest' ? null : freeKeywordDeps.build(n);
    const configured = src ? src.configured() : true;
    const missing = configured ? null : src instanceof GoogleAdsSource ? src.missing() : KEY_VAR[n];
    return { name: n, configured, missing, restingUntil: x.restingUntil, reason: x.reason, today: { requests: x.today.requests, failures: x.today.failures, lastError: x.today.lastError }, free: FREE_KEYWORD_NOTES[n] };
  };
  return { selected: config.research.provider === 'free', volumes: order.map(one), ideas: ideas.map(one) };
}

// ------------------------------------------------------------------------------------------------ API helpers
/** Volumes for a list of keywords: stored figures, or (fetch=true) the free services asked for the missing ones. */
export async function keywordLookup(body: { keywords: string[]; fetch: boolean; country: string; language: string }) {
  const target = { country: body.country, language: body.language };
  if (!body.fetch) return { fetched: false, ...(await lookupVolumes(body.keywords, target)) };
  const chain = new FreeKeywordChain();
  const res = await chain.getKeywordMetrics(body.keywords, { target });
  return {
    fetched: true,
    ratio: await bingRatio(target),
    notes: chain.notes,
    keywords: res.map((r) => ({ keyword: normalizeKeyword(r.keyword), tail: r.tail ?? tailOf(r.keyword), searchVolume: r.searchVolume, source: r.volume?.observations.length ? r.source : null, volume: r.volume })),
  };
}

/** Ideas for page and blog planning: long-tail and question keywords from the seeds, with volumes when asked. */
export async function keywordIdeas(body: { seeds: string[]; limit: number; volumes: boolean; country: string; language: string }) {
  const target = { country: body.country, language: body.language };
  const chain = new FreeKeywordChain();
  const ideas = await chain.getKeywordSuggestions({ seeds: body.seeds, target, limit: body.limit });
  const all = [...body.seeds.map(normalizeKeyword), ...ideas.map((i) => i.keyword)];
  const metrics = body.volumes ? await chain.getKeywordMetrics(all, { target }) : null;
  const byKw = new Map((metrics ?? []).map((m) => [normalizeKeyword(m.keyword), m]));
  const kindOf = new Map(ideas.map((i) => [i.keyword, i]));
  const rows = all.map((k) => {
    const m = byKw.get(k);
    const i = kindOf.get(k);
    return { keyword: k, kind: i?.kind ?? 'seed', from: i?.source ?? 'seed', seed: i?.seed ?? null, tail: tailOf(k), searchVolume: m?.searchVolume ?? null, volume: m?.volume ?? null };
  });
  const tails = { short: rows.filter((r) => r.tail === 'short').length, medium: rows.filter((r) => r.tail === 'medium').length, long: rows.filter((r) => r.tail === 'long').length };
  return { target, ideas: rows, tails, notes: chain.notes };
}
