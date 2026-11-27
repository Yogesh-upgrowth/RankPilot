import { config } from '../../../config';
import type {
  CompetitorKeyword,
  CompetitorResearchRequest,
  KeywordMetricResult,
  KeywordMetricsOptions,
  KeywordResearchRequest,
  KeywordSuggestion,
  ProviderUsageEntry,
  SerpResearchRequest,
  SerpResearchResult,
} from '../types';
import { hashKey, normalizeKeyword } from '../utils/keywordNormalizer';
import type { CompetitorProvider, KeywordProvider, OwnedSiteProvider, OwnedSiteQuery, ProviderBase, ResearchProviders, SerpProvider } from './interfaces';

export interface CacheStore {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlMs: number, meta: { provider: string; kind: string }): Promise<void>;
}

export class MemoryCacheStore implements CacheStore {
  private readonly m = new Map<string, { v: unknown; exp: number }>();
  async get<T>(key: string): Promise<T | null> {
    const e = this.m.get(key);
    if (!e || e.exp < Date.now()) return null;
    return e.v as T;
  }
  async set(key: string, value: unknown, ttlMs: number): Promise<void> {
    this.m.set(key, { v: value, exp: Date.now() + ttlMs });
  }
  get size() {
    return this.m.size;
  }
}

/** Counts real provider requests, cache hits and failures per provider+kind, and estimates cost only from a configured price. */
export class UsageTracker {
  private readonly entries = new Map<string, ProviderUsageEntry & { priced: boolean }>();

  private entry(p: ProviderBase, kind: ProviderUsageEntry['kind']) {
    const key = `${p.name}:${kind}`;
    let e = this.entries.get(key);
    if (!e) {
      e = { provider: p.name, kind, requests: 0, cacheHits: 0, failures: 0, estimatedCostUsd: null, priced: p.costPerRequestUsd !== null };
      this.entries.set(key, e);
    }
    return e;
  }

  request(p: ProviderBase, kind: ProviderUsageEntry['kind'], n = 1) {
    const e = this.entry(p, kind);
    e.requests += n;
    if (p.costPerRequestUsd !== null) e.estimatedCostUsd = (e.estimatedCostUsd ?? 0) + n * p.costPerRequestUsd;
  }
  cacheHit(p: ProviderBase, kind: ProviderUsageEntry['kind'], n = 1) {
    this.entry(p, kind).cacheHits += n;
  }
  failure(p: ProviderBase, kind: ProviderUsageEntry['kind']) {
    this.entry(p, kind).failures += 1;
  }
  summary(): ProviderUsageEntry[] {
    return [...this.entries.values()].map(({ priced: _p, ...e }) => ({ ...e, estimatedCostUsd: e.estimatedCostUsd === null ? null : Number(e.estimatedCostUsd.toFixed(6)) }));
  }
  totalRequests() {
    return [...this.entries.values()].reduce((s, e) => s + e.requests, 0);
  }
  totalCostUsd(): number | null {
    const all = [...this.entries.values()].filter((e) => e.requests > 0);
    if (all.some((e) => e.estimatedCostUsd === null)) return null; // some usage has no configured price -> total unknown
    return Number(all.reduce((s, e) => s + (e.estimatedCostUsd ?? 0), 0).toFixed(6));
  }
}

const DAY = 86400000;
const BATCH = 500;

export interface InstrumentDeps {
  tracker: UsageTracker;
  cache: CacheStore;
  /** Hard ceiling on real SERP requests per run. Cache hits are free and do not count. */
  maxSerpRequests?: number;
}

/**
 * Wraps providers with: result caching (per keyword for metrics), batching, request counting/cost, and a SERP budget.
 * Providers flagged `cacheable:false` (the mock) bypass the cache so synthetic data never persists next to real data.
 * Retries and timeouts live in the adapters' HTTP helper so budgets are not multiplied.
 */
export function instrumentProviders(providers: ResearchProviders, deps: InstrumentDeps): ResearchProviders {
  const { tracker, cache } = deps;
  const out: ResearchProviders = {};
  let serpRequests = 0;
  const maxSerp = deps.maxSerpRequests ?? config.research.maxSerpRequests;

  if (providers.keyword) {
    const p = providers.keyword;
    const metricsTtl = config.research.cacheTtlDaysMetrics * DAY;
    const inflight = new Map<string, Promise<KeywordMetricResult[]>>();
    out.keyword = {
      name: p.name,
      cacheable: p.cacheable,
      costPerRequestUsd: p.costPerRequestUsd,
      async getKeywordSuggestions(req: KeywordResearchRequest): Promise<KeywordSuggestion[]> {
        // the limit is not part of the key: a cached list that is long enough serves any smaller limit for free
        const key = `kwsug:${p.name}:${hashKey(req.target.country, req.target.language, req.target.location, ...[...req.seeds].map(normalizeKeyword).sort())}`;
        if (p.cacheable) {
          const hit = await cache.get<{ limit: number; items: KeywordSuggestion[] }>(key);
          if (hit && (hit.items.length >= req.limit || hit.limit >= req.limit)) {
            tracker.cacheHit(p, 'keyword_suggestions');
            return hit.items.slice(0, req.limit);
          }
        }
        try {
          tracker.request(p, 'keyword_suggestions');
          const res = await p.getKeywordSuggestions(req);
          if (p.cacheable) await cache.set(key, { limit: req.limit, items: res }, metricsTtl, { provider: p.name, kind: 'keyword_suggestions' });
          return res;
        } catch (err) {
          tracker.failure(p, 'keyword_suggestions');
          throw err;
        }
      },
      async getKeywordMetrics(keywords: string[], opts: KeywordMetricsOptions): Promise<KeywordMetricResult[]> {
        // never ask for the same keyword twice in one call
        const unique = [...new Map(keywords.map((k) => [normalizeKeyword(k), k])).entries()];
        const results = new Map<string, KeywordMetricResult>();
        const misses: [string, string][] = [];
        for (const [norm, raw] of unique) {
          const key = `kwm:${p.name}:${hashKey(opts.target.country, opts.target.language, opts.target.location, norm)}`;
          const hit = p.cacheable && !opts.force ? await cache.get<KeywordMetricResult>(key) : null;
          if (hit) {
            results.set(norm, { ...hit, keyword: raw });
            tracker.cacheHit(p, 'keyword_metrics');
          } else misses.push([norm, raw]);
        }
        for (let i = 0; i < misses.length; i += BATCH) {
          const batch = misses.slice(i, i + BATCH);
          const batchKey = hashKey(...batch.map(([n]) => n), opts.target.country);
          let pending = inflight.get(batchKey);
          if (!pending) {
            tracker.request(p, 'keyword_metrics');
            pending = p.getKeywordMetrics(batch.map(([, raw]) => raw), opts).finally(() => inflight.delete(batchKey));
            inflight.set(batchKey, pending);
          }
          let res: KeywordMetricResult[];
          try {
            res = await pending;
          } catch (err) {
            tracker.failure(p, 'keyword_metrics');
            throw err;
          }
          for (const r of res) {
            const norm = normalizeKeyword(r.keyword);
            results.set(norm, r);
            // only cache real answers; "provider returned nothing" is not cached so a later run can retry
            if (p.cacheable && r.source !== null) {
              await cache.set(`kwm:${p.name}:${hashKey(opts.target.country, opts.target.language, opts.target.location, norm)}`, r, metricsTtl, { provider: p.name, kind: 'keyword_metrics' });
            }
          }
        }
        return keywords.map((k) => results.get(normalizeKeyword(k)) ?? { keyword: k, searchVolume: null, keywordDifficulty: null, cpc: null, competition: null, trend: [], source: null, retrievedAt: null });
      },
    } satisfies KeywordProvider;
  }

  if (providers.serp) {
    const p = providers.serp;
    const ttl = config.research.cacheTtlDaysSerp * DAY;
    out.serp = {
      name: p.name,
      cacheable: p.cacheable,
      costPerRequestUsd: p.costPerRequestUsd,
      async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
        const key = `serp:${p.name}:${hashKey(normalizeKeyword(req.keyword), req.target.country, req.target.language, req.target.location, req.depth)}`;
        if (p.cacheable && !req.force) {
          const hit = await cache.get<SerpResearchResult>(key);
          if (hit) {
            tracker.cacheHit(p, 'serp');
            return hit;
          }
        }
        if (serpRequests >= maxSerp) throw new Error(`SERP request budget exhausted (max ${maxSerp} per run)`);
        serpRequests += 1;
        try {
          tracker.request(p, 'serp');
          const res = await p.getSearchResults(req);
          if (p.cacheable) await cache.set(key, res, ttl, { provider: p.name, kind: 'serp' });
          return res;
        } catch (err) {
          tracker.failure(p, 'serp');
          throw err;
        }
      },
    } satisfies SerpProvider;
  }

  if (providers.competitor) {
    const p = providers.competitor;
    const ttl = config.research.cacheTtlDaysMetrics * DAY;
    out.competitor = {
      name: p.name,
      cacheable: p.cacheable,
      costPerRequestUsd: p.costPerRequestUsd,
      async getCompetitorKeywords(req: CompetitorResearchRequest): Promise<CompetitorKeyword[]> {
        const key = `comp:${p.name}:${hashKey(req.domain, req.target.country, req.target.language, req.target.location)}`;
        if (p.cacheable && !req.force) {
          const hit = await cache.get<{ limit: number; items: CompetitorKeyword[] }>(key);
          if (hit && (hit.items.length >= req.limit || hit.limit >= req.limit)) {
            tracker.cacheHit(p, 'competitor_keywords');
            return hit.items.slice(0, req.limit);
          }
        }
        try {
          tracker.request(p, 'competitor_keywords');
          const res = await p.getCompetitorKeywords(req);
          if (p.cacheable) await cache.set(key, { limit: req.limit, items: res }, ttl, { provider: p.name, kind: 'competitor_keywords' });
          return res;
        } catch (err) {
          tracker.failure(p, 'competitor_keywords');
          throw err;
        }
      },
    } satisfies CompetitorProvider;
  }

  if (providers.ownedSite) {
    const p = providers.ownedSite;
    out.ownedSite = {
      name: p.name,
      cacheable: false,
      costPerRequestUsd: p.costPerRequestUsd,
      async getOwnedSiteQueries(req): Promise<OwnedSiteQuery[]> {
        try {
          tracker.request(p, 'owned_site_performance');
          return await p.getOwnedSiteQueries(req);
        } catch (err) {
          tracker.failure(p, 'owned_site_performance');
          throw err;
        }
      },
    } satisfies OwnedSiteProvider;
  }
  return out;
}
