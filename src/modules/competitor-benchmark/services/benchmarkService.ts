import mongoose from 'mongoose';
import { config } from '../../../config';
import { AppError, NotFoundError, ValidationError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { hasTime, runInBackground, workDeadline } from '../../../shared/runtime/background';
import { requestContinuation } from '../../../shared/runtime/continuation';
import { claim, createLeased, isUnheld, orphanFilter, releaseLease, type Lease } from '../../../shared/runtime/lease';
import { MongoCacheStore } from '../../seo-research/models';
import { UsageTracker, type CacheStore } from '../../seo-research/providers/instrument';
import type { SerpProvider } from '../../seo-research/providers/interfaces';
import { hashKey } from '../../seo-research/utils/keywordNormalizer';
import type { SeoAuditReport } from '../../seo-auditor/types';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import { normUrl } from '../../seo-improvement-strategist/engine/searchConsole';
import type { PageInput } from '../../seo-improvement-strategist/engine/util';
import { loadPageAudit, loadSiteAudit } from '../../seo-improvement-strategist/services/inputLoader';
import { compareWithCompetitors, type CompareOptions } from '../engine/compare';
import { resolveKeyword } from '../engine/keyword';
import { inferPageType } from '../engine/pageType';
import { factsFromExtracted, factsFromSnapshot, profileOf } from '../engine/profile';
import { hostKey, isGoogleService, pickCompetitors, summarizeSerp } from '../engine/serp';
import { CompetitorBenchmark, type LeanDoc } from '../models';
import { BENCHMARK_SCHEMA_VERSION, type BenchmarkPage, type CompetitorEntry, type FetchOutcome, type Market, type PageProfile, type StartBenchmarkBody } from '../types';
import { fetchCompetitorPage, type FetchedPage } from './pageFetcher';
import { gscQueriesForUrls, headlineOf } from './keywordService';
import { competitorSerpStatus, createCompetitorSerp, type CompetitorSerpStatus } from './serpSource';

/** Replaceable in tests: the SERP provider, the page reader and the cache. Production never uses anything but these. */
export const benchmarkDeps = {
  serp: (d: { tracker: UsageTracker; cache: CacheStore; maxSerpRequests: number }): SerpProvider | null => createCompetitorSerp(d),
  serpStatus: (): CompetitorSerpStatus => competitorSerpStatus(),
  fetchPage: (url: string, o: { timeoutMs: number }): Promise<FetchedPage> => fetchCompetitorPage(url, o),
  cache: (): CacheStore => new MongoCacheStore(),
};

const ACTIVE = ['queued', 'running'];
/** A run continues in fresh invocations at most this many times. */
export const MAX_CONTINUATIONS = 10;
/** A run whose worker stopped is continued automatically while it is this recent; older ones are closed with what they have. */
const AUTO_CONTINUE_WITHIN_MS = 3600_000;
/** Time one page may need at worst: a SERP request with retries, then the competitor fetch budget. */
const pageReserveMs = () => 45_000 + config.competitors.pageBudgetMs;
const DONE = new Set(['done', 'failed', 'skipped']);

const running = new Map<string, Promise<void>>();
/** Resolves when no competitor analysis is running in this process (tests). */
export async function benchmarkIdle(): Promise<void> {
  while (running.size) await Promise.allSettled([...running.values()]);
}

class LostLease extends Error {}
class Yield extends Error {}

const errMessage = (e: unknown) => (e instanceof AppError ? e.message : e instanceof Error && !/mongo|ECONN/i.test(e.message) ? e.message : 'An unexpected error occurred. Check the server logs.');
const errCode = (e: unknown) => (e instanceof AppError ? e.code : 'COMPETITOR_STEP_FAILED');

export function compareOptions(): Partial<CompareOptions> {
  const c = config.competitors;
  return { majorityShare: c.gapMajority, minCoverage: c.gapMinPages, depthRatio: c.depthRatio };
}

function marketOf(body: StartBenchmarkBody): Market {
  const d = config.competitors.market;
  return body.market ? { country: body.market.country, language: body.market.language, location: body.market.location ?? null } : { ...d };
}

const marketLabel = (m: Market) => `${m.location ?? ({ IN: 'India', US: 'United States', GB: 'United Kingdom', AE: 'United Arab Emirates' } as Record<string, string>)[m.country] ?? m.country}, ${m.language}`;

const pendingFetch = (): FetchOutcome => ({ status: 'pending', detail: null, provider: null, httpStatus: null, fetchedAt: null, cached: false });

function firstPage(p: PageInput, keyword: ReturnType<typeof resolveKeyword>, contentType: string | null): BenchmarkPage {
  return {
    auditId: p.auditId,
    url: p.url,
    keyword: keyword.keyword,
    keywordSource: keyword.source,
    keywordBasis: keyword.basis,
    keywordAlternatives: keyword.alternatives,
    contentType,
    pageType: { type: 'other', inferred: true, basis: 'Not assessed yet.' },
    status: 'pending',
    stage: null,
    serp: null,
    serpError: null,
    own: null,
    competitors: [],
    gaps: [],
    limitations: [],
    error: null,
  };
}

/**
 * Starts a competitor analysis for a completed audit (one page) or site audit (each audited page). Pasted competitor
 * URLs are checked here (public http(s) only) and accepted for a single page. An identical request that finished within
 * COMPETITOR_REUSE_HOURS is returned instead (unless `refresh`). With no Google results available and no URLs pasted,
 * the run is stored as "skipped" with the reason, so the plan can still be made.
 */
export async function startBenchmark(body: StartBenchmarkBody, actor = 'anonymous'): Promise<{ doc: LeanDoc; reused: boolean }> {
  const loaded = body.auditId ? await loadPageAudit(body.auditId) : await loadSiteAudit(body.siteAuditId!);
  const c = config.competitors;
  const rawUrls = [...new Set((body.competitorUrls ?? []).map((u) => u.trim()).filter(Boolean))];
  if (rawUrls.length && loaded.mode === 'site') throw new ValidationError('Competitor URLs can be given only when analysing a single page.');
  if (rawUrls.length > c.maxUserUrls) throw new ValidationError(`At most ${c.maxUserUrls} competitor URLs can be compared at once.`);
  const userUrls: string[] = [];
  for (const u of rawUrls) userUrls.push((await validateAuditUrl(u)).url); // throws a 400 for a private or malformed address

  const market = marketOf(body);
  const serpSource = benchmarkDeps.serpStatus();
  const pages = loaded.pages.slice(0, c.maxPages);
  const notReached = loaded.pages.slice(c.maxPages);

  // keywords: typed > per-page (site) > the audit's own target keyword > Search Console > title > H1
  const gsc = await gscQueriesForUrls(pages.map((p) => p.url), body.gscSnapshotId);
  const perPage = new Map((body.keywords ?? []).map((k) => [normUrl(k.url), k.keyword]));
  const benchPages: BenchmarkPage[] = pages.map((p) => {
    const head = headlineOf(p.report);
    const inputs = p.report.overview.inputs;
    const typed = (loaded.mode === 'page' ? body.keyword : undefined) || perPage.get(normUrl(p.url)) || inputs?.targetKeyword || null;
    const g = gsc.get(normUrl(p.url));
    const kw = resolveKeyword({ userKeyword: typed, gscQueries: g?.queries ?? null, gscDays: g?.days ?? null, title: head.title, h1: head.h1, host: hostKey(p.url) ?? '', siteName: head.siteName });
    return firstPage(p, kw, body.contentType ?? inputs?.contentType ?? null);
  });
  for (const s of loaded.skipped) benchPages.push({ ...firstPage({ auditId: '', url: s.url, report: null as unknown as SeoAuditReport }, { keyword: null, source: null, basis: 'Not analysed.', alternatives: [] }, null), status: 'skipped', error: { code: 'AUDIT_NOT_READY', message: `Not analysed: ${s.reason}.` } });
  for (const p of notReached) benchPages.push({ ...firstPage(p, { keyword: null, source: null, basis: 'Not analysed.', alternatives: [] }, null), status: 'skipped', error: { code: 'PAGE_LIMIT', message: `Only the first ${c.maxPages} pages are analysed (COMPETITOR_MAX_PAGES).` } });

  const requestKey = hashKey(
    BENCHMARK_SCHEMA_VERSION,
    loaded.mode,
    loaded.auditId ?? loaded.siteAuditId,
    benchPages.map((p) => `${normUrl(p.url)}=${p.keyword ?? ''}`).join('|'),
    market.country,
    market.language,
    market.location,
    [...userUrls].map(normUrl).sort().join('|'),
    body.contentType,
    body.gscSnapshotId,
    serpSource.provider ?? 'none',
  );
  if (!body.refresh) {
    const since = new Date(Date.now() - c.reuseHours * 3600_000);
    const existing = (await CompetitorBenchmark.findOne({ requestKey, status: 'completed', createdAt: { $gte: since } }).sort({ createdAt: -1 }).lean()) as LeanDoc | null;
    if (existing) return { doc: existing, reused: true };
  }

  const notes: string[] = [];
  if (serpSource.configured) notes.push(`Competitors: the top ${c.topN} Google results for each page's keyword (${marketLabel(market)}), from ${serpSource.label ?? 'a Google results service'}, excluding your own site${userUrls.length ? `, plus ${userUrls.length} URL${userUrls.length === 1 ? '' : 's'} you added` : ''}.`);
  else if (userUrls.length) notes.push(`Only the ${userUrls.length} URL${userUrls.length === 1 ? '' : 's'} you added ${userUrls.length === 1 ? 'is' : 'are'} compared: no Google results were used. ${serpSource.reason ?? ''}`.trim());
  notes.push('Only headings, counts and markup types of competitor pages are stored, never their text. Competitor presence is a signal, not proof of why a page ranks.');
  const base = {
    mode: loaded.mode,
    auditId: loaded.auditId,
    siteAuditId: loaded.siteAuditId,
    market,
    serpSource,
    userUrls,
    contentType: body.contentType ?? null,
    gscSnapshotId: body.gscSnapshotId ?? null,
    requestKey,
    input: { keyword: body.keyword ?? null, keywords: body.keywords ?? [] },
    pages: benchPages,
    notes,
    actor,
    expiresAt: config.audit.retentionDays > 0 ? new Date(Date.now() + config.audit.retentionDays * 86_400_000) : null,
  };

  if (!serpSource.configured && !userUrls.length) {
    const reason = `${serpSource.reason ?? 'Google results are not available.'} No competitor URLs were added either, so there is nothing to compare.`;
    const doc = await CompetitorBenchmark.create({ ...base, status: 'skipped', pages: benchPages.map((p) => (p.status === 'pending' ? { ...p, status: 'skipped', error: { code: 'NO_COMPETITORS', message: reason } } : p)), limitations: [reason], finishedAt: new Date() });
    return { doc: doc.toObject() as LeanDoc, reused: false };
  }
  const { doc, lease } = await createLeased<LeanDoc>(CompetitorBenchmark, { ...base, status: 'queued' });
  launch(String(doc._id), lease);
  return { doc, reused: false };
}

function launch(id: string, lease: Lease): void {
  const deadline = workDeadline();
  const p: Promise<void> = runInBackground('competitor-benchmark', () => advance(id, lease, deadline)).finally(() => {
    if (running.get(id) === p) running.delete(id);
  });
  running.set(id, p);
}

/** Carries on a run nobody is working on (after a hand-off between invocations, or when its worker stopped). */
export async function continueBenchmark(id: string): Promise<boolean> {
  if (!mongoose.isValidObjectId(id)) return false;
  const c = await claim<LeanDoc>(CompetitorBenchmark, id, { status: { $in: ACTIVE } }, { inc: { continuations: 1 } });
  if (!c) return false;
  if ((c.doc.continuations ?? 0) > MAX_CONTINUATIONS) {
    await closeUnfinished(c.doc, c.lease, `The analysis needed more than ${MAX_CONTINUATIONS} fresh invocations and was stopped with what it had.`);
    return false;
  }
  launch(id, c.lease);
  return true;
}

/** Ends a run with what it has: unfinished pages are marked failed; completed if any page finished, else failed. */
async function closeUnfinished(doc: LeanDoc, lease: Lease | null, why: string): Promise<void> {
  const pages = (doc.pages as BenchmarkPage[]).map((p) => (DONE.has(p.status) ? p : { ...p, status: 'failed' as const, stage: null, error: { code: 'INTERRUPTED', message: why } }));
  const anyDone = pages.some((p) => p.status === 'done');
  const set = { status: anyDone ? 'completed' : 'failed', pages, limitations: [...new Set([...(doc.limitations ?? []), why])], error: anyDone ? null : { code: 'INTERRUPTED', message: why }, finishedAt: new Date() };
  if (lease) await releaseLease(CompetitorBenchmark, doc._id, lease, false, set);
  else await CompetitorBenchmark.updateOne({ _id: doc._id, ...orphanFilter(ACTIVE) }, { $set: { ...set, lease: null } });
}

/** Runs whose worker stopped: continued while recent, otherwise closed with what they have. */
export async function recoverInterruptedBenchmarks(ids?: string[]): Promise<number> {
  const filter = { ...orphanFilter(ACTIVE), ...(ids ? { _id: { $in: ids } } : {}) };
  const orphans = (await CompetitorBenchmark.find(filter).limit(20).lean()) as LeanDoc[];
  let n = 0;
  for (const o of orphans) {
    const recent = Date.now() - new Date(o.createdAt).getTime() < AUTO_CONTINUE_WITHIN_MS;
    if (recent && (o.continuations ?? 0) < MAX_CONTINUATIONS) {
      if (await continueBenchmark(String(o._id))) n++;
      continue;
    }
    await closeUnfinished(o, null, 'The server stopped while this analysis was running and it was not continued in time.');
    n++;
  }
  return n;
}

// ------------------------------------------------------------------------------------------------ the work itself

interface RunState {
  id: string;
  lease: Lease;
  doc: LeanDoc;
  pages: BenchmarkPage[];
  usage: Record<string, any>;
  limitations: string[];
}

async function save(s: RunState, extra: Record<string, unknown> = {}): Promise<void> {
  const r = await CompetitorBenchmark.updateOne({ _id: s.id, 'lease.owner': s.lease.owner }, { $set: { pages: s.pages, usage: s.usage, limitations: s.limitations, ...extra } });
  if (!r.matchedCount) throw new LostLease();
}

async function advance(id: string, lease: Lease, deadline: number): Promise<void> {
  const doc = (await CompetitorBenchmark.findById(id).lean()) as LeanDoc | null;
  if (!doc) return;
  const s: RunState = { id, lease, doc, pages: doc.pages as BenchmarkPage[], usage: { ...(doc.usage ?? {}) }, limitations: [...(doc.limitations ?? [])] };
  const tracker = new UsageTracker();
  const cache = benchmarkDeps.cache();
  const serp = benchmarkDeps.serp({ tracker, cache, maxSerpRequests: config.competitors.maxPages });
  const runCache = new Map<string, { outcome: FetchOutcome; finalUrl: string | null; profile: PageProfile | null }>();
  try {
    await save(s, { status: 'running' });
    for (let i = 0; i < s.pages.length; i++) {
      if (DONE.has(s.pages[i]!.status)) continue;
      if (!hasTime(deadline, pageReserveMs())) throw new Yield();
      try {
        await runPage(s, i, serp, tracker, cache, runCache, deadline);
      } catch (e) {
        if (e instanceof LostLease || e instanceof Yield) throw e;
        logger.warn({ err: e, benchmarkId: id, url: s.pages[i]!.url }, 'competitor analysis of one page failed');
        s.pages[i] = { ...s.pages[i]!, status: 'failed', stage: null, error: { code: errCode(e), message: errMessage(e) } };
        await save(s);
      }
    }
    const anyDone = s.pages.some((p) => p.status === 'done');
    await releaseLease(CompetitorBenchmark, id, lease, false, {
      status: anyDone ? 'completed' : 'failed',
      pages: s.pages,
      usage: s.usage,
      limitations: s.limitations,
      error: anyDone ? null : { code: 'NO_PAGE_ANALYSED', message: s.pages.find((p) => p.error)?.error?.message ?? 'No page could be analysed.' },
      finishedAt: new Date(),
    });
  } catch (e) {
    if (e instanceof LostLease) return;
    if (e instanceof Yield) {
      await releaseLease(CompetitorBenchmark, id, lease, true, { pages: s.pages, usage: s.usage, limitations: s.limitations });
      if (!(await requestContinuation('benchmark', id))) logger.warn({ benchmarkId: id }, 'competitor analysis handed off without a continuation; the next reader or cron tick carries it on');
      return;
    }
    logger.error({ err: e, benchmarkId: id }, 'competitor analysis failed');
    await releaseLease(CompetitorBenchmark, id, lease, false, { status: 'failed', pages: s.pages, error: { code: errCode(e), message: errMessage(e) }, finishedAt: new Date() }).catch(() => undefined);
  }
}

const PAGE_CACHE_VERSION = 'v1';
const pageCacheKey = (url: string) => `cpage:${PAGE_CACHE_VERSION}:${hashKey(normUrl(url))}`;

async function runPage(
  s: RunState,
  i: number,
  serp: SerpProvider | null,
  tracker: UsageTracker,
  cache: CacheStore,
  runCache: Map<string, { outcome: FetchOutcome; finalUrl: string | null; profile: PageProfile | null }>,
  deadline: number,
): Promise<void> {
  const c = config.competitors;
  const market = s.doc.market as Market;
  const page: BenchmarkPage = (s.pages[i] = { ...s.pages[i]!, status: 'running' });
  const loadedAudit = await loadOwnReport(page.auditId);

  // 1. what Google shows for the keyword (cached for RESEARCH_CACHE_TTL_DAYS_SERP)
  if (!page.serp && !page.serpError) {
    if (!serp) page.serpError = (s.doc.serpSource as CompetitorSerpStatus).reason ?? 'Google results are not available.';
    else if (!page.keyword) page.serpError = 'No keyword for this page, so Google results were not looked up. Enter one to compare with the pages that rank.';
    else {
      page.stage = `Looking up Google results for "${page.keyword}"`;
      await save(s);
      const before = tracker.summary().reduce((n, e) => n + e.cacheHits, 0);
      try {
        const res = await serp.getSearchResults({ keyword: page.keyword, target: { country: market.country, language: market.language, ...(market.location ? { location: market.location } : {}) }, depth: c.serpDepth });
        const cached = tracker.summary().reduce((n, e) => n + e.cacheHits, 0) > before;
        // a research run may have cached another engine's results under the same search; only Google's are compared
        if (res.searchEngine !== 'google' || !isGoogleService(res.source)) throw new Error(`the stored results for this search came from ${res.source} (${res.searchEngine}), not Google, so they were not used`);
        page.serp = summarizeSerp(res, page.url, market, cached);
        if (cached) s.usage.serpCacheHits = (s.usage.serpCacheHits ?? 0) + 1;
        else {
          s.usage.serpRequests = (s.usage.serpRequests ?? 0) + 1;
          // the free services cost nothing; DataForSEO reports its own price, else DATAFORSEO_USD_PER_REQUEST
          const cost = res.source === 'dataforseo' ? (res.costUsd ?? config.research.dataforseo.usdPerRequest ?? null) : 0;
          if (cost === null) s.usage.costUnknown = true;
          else s.usage.estimatedCostUsd = Number(((s.usage.estimatedCostUsd ?? 0) + cost).toFixed(6));
        }
      } catch (e) {
        s.usage.serpFailures = (s.usage.serpFailures ?? 0) + 1;
        page.serpError = `Google results could not be retrieved: ${errMessage(e)}`;
      }
    }
  }

  // 2. which pages to compare
  if (!page.competitors.length) {
    const userUrls = s.doc.mode === 'page' ? ((s.doc.userUrls ?? []) as string[]) : [];
    const { targets, skipped } = pickCompetitors(page.serp, page.url, userUrls, { topN: c.topN, onePerDomain: c.onePerDomain, maxUserUrls: c.maxUserUrls });
    page.competitors = targets.map((t): CompetitorEntry => ({ ...t, finalUrl: null, fetch: pendingFetch(), profile: null }));
    for (const k of skipped) page.limitations.push(`${k.url} was not compared: ${k.reason}`);
    if (page.serp && !targets.some((t) => t.source === 'serp')) page.limitations.push('Every Google result checked belongs to your own site, so there was no ranking competitor to compare with.');
    await save(s);
  }

  // 3. read the competitor pages (and ours, with the same reader) within the page budget
  const pageDeadline = Math.min(deadline, Date.now() + c.pageBudgetMs);
  const pending = page.competitors.map((x, j) => ({ x, j })).filter(({ x }) => x.fetch.status === 'pending');
  const ownPending = !page.own;
  let done = page.competitors.length - pending.length;
  const total = page.competitors.length;
  const work: (() => Promise<void>)[] = pending.map(({ x, j }) => async () => {
    if (!hasTime(pageDeadline, 2000)) {
      page.competitors[j] = { ...x, fetch: { ...x.fetch, status: 'skipped_budget', detail: 'not read: the time for this page ran out' } };
      return;
    }
    const r = await readPage(x.url, cache, runCache, s);
    page.competitors[j] = { ...x, finalUrl: r.finalUrl, fetch: r.outcome, profile: r.profile };
    done += 1;
    page.stage = `Reading competitor pages (${done} of ${total})`;
    await save(s);
  });
  let ownFetched: { profile: PageProfile | null; outcome: FetchOutcome } | null = null;
  if (ownPending) {
    work.push(async () => {
      const r = await readPage(page.url, null, null, s, true);
      ownFetched = { profile: r.profile, outcome: r.outcome };
    });
  }
  page.stage = total ? `Reading competitor pages (${done} of ${total})` : 'Reading your page';
  await save(s);
  await pool(work, c.fetchConcurrency);

  // 4. our page: the same reader as the competitors; the stored audit when it cannot be read again
  const snapshot = loadedAudit?.extracted ?? null;
  if (!page.own) {
    const f = ownFetched as { profile: PageProfile | null; outcome: FetchOutcome } | null;
    if (f?.profile) page.own = { url: page.url, profile: f.profile, basis: 'fetched', fetch: f.outcome };
    else if (snapshot) {
      page.own = { url: page.url, profile: profileOf(factsFromSnapshot(snapshot)), basis: 'audit_snapshot', fetch: f?.outcome ?? null };
      page.limitations.push(`Your page could not be read again (${f?.outcome.detail ?? 'unknown reason'}); it is compared from the stored audit, which has no table counts.`);
    } else page.own = { url: page.url, profile: null, basis: 'audit_snapshot', fetch: f?.outcome ?? null };
  }

  // 5. compare
  page.pageType = inferPageType(page.contentType, page.own.profile, page.url);
  if (page.own.profile) {
    const facts = snapshot ? factsFromSnapshot(snapshot) : null;
    const res = compareWithCompetitors(
      { keyword: page.keyword, own: page.own.profile, ownText: facts?.text ?? '', ownTextTruncated: facts?.textTruncated ?? false, competitors: page.competitors, serp: page.serp, pageType: page.pageType },
      compareOptions(),
    );
    page.gaps = res.gaps;
    page.limitations.push(...res.limitations);
  } else page.limitations.push('Neither your page nor its stored audit could be read, so nothing was compared.');
  if (page.serpError) page.limitations.unshift(page.serpError);
  page.limitations = [...new Set(page.limitations)];
  page.status = 'done';
  page.stage = null;
  await save(s);
}

async function loadOwnReport(auditId: string): Promise<SeoAuditReport | null> {
  if (!auditId) return null;
  try {
    return (await loadPageAudit(auditId)).pages[0]?.report ?? null;
  } catch {
    return null;
  }
}

/** Reads one page through the cache (per run, then the shared 72 h profile cache), then the reader. */
async function readPage(
  url: string,
  cache: CacheStore | null,
  runCache: Map<string, { outcome: FetchOutcome; finalUrl: string | null; profile: PageProfile | null }> | null,
  s: RunState,
  own = false,
): Promise<{ outcome: FetchOutcome; finalUrl: string | null; profile: PageProfile | null }> {
  const c = config.competitors;
  const key = normUrl(url);
  const inRun = runCache?.get(key);
  if (inRun) return inRun;
  if (cache) {
    const hit = await cache.get<{ finalUrl: string | null; profile: PageProfile; httpStatus: number | null; provider: 'fetch' | 'firecrawl' | null; fetchedAt: string }>(pageCacheKey(url)).catch(() => null);
    if (hit?.profile) {
      s.usage.pageCacheHits = (s.usage.pageCacheHits ?? 0) + 1;
      const r = { outcome: { status: 'ok' as const, detail: null, provider: hit.provider, httpStatus: hit.httpStatus, fetchedAt: hit.fetchedAt, cached: true }, finalUrl: hit.finalUrl, profile: hit.profile };
      runCache?.set(key, r);
      return r;
    }
  }
  const f = await benchmarkDeps.fetchPage(url, { timeoutMs: c.fetchTimeoutMs }).catch((e: unknown): FetchedPage => ({ status: 'failed', detail: errMessage(e), provider: null, httpStatus: null, finalUrl: null, page: null, creditsUsed: 0 }));
  s.usage.pagesFetched = (s.usage.pagesFetched ?? 0) + 1;
  if (f.creditsUsed) s.usage.firecrawlCredits = (s.usage.firecrawlCredits ?? 0) + f.creditsUsed;
  const fetchedAt = new Date().toISOString();
  const profile = f.status === 'ok' && f.page ? profileOf(factsFromExtracted(f.page)) : null;
  const r = { outcome: { status: profile ? ('ok' as const) : f.status === 'ok' ? ('failed' as const) : f.status, detail: f.detail, provider: f.provider, httpStatus: f.httpStatus, fetchedAt, cached: false }, finalUrl: f.finalUrl, profile };
  if (profile && cache && !own) await cache.set(pageCacheKey(url), { finalUrl: f.finalUrl, profile, httpStatus: f.httpStatus, provider: f.provider, fetchedAt }, c.pageCacheHours * 3600_000, { provider: 'competitor-page', kind: 'profile' }).catch(() => undefined);
  runCache?.set(key, r);
  return r;
}

async function pool(tasks: (() => Promise<void>)[], n: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const t = tasks[next++]!;
      await t();
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
}

// ------------------------------------------------------------------------------------------------ reading

export function serializeBenchmark(d: LeanDoc) {
  const pages = (d.pages ?? []) as BenchmarkPage[];
  return {
    id: String(d._id),
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    status: d.status as string,
    mode: d.mode as 'page' | 'site',
    auditId: d.auditId ?? null,
    siteAuditId: d.siteAuditId ?? null,
    market: d.market as Market,
    serpSource: d.serpSource as CompetitorSerpStatus,
    userUrls: (d.userUrls ?? []) as string[],
    contentType: d.contentType ?? null,
    progress: { pages: pages.length, done: pages.filter((p) => p.status === 'done').length, failed: pages.filter((p) => p.status === 'failed').length, skipped: pages.filter((p) => p.status === 'skipped').length, current: pages.find((p) => p.status === 'running')?.stage ?? null },
    pages,
    usage: d.usage ?? null,
    limitations: (d.limitations ?? []) as string[],
    notes: (d.notes ?? []) as string[],
    error: d.error ?? null,
    createdAt: d.createdAt,
    finishedAt: d.finishedAt ?? null,
  };
}
export type SerializedBenchmark = ReturnType<typeof serializeBenchmark>;

async function findDoc(id: string): Promise<LeanDoc> {
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Competitor analysis');
  const d = (await CompetitorBenchmark.findById(id).lean()) as LeanDoc | null;
  if (!d) throw new NotFoundError('Competitor analysis');
  return d;
}

export async function getBenchmark(id: string): Promise<SerializedBenchmark> {
  const d = await findDoc(id);
  // someone is watching a run whose worker is gone: carry it on now rather than at the next cron tick
  if (ACTIVE.includes(d.status) && isUnheld(d) && !running.has(id)) void runInBackground('recover-benchmark', () => recoverInterruptedBenchmarks([id]));
  return serializeBenchmark(d);
}

/** The benchmark a plan is built with: finished, and for the same audit. A failed or skipped one is returned as is. */
export async function benchmarkForPlan(id: string, auditId: string | null, siteAuditId: string | null): Promise<SerializedBenchmark> {
  const d = await findDoc(id);
  if ((auditId && d.auditId !== auditId) || (siteAuditId && d.siteAuditId !== siteAuditId)) throw new AppError(400, 'BENCHMARK_MISMATCH', 'This competitor analysis belongs to a different audit.');
  if (ACTIVE.includes(d.status)) throw new AppError(409, 'BENCHMARK_NOT_READY', 'The competitor analysis is still running. Wait until it finishes.');
  return serializeBenchmark(d);
}
