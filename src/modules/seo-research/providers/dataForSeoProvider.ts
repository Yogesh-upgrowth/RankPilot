import { z } from 'zod';
import { config } from '../../../config';
import type { CompetitorKeyword, KeywordMetricResult, KeywordSuggestion, SerpResearchResult, SerpResult, TargetMarket } from '../types';
import { normalizeKeyword } from '../utils/keywordNormalizer';
import { hostOf } from '../utils/text';
import { requestJson, type HttpOptions } from './http';
import { ProviderError, type CompetitorProvider, type KeywordProvider, type SerpProvider } from './interfaces';

/**
 * DataForSEO adapter (keyword suggestions, metrics, SERP, ranked keywords).
 *
 * NOT VERIFIED AGAINST THE LIVE API: it was written from DataForSEO's v3 documentation as understood at
 * implementation time and is tested only against mocked HTTP. Responses are parsed defensively (everything optional,
 * unknown fields ignored); a field that is absent becomes `null`, never a fabricated number. Only used when
 * SEO_RESEARCH_PROVIDER=dataforseo and credentials are set.
 */
const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States', GB: 'United Kingdom', UK: 'United Kingdom', CA: 'Canada', AU: 'Australia', IN: 'India', DE: 'Germany', FR: 'France',
  ES: 'Spain', IT: 'Italy', NL: 'Netherlands', BR: 'Brazil', MX: 'Mexico', JP: 'Japan', SG: 'Singapore', AE: 'United Arab Emirates', ZA: 'South Africa',
};

export function locationName(target: TargetMarket): string {
  const name = target.location ?? COUNTRY_NAMES[target.country.toUpperCase()];
  if (!name) throw new ProviderError(`Unsupported country "${target.country}" for DataForSEO; pass target.location (e.g. "United States")`, 'dataforseo', false);
  return name;
}

const num = z.number().nullish().catch(null);
const envelope = z
  .object({
    status_code: z.number().optional(),
    status_message: z.string().optional(),
    tasks: z
      .array(
        z
          .object({
            status_code: z.number().optional(),
            status_message: z.string().optional(),
            result: z.array(z.unknown()).nullish(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

function firstTask(provider: string, raw: unknown): { result: unknown[]; cost: number | null } {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) throw new ProviderError(`${provider} returned an unexpected response shape`, provider, false);
  const task = parsed.data.tasks?.[0];
  if (!task) throw new ProviderError(`${provider} returned no tasks`, provider, false);
  if (task.status_code !== undefined && task.status_code !== 20000) {
    throw new ProviderError(`${provider} task failed: ${task.status_message ?? task.status_code}`, provider, false);
  }
  // the price DataForSEO itself charged for this task (USD), when it reports one
  const cost = typeof (task as { cost?: unknown }).cost === 'number' ? ((task as { cost: number }).cost) : null;
  return { result: task.result ?? [], cost };
}

function firstResult(provider: string, raw: unknown): unknown[] {
  return firstTask(provider, raw).result;
}

const monthly = z.array(z.object({ search_volume: num }).passthrough()).nullish().catch(null);
const keywordInfo = z
  .object({ search_volume: num, cpc: num, competition: z.union([z.number(), z.string()]).nullish().catch(null), monthly_searches: monthly })
  .passthrough();

function competition01(v: number | string | null | undefined): number | null {
  if (typeof v === 'number') return v >= 0 && v <= 1 ? v : null;
  return null; // categorical strings ("LOW"/"HIGH") are not converted to a made-up number
}

function infoToMetrics(keyword: string, info: z.infer<typeof keywordInfo> | undefined, kd: number | null): KeywordMetricResult {
  if (!info && kd === null) return { keyword, searchVolume: null, keywordDifficulty: null, cpc: null, competition: null, trend: [], source: null, retrievedAt: null };
  return {
    keyword,
    searchVolume: info?.search_volume ?? null,
    keywordDifficulty: kd,
    cpc: info?.cpc ?? null,
    competition: competition01(info?.competition),
    trend: (info?.monthly_searches ?? []).map((m) => m.search_volume ?? 0),
    source: 'dataforseo',
    retrievedAt: new Date().toISOString(),
  };
}

abstract class DataForSeoBase {
  readonly name = 'dataforseo' as const;
  readonly cacheable = true;
  constructor(protected readonly http: HttpOptions = {}) {}

  get costPerRequestUsd(): number | null {
    return config.research.dataforseo.usdPerRequest ?? null;
  }

  protected async post(path: string, body: unknown): Promise<unknown[]> {
    return (await this.postTask(path, body)).result;
  }

  protected async postTask(path: string, body: unknown): Promise<{ result: unknown[]; cost: number | null }> {
    return firstTask('dataforseo', await this.postRaw(path, body));
  }

  protected async postRaw(path: string, body: unknown): Promise<unknown> {
    const { username, password, baseUrl } = config.research.dataforseo;
    if (!username || !password) throw new ProviderError('DataForSEO credentials are not configured', 'dataforseo', false);
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    return requestJson('dataforseo', `${baseUrl}${path}`, { method: 'POST', headers: { authorization: `Basic ${auth}` }, body }, this.http);
  }
}

/** Google Ads search volumes only (one task of up to 1,000 keywords), for the free keyword chain's one-time credit. */
export class DataForSeoVolumes extends DataForSeoBase {
  async volumes(keywords: string[], target: TargetMarket): Promise<{ keyword: string; searchVolume: number | null; cpc: number | null; competitionIndex: number | null; monthly: { year: number; month: number; searches: number | null }[] }[]> {
    const raw = (await this.postRaw('/v3/keywords_data/google_ads/search_volume/live', [{ keywords, location_name: locationName(target), language_code: target.language }])) as { status_code?: number; status_message?: string; tasks?: { status_code?: number; status_message?: string }[] };
    // 402xx: the balance is used up (the free credit included); reported as 402 so the chain rests it
    const code = raw?.tasks?.[0]?.status_code ?? raw?.status_code;
    if (typeof code === 'number' && code >= 40200 && code < 40300) throw new ProviderError(`dataforseo: ${raw?.tasks?.[0]?.status_message ?? raw?.status_message ?? 'payment required'}`, 'dataforseo', false, 402);
    const items = firstResult('dataforseo', raw);
    const row = z
      .object({ keyword: z.string(), search_volume: num, cpc: num, competition_index: num, monthly_searches: z.array(z.object({ year: num, month: num, search_volume: num }).passthrough()).nullish().catch(null) })
      .passthrough();
    const out = [];
    for (const it of items) {
      const p = row.safeParse(it);
      if (!p.success) continue;
      out.push({
        keyword: p.data.keyword,
        searchVolume: p.data.search_volume ?? null,
        cpc: p.data.cpc ?? null,
        competitionIndex: p.data.competition_index ?? null,
        monthly: (p.data.monthly_searches ?? []).filter((m) => m.year && m.month).map((m) => ({ year: m.year!, month: m.month!, searches: m.search_volume ?? null })),
      });
    }
    return out;
  }
}

export class DataForSeoKeywordProvider extends DataForSeoBase implements KeywordProvider {
  async getKeywordSuggestions(req: { seeds: string[]; target: TargetMarket; limit: number }): Promise<KeywordSuggestion[]> {
    const out: KeywordSuggestion[] = [];
    const perSeed = Math.max(1, Math.ceil(req.limit / Math.max(1, req.seeds.length)));
    for (const seed of req.seeds) {
      const result = await this.post('/v3/dataforseo_labs/google/keyword_suggestions/live', [
        { keyword: seed, location_name: locationName(req.target), language_code: req.target.language, limit: perSeed },
      ]);
      const items = z.object({ items: z.array(z.object({ keyword: z.string().optional() }).passthrough()).nullish() }).passthrough().safeParse(result[0]);
      for (const it of items.success ? (items.data.items ?? []) : []) {
        if (it.keyword) out.push({ keyword: it.keyword, source: 'dataforseo', seed, kind: 'related' });
      }
    }
    return out.slice(0, req.limit);
  }

  async getKeywordMetrics(keywords: string[], opts: { target: TargetMarket }): Promise<KeywordMetricResult[]> {
    if (keywords.length === 0) return [];
    const loc = { location_name: locationName(opts.target), language_code: opts.target.language };
    const volumeRes = await this.post('/v3/keywords_data/google_ads/search_volume/live', [{ keywords, ...loc }]);
    const byKeyword = new Map<string, z.infer<typeof keywordInfo>>();
    for (const r of volumeRes) {
      const p = keywordInfo.extend({ keyword: z.string().optional() }).safeParse(r);
      if (p.success && p.data.keyword) byKeyword.set(normalizeKeyword(p.data.keyword), p.data);
    }
    // Difficulty is a separate (separately billed) endpoint; a failure there must not discard the volume data.
    const kd = new Map<string, number>();
    try {
      const kdRes = await this.post('/v3/dataforseo_labs/google/bulk_keyword_difficulty/live', [{ keywords, ...loc }]);
      const p = z
        .object({ items: z.array(z.object({ keyword: z.string().optional(), keyword_difficulty: num }).passthrough()).nullish() })
        .passthrough()
        .safeParse(kdRes[0]);
      for (const it of p.success ? (p.data.items ?? []) : []) {
        if (it.keyword && typeof it.keyword_difficulty === 'number') kd.set(normalizeKeyword(it.keyword), it.keyword_difficulty);
      }
    } catch {
      /* keep volume data, difficulty stays null */
    }
    return keywords.map((k) => infoToMetrics(k, byKeyword.get(normalizeKeyword(k)), kd.get(normalizeKeyword(k)) ?? null));
  }
}

const serpItem = z
  .object({
    type: z.string().optional(),
    rank_absolute: num,
    rank_group: num,
    title: z.string().nullish().catch(null),
    url: z.string().nullish().catch(null),
    domain: z.string().nullish().catch(null),
    description: z.string().nullish().catch(null),
    items: z.array(z.unknown()).nullish().catch(null),
  })
  .passthrough();

export class DataForSeoSerpProvider extends DataForSeoBase implements SerpProvider {
  async getSearchResults(req: { keyword: string; target: TargetMarket; depth: number }): Promise<SerpResearchResult> {
    const { result, cost } = await this.postTask('/v3/serp/google/organic/live/advanced', [
      { keyword: req.keyword, location_name: locationName(req.target), language_code: req.target.language, depth: req.depth },
    ]);
    const top = z.object({ items: z.array(z.unknown()).nullish(), check_url: z.string().nullish().catch(null) }).passthrough().safeParse(result[0]);
    const items = top.success ? (top.data.items ?? []) : [];
    const checkUrl = top.success && top.data.check_url && /^https:\/\/www\.google\./.test(top.data.check_url) ? top.data.check_url : null;
    const results: SerpResult[] = [];
    const questions: string[] = [];
    const related: string[] = [];
    const features = new Set<string>();
    let featured: SerpResearchResult['featuredSnippet'] = null;

    for (const raw of items) {
      const p = serpItem.safeParse(raw);
      if (!p.success) continue;
      const it = p.data;
      if (it.type) features.add(it.type);
      if (it.type === 'organic' && it.url && it.title) {
        results.push({ position: it.rank_group ?? it.rank_absolute ?? results.length + 1, title: it.title, url: it.url, domain: (it.domain ?? hostOf(it.url) ?? '').replace(/^www\./, ''), snippet: it.description ?? null, type: 'organic' });
      } else if (it.type === 'featured_snippet' && it.url) {
        featured = { url: it.url, title: it.title ?? '', text: it.description ?? null };
      } else if (it.type === 'people_also_ask') {
        for (const q of it.items ?? []) {
          const t = z.object({ title: z.string().optional() }).passthrough().safeParse(q);
          if (t.success && t.data.title) questions.push(t.data.title);
        }
      } else if (it.type === 'related_searches') {
        // documented as strings; objects with a title are accepted too, so a shape change does not silently drop them
        for (const q of it.items ?? []) {
          if (typeof q === 'string') related.push(q);
          else if (q && typeof (q as { title?: unknown }).title === 'string') related.push((q as { title: string }).title);
        }
      }
    }
    return {
      keyword: req.keyword,
      searchEngine: 'google',
      country: req.target.country,
      language: req.target.language,
      location: req.target.location ?? null,
      results: results.sort((a, b) => a.position - b.position),
      featuredSnippet: featured,
      relatedQuestions: questions,
      relatedSearches: related,
      serpFeatures: [...features],
      source: 'dataforseo',
      retrievedAt: new Date().toISOString(),
      checkUrl,
      costUsd: cost,
    };
  }
}

export class DataForSeoCompetitorProvider extends DataForSeoBase implements CompetitorProvider {
  async getCompetitorKeywords(req: { domain: string; target: TargetMarket; limit: number }): Promise<CompetitorKeyword[]> {
    const result = await this.post('/v3/dataforseo_labs/google/ranked_keywords/live', [
      { target: req.domain, location_name: locationName(req.target), language_code: req.target.language, limit: req.limit },
    ]);
    const parsed = z
      .object({
        items: z
          .array(
            z
              .object({
                keyword_data: z.object({ keyword: z.string().optional(), keyword_info: z.object({ search_volume: num }).passthrough().nullish() }).passthrough().nullish(),
                ranked_serp_element: z.object({ serp_item: z.object({ rank_group: num, url: z.string().nullish() }).passthrough().nullish() }).passthrough().nullish(),
              })
              .passthrough(),
          )
          .nullish(),
      })
      .passthrough()
      .safeParse(result[0]);
    const now = new Date().toISOString();
    const out: CompetitorKeyword[] = [];
    for (const it of parsed.success ? (parsed.data.items ?? []) : []) {
      const keyword = it.keyword_data?.keyword;
      if (!keyword) continue;
      out.push({
        domain: req.domain,
        keyword,
        position: it.ranked_serp_element?.serp_item?.rank_group ?? null,
        url: it.ranked_serp_element?.serp_item?.url ?? null,
        searchVolume: it.keyword_data?.keyword_info?.search_volume ?? null,
        source: 'dataforseo',
        retrievedAt: now,
      });
    }
    return out;
  }
}
