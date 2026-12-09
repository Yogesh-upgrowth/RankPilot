import { z } from 'zod';
import { config } from '../../../config';
import { logger } from '../../../shared/logger';
import { healthOf, recordUse, rest, restingUntil } from '../../../shared/quota/serviceHealth';
import type { ProviderName, SerpResearchRequest, SerpResearchResult, SerpResult, TargetMarket } from '../types';
import { hashKey, normalizeKeyword } from '../utils/keywordNormalizer';
import { hostOf } from '../utils/text';
import { recordSerp, recordSerpCrossCheck } from '../../verification/ledger';
import { requestJson, type HttpOptions } from './http';
import { ProviderError, type SerpProvider } from './interfaces';

/**
 * Google results at ₹0: several services that each give some searches for free, tried in order (SERP_CHAIN). One that
 * is out of searches, refuses the key or is down rests, and the next one answers. Responses are untrusted and parsed
 * defensively; nothing is invented when a field is missing.
 */
export type FreeSerpName = 'serper' | 'serpapi' | 'searxng' | 'brave';
export const FREE_SERP_NAMES: FreeSerpName[] = ['serper', 'serpapi', 'searxng', 'brave'];

const str = z.string().nullish().catch(null);
const pos = z.number().nullish().catch(null);
const GOOGLE_DOMAIN: Record<string, string> = { IN: 'google.co.in', GB: 'google.co.uk', UK: 'google.co.uk', AU: 'google.com.au', CA: 'google.ca', AE: 'google.ae', SG: 'google.com.sg' };
const gl = (t: TargetMarket) => t.country.toLowerCase();
const cleanDomain = (url: string) => (hostOf(url) ?? '').replace(/^www\./, '');

function result(name: FreeSerpName, req: SerpResearchRequest, items: { title?: string | null; url?: string | null; snippet?: string | null; position?: number | null }[], extra: Partial<SerpResearchResult> = {}): SerpResearchResult {
  const results: SerpResult[] = [];
  for (const it of items) {
    if (!it.url || !it.title || !/^https?:\/\//i.test(it.url)) continue;
    results.push({ position: it.position && it.position > 0 ? it.position : results.length + 1, title: it.title, url: it.url, domain: cleanDomain(it.url), snippet: it.snippet ?? null, type: 'organic' });
  }
  return {
    keyword: req.keyword,
    searchEngine: name === 'brave' ? 'brave' : 'google',
    country: req.target.country,
    language: req.target.language,
    location: req.target.location ?? null,
    results: results.sort((a, b) => a.position - b.position).slice(0, req.depth),
    featuredSnippet: null,
    relatedQuestions: [],
    relatedSearches: [],
    serpFeatures: [],
    source: name,
    retrievedAt: new Date().toISOString(),
    ...extra,
  };
}

abstract class FreeSerpBase implements SerpProvider {
  abstract readonly name: FreeSerpName;
  readonly cacheable = true;
  readonly costPerRequestUsd = 0;
  constructor(protected readonly http: HttpOptions = { retries: 0 }) {}
  abstract configured(): boolean;
  abstract getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult>;
}

/** serper.dev: POST /search with X-API-KEY. 2,500 free searches once, no card. */
export class SerperProvider extends FreeSerpBase {
  readonly name = 'serper' as const;
  configured = () => Boolean(config.research.serp.serperKey);
  async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
    const raw = await requestJson('serper', 'https://google.serper.dev/search', { method: 'POST', headers: { 'X-API-KEY': config.research.serp.serperKey ?? '' }, body: { q: req.keyword, gl: gl(req.target), hl: req.target.language, num: Math.min(100, Math.max(10, req.depth)), ...(req.target.location ? { location: req.target.location } : {}) } }, this.http);
    const p = z
      .object({
        organic: z.array(z.object({ title: str, link: str, snippet: str, position: pos }).passthrough()).nullish().catch(null),
        peopleAlsoAsk: z.array(z.object({ question: str }).passthrough()).nullish().catch(null),
        relatedSearches: z.array(z.object({ query: str }).passthrough()).nullish().catch(null),
        answerBox: z.object({ title: str, link: str, snippet: str, answer: str }).passthrough().nullish().catch(null),
        knowledgeGraph: z.unknown().optional(),
      })
      .passthrough()
      .parse(raw ?? {});
    const features = ['organic', p.answerBox ? 'answer_box' : '', p.peopleAlsoAsk?.length ? 'people_also_ask' : '', p.relatedSearches?.length ? 'related_searches' : '', p.knowledgeGraph ? 'knowledge_graph' : ''].filter(Boolean);
    return result(
      'serper',
      req,
      (p.organic ?? []).map((o) => ({ title: o.title, url: o.link, snippet: o.snippet, position: o.position })),
      {
        featuredSnippet: p.answerBox?.link ? { url: p.answerBox.link, title: p.answerBox.title ?? '', text: p.answerBox.snippet ?? p.answerBox.answer ?? null } : null,
        relatedQuestions: (p.peopleAlsoAsk ?? []).map((q) => q.question).filter((q): q is string => !!q),
        relatedSearches: (p.relatedSearches ?? []).map((q) => q.query).filter((q): q is string => !!q),
        serpFeatures: features,
      },
    );
  }
}

/** serpapi.com: GET /search.json?engine=google. 250 free searches a month, no card. */
export class SerpApiProvider extends FreeSerpBase {
  readonly name = 'serpapi' as const;
  configured = () => Boolean(config.research.serp.serpapiKey);
  async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
    const q = new URLSearchParams({ engine: 'google', q: req.keyword, gl: gl(req.target), hl: req.target.language, google_domain: GOOGLE_DOMAIN[req.target.country.toUpperCase()] ?? 'google.com', api_key: config.research.serp.serpapiKey ?? '' });
    if (req.target.location) q.set('location', req.target.location);
    const raw = await requestJson('serpapi', `https://serpapi.com/search.json?${q}`, { method: 'GET' }, this.http);
    const p = z
      .object({
        error: str,
        organic_results: z.array(z.object({ title: str, link: str, snippet: str, position: pos }).passthrough()).nullish().catch(null),
        related_questions: z.array(z.object({ question: str }).passthrough()).nullish().catch(null),
        related_searches: z.array(z.object({ query: str }).passthrough()).nullish().catch(null),
        answer_box: z.object({ title: str, link: str, snippet: str, answer: str }).passthrough().nullish().catch(null),
      })
      .passthrough()
      .parse(raw ?? {});
    // "Google hasn't returned any results for this query." is an answer; anything else in `error` is a failure.
    if (p.error && !/hasn't returned any results/i.test(p.error)) throw new ProviderError(`serpapi: ${p.error.slice(0, 120)}`, 'serpapi', false, /run out of searches|limit/i.test(p.error) ? 429 : 400);
    const features = ['organic', p.answer_box ? 'answer_box' : '', p.related_questions?.length ? 'people_also_ask' : '', p.related_searches?.length ? 'related_searches' : ''].filter(Boolean);
    return result(
      'serpapi',
      req,
      (p.organic_results ?? []).map((o) => ({ title: o.title, url: o.link, snippet: o.snippet, position: o.position })),
      {
        featuredSnippet: p.answer_box?.link ? { url: p.answer_box.link, title: p.answer_box.title ?? '', text: p.answer_box.snippet ?? p.answer_box.answer ?? null } : null,
        relatedQuestions: (p.related_questions ?? []).map((x) => x.question).filter((x): x is string => !!x),
        relatedSearches: (p.related_searches ?? []).map((x) => x.query).filter((x): x is string => !!x),
        serpFeatures: features,
      },
    );
  }
}

/** Splits https://user:pass@host into the address and a Basic auth header (fetch refuses credentials in a URL). */
export function searxngTarget(raw: string): { base: string; headers: Record<string, string> } {
  const u = new URL(raw);
  const headers: Record<string, string> = {};
  if (u.username || u.password) headers.authorization = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`;
  u.username = '';
  u.password = '';
  return { base: u.toString().replace(/\/$/, ''), headers };
}

/** Your own SearXNG (open source): GET /search?format=json. Free and unlimited, until Google asks it for a CAPTCHA. */
export class SearxngProvider extends FreeSerpBase {
  readonly name = 'searxng' as const;
  configured = () => Boolean(config.research.serp.searxngUrl);
  async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
    const { base, headers } = searxngTarget(config.research.serp.searxngUrl ?? '');
    const q = new URLSearchParams({ q: req.keyword, format: 'json', language: `${req.target.language}-${req.target.country.toUpperCase()}`, engines: config.research.serp.searxngEngines, pageno: '1', safesearch: '0' });
    const raw = await requestJson('searxng', `${base}/search?${q}`, { method: 'GET', headers }, this.http);
    const p = z
      .object({
        results: z.array(z.object({ title: str, url: str, content: str, positions: z.array(z.number()).nullish().catch(null) }).passthrough()).nullish().catch(null),
        suggestions: z.array(z.string()).nullish().catch(null),
        unresponsive_engines: z.array(z.unknown()).nullish().catch(null),
      })
      .passthrough()
      .parse(raw ?? {});
    const items = (p.results ?? []).map((r, i) => ({ title: r.title, url: r.url, snippet: r.content, position: r.positions?.[0] ?? i + 1 }));
    // Google blocking the instance shows up as no results plus an "unresponsive engine" (CAPTCHA, too many requests).
    if (!items.length && p.unresponsive_engines?.length) throw new ProviderError(`searxng: engine unresponsive (${JSON.stringify(p.unresponsive_engines[0]).slice(0, 80)})`, 'searxng', false, 429);
    return result('searxng', req, items, { relatedSearches: p.suggestions ?? [], serpFeatures: items.length ? ['organic'] : [] });
  }
}

/** Brave Search API (its own index, not Google). Free credit each month, but the plan needs a card: off unless listed. */
export class BraveProvider extends FreeSerpBase {
  readonly name = 'brave' as const;
  configured = () => Boolean(config.research.serp.braveKey);
  async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
    const q = new URLSearchParams({ q: req.keyword, country: req.target.country.toUpperCase(), search_lang: req.target.language, count: String(Math.min(20, req.depth)) });
    const raw = await requestJson('brave', `https://api.search.brave.com/res/v1/web/search?${q}`, { method: 'GET', headers: { 'X-Subscription-Token': config.research.serp.braveKey ?? '' } }, this.http);
    const p = z
      .object({ web: z.object({ results: z.array(z.object({ title: str, url: str, description: str }).passthrough()).nullish().catch(null) }).passthrough().nullish().catch(null) })
      .passthrough()
      .parse(raw ?? {});
    return result('brave', req, (p.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description })), { serpFeatures: ['organic'] });
  }
}

const KEY_VAR: Record<FreeSerpName, string> = { serper: 'SERPER_API_KEY', serpapi: 'SERPAPI_API_KEY', searxng: 'SEARXNG_URL', brave: 'BRAVE_SEARCH_API_KEY' };
const FREE: Record<FreeSerpName, string> = {
  serper: '2,500 free searches once (no card); then it rests for good.',
  serpapi: '250 free searches a month (no card), at most 50 an hour.',
  searxng: 'Your own open-source instance: no limit of its own, but Google may block it if it searches too often.',
  brave: 'About 1,000 searches a month from the free $5 credit, but a card is required: leave it out to stay at ₹0.',
};

export function buildFreeSerp(name: FreeSerpName, http?: HttpOptions): FreeSerpBase {
  if (name === 'serper') return new SerperProvider(http);
  if (name === 'serpapi') return new SerpApiProvider(http);
  if (name === 'searxng') return new SearxngProvider(http);
  return new BraveProvider(http);
}

const keyOf = (n: FreeSerpName) => `serp:${n}`;

/** How long to leave a search service alone after a failure (searches are scarce, so limits rest for a long time). */
export function serpRestMs(err: unknown): { reason: string; restMs: number } {
  const s = err instanceof ProviderError ? err.status : undefined;
  if (s === 429) return { reason: 'out of free searches or rate-limited', restMs: 60 * 60_000 };
  if (s === 402) return { reason: 'credits used up', restMs: 24 * 3600_000 };
  if (s === 401 || s === 403) return { reason: 'key rejected or credits used up', restMs: 6 * 3600_000 };
  if (s === 400) return { reason: 'request refused (400)', restMs: 60 * 60_000 };
  return { reason: 'unreachable or failed', restMs: 5 * 60_000 };
}

/** Replaceable in tests. */
export const freeSerpDeps = { build: buildFreeSerp };

/** The chain as one SerpProvider (SEO_RESEARCH_PROVIDER=free). */
export class FreeSerpChain implements SerpProvider {
  readonly name: ProviderName = 'free';
  readonly cacheable = true;
  readonly costPerRequestUsd = 0;
  private readonly members: FreeSerpBase[];
  constructor(order: string[] = config.research.serp.chain) {
    this.members = order.filter((n): n is FreeSerpName => (FREE_SERP_NAMES as string[]).includes(n)).map((n) => freeSerpDeps.build(n));
  }
  configured() {
    return this.members.some((m) => m.configured());
  }
  async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
    const skipped: string[] = [];
    for (const m of this.members) {
      if (!m.configured()) {
        skipped.push(`${m.name}: ${KEY_VAR[m.name]} is not set`);
        continue;
      }
      const r = await restingUntil(keyOf(m.name));
      if (r) {
        skipped.push(`${m.name}: ${r.reason}, resting until ${new Date(r.until).toISOString()}`);
        continue;
      }
      try {
        const res = await m.getSearchResults(req);
        void recordUse(keyOf(m.name), { ok: true });
        if (skipped.length) logger.info({ used: m.name, skipped }, 'search results: answered by a later service');
        await recordSerp(req.keyword, req.target, res);
        if (crossCheckDue(req.keyword)) await this.crossCheck(req, res, m.name);
        return res;
      } catch (err) {
        const v = serpRestMs(err);
        logger.warn({ service: m.name, reason: v.reason, err: (err as Error).message }, 'search results: service failed, trying the next one');
        void recordUse(keyOf(m.name), { ok: false, error: `${v.reason}: ${(err as Error).message}` });
        await rest(keyOf(m.name), v.restMs, v.reason);
        skipped.push(`${m.name}: ${v.reason}`);
      }
    }
    throw new ProviderError(`No free search-results service could answer. ${skipped.join('; ') || 'SERP_CHAIN is empty'}`, 'free', false, 429);
  }

  /** Asks one other service for the same search and records whether both see the same sites. Never fails the search. */
  private async crossCheck(req: SerpResearchRequest, first: SerpResearchResult, used: FreeSerpName): Promise<void> {
    for (const m of this.members) {
      if (m.name === used || m.name === 'brave' || !m.configured() || (await restingUntil(keyOf(m.name)))) continue;
      try {
        const second = await m.getSearchResults(req);
        void recordUse(keyOf(m.name), { ok: true });
        await recordSerpCrossCheck(req.keyword, req.target, first, second);
      } catch (err) {
        const v = serpRestMs(err);
        void recordUse(keyOf(m.name), { ok: false, error: `${v.reason}: ${(err as Error).message}` });
        await rest(keyOf(m.name), v.restMs, v.reason);
      }
      return;
    }
  }
}

/** One search in SERP_CROSSCHECK_EVERY, picked by the keyword (the same keyword is always picked or never). */
export function crossCheckDue(keyword: string): boolean {
  const every = config.research.serp.crossCheckEvery;
  return every > 0 && Number.parseInt(hashKey('xcheck', normalizeKeyword(keyword)).slice(0, 8), 16) % every === 0;
}

/** For the status page: order, what is missing, what rests, today's use. No network calls. */
export async function freeSerpStatus() {
  const order = config.research.serp.chain.filter((n): n is FreeSerpName => (FREE_SERP_NAMES as string[]).includes(n));
  const h = await healthOf(order.map(keyOf));
  return {
    selected: config.research.provider === 'free',
    order: order.map((n) => {
      const x = h.get(keyOf(n))!;
      const configured = Boolean(freeSerpDeps.build(n).configured());
      return { name: n, configured, missing: configured ? null : KEY_VAR[n], restingUntil: x.restingUntil, reason: x.reason, today: { requests: x.today.requests, failures: x.today.failures, lastError: x.today.lastError }, free: FREE[n] };
    }),
  };
}
