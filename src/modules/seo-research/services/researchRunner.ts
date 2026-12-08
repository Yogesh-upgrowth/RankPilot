import mongoose from 'mongoose';
import { config } from '../../../config';
import { logger } from '../../../shared/logger';
import { extractPage } from '../../scraper/extractors';
import { FetchProvider } from '../../scraper/providers/fetchProvider';
import { CrawlProject, CrawledPage, SEOAudit } from '../../scraper/models';
import { services as scraperServices } from '../../scraper/services/container';
import { buildComparison, analyzeCompetitor, domainMatches, type ComparisonRow, type FetchedCompetitorPage } from '../analyzers/competitorAnalyzer';
import { buildPageIndex, matchAll, type KeywordMatch, type PageForMapping, type PageIndexEntry } from '../analyzers/pageMapping';
import { clusterKeywords, recommendContentType, type BuiltCluster } from '../analyzers/clustering';
import { buildPageMappings, findGaps, type CompetitorEvidence, type GapCluster, type GapKeyword, type OwnedQueryEvidence } from '../analyzers/gapAnalyzer';
import { classifyByRules, combineIntent, classifyBySerp, type IntentLlmClassifier } from '../analyzers/intent';
import { businessRelevance, opportunityRank, scoreOpportunity, type OpportunityConfig } from '../analyzers/opportunityScoring';
import { analyzeSerp } from '../analyzers/serpAnalyzer';
import { detectBrand, extractSiteKeywordCandidates, siteVocabulary } from '../analyzers/siteKeywords';
import { ContentOpportunity, CompetitorModel, KeywordCluster, KeywordModel, MongoCacheStore, PageMappingModel, ResearchJob, SeoResearch } from '../models';
import { verifyKeywordVolumes } from '../../verification/ledger';
import { createProviders } from '../providers/factory';
import { instrumentProviders, UsageTracker, type CacheStore } from '../providers/instrument';
import type { ResearchProviders } from '../providers/interfaces';
import {
  EMPTY_METRICS,
  type CompetitorAnalysisResult,
  type CompetitorKeyword,
  type IntentClassification,
  type KeywordMetrics,
  type ProviderName,
  type ResearchInput,
  type SerpAnalysis,
  type SerpResearchResult,
  type StepName,
  type StepState,
} from '../types';
import { dedupeKeywords, normalizeKeyword } from '../utils/keywordNormalizer';
import { hostOf, topicTokens } from '../utils/text';

export interface RunDeps {
  providers?: ResearchProviders;
  cache?: CacheStore;
  fetchCompetitorPage?: (url: string) => Promise<FetchedCompetitorPage | null>;
  intentLlm?: IntentLlmClassifier;
  scoring?: Partial<OpportunityConfig>;
}

const newId = () => new mongoose.Types.ObjectId().toString();
const oid = (s: string) => new mongoose.Types.ObjectId(s);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface KwRec {
  id: string;
  keyword: string;
  normalized: string;
  sources: Set<ProviderName>;
  isSeed: boolean;
  metrics: KeywordMetrics;
  intent: IntentClassification;
  related: Set<string>;
  clusterId: string | null;
  ownedSite: { clicks: number; impressions: number; ctr: number; position: number; pages: string[] } | null;
  scoreInputs: Record<string, unknown> | null;
  opportunity: ReturnType<typeof scoreOpportunity> | null;
}

const FULL_STEPS: StepName[] = ['load_site', 'keyword_discovery', 'keyword_metrics', 'intent', 'serp', 'clustering', 'page_mapping', 'competitors', 'content_gaps', 'scoring', 'report'];
const REFRESH_KEYWORD_STEPS: StepName[] = ['keyword_metrics', 'scoring'];
const REFRESH_COMPETITOR_STEPS: StepName[] = ['serp', 'competitors'];

/** Default competitor page fetcher: robots.txt-respecting, SSRF-safe (safeFetch), plain HTTP (never a paid provider). */
export async function defaultFetchCompetitorPage(url: string): Promise<FetchedCompetitorPage | null> {
  const policy = await scraperServices.robots.get(url);
  if (!policy.isAllowed(url)) return null;
  const raw = await new FetchProvider().fetch(url, { timeoutMs: config.crawl.requestTimeoutMs });
  if (raw.statusCode >= 400) return null;
  const page = extractPage({ html: raw.html, requestedUrl: url, finalUrl: raw.finalUrl, statusCode: raw.statusCode, contentType: raw.contentType, xRobotsTag: raw.xRobotsTag, redirectChain: raw.redirectChain });
  return { url, title: page.seo.title, headings: page.headings.items.slice(0, 30).map((h) => h.text), wordCount: page.content.article.wordCount };
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++];
        await fn(item);
      }
    }),
  );
}

class Run {
  readonly tracker = new UsageTracker();
  steps: StepState[];
  failed: { step: StepName; error: string }[] = [];
  providers: ResearchProviders = {};
  providerNames: Record<string, string> = {};

  input!: ResearchInput;
  targetDomain = '';
  brandTerms: string[] = [];
  pages: PageForMapping[] = [];
  index: PageIndexEntry[] = [];
  kws = new Map<string, KwRec>();
  serps = new Map<string, SerpResearchResult>();
  analyses = new Map<string, SerpAnalysis>();
  competitorKeywords = new Map<string, CompetitorKeyword[]>();
  competitorErrors = new Map<string, string>();
  matches = new Map<string, KeywordMatch>();
  clusters: (BuiltCluster & { persist: boolean })[] = [];
  mappings: ReturnType<typeof buildPageMappings> = [];
  competitorResults: CompetitorAnalysisResult[] = [];
  comparison: ComparisonRow[] = [];
  findings: ReturnType<typeof findGaps> = [];
  opportunityDocs: Record<string, any>[] = [];
  owned = new Map<string, OwnedQueryEvidence[]>();
  brand: string | null = null;
  crawlFreshness: string | null = null;
  hasUsablePages = false;

  constructor(
    readonly jobId: string,
    readonly researchId: string,
    readonly deps: RunDeps,
    stepNames: StepName[],
  ) {
    this.steps = stepNames.map((name) => ({ name, status: 'pending', error: null, detail: null }));
  }

  get cache(): CacheStore {
    return this.deps.cache ?? new MongoCacheStore();
  }

  async saveJob(extra: Record<string, unknown> = {}) {
    const done = this.steps.filter((s) => ['completed', 'failed', 'skipped'].includes(s.status)).length;
    await ResearchJob.findByIdAndUpdate(this.jobId, {
      steps: this.steps,
      progress: Math.round((done / this.steps.length) * 100),
      failedSteps: this.failed,
      providerUsage: this.tracker.summary(),
      estimatedCostUsd: this.tracker.totalCostUsd(),
      ...extra,
    });
  }

  /** Runs one step. A thrown error marks the step failed but never aborts the run (partial results are kept). */
  async step(name: StepName, fn: () => Promise<string | void>): Promise<boolean> {
    const s = this.steps.find((x) => x.name === name)!;
    s.status = 'running';
    await this.saveJob();
    try {
      s.detail = (await fn()) ?? null;
      s.status = (s as StepState).status === 'skipped' ? 'skipped' : 'completed';
      await this.saveJob();
      return true;
    } catch (err) {
      s.status = 'failed';
      s.error = errMsg(err);
      this.failed.push({ step: name, error: s.error });
      logger.warn({ researchId: this.researchId, step: name, err: s.error }, 'research step failed');
      await this.saveJob();
      return false;
    }
  }

  skip(name: StepName, why: string) {
    const s = this.steps.find((x) => x.name === name)!;
    s.status = 'skipped';
    s.detail = why;
  }

  soft(step: StepName, error: string) {
    this.failed.push({ step, error });
  }

  get kwList(): KwRec[] {
    return [...this.kws.values()];
  }
}

// ======================================================================= steps

async function loadSite(run: Run) {
  const project = await CrawlProject.findById(run.input.projectId).lean();
  if (!project) throw new Error('Crawl project not found');
  run.targetDomain = (project as any).rootDomain.replace(/^www\./, '');
  const docs = await CrawledPage.find({ projectId: run.input.projectId }).select('finalUrl httpStatus seo headings mainContent pageContent extractionStatus crawledAt').lean();
  const audits = await SEOAudit.find({ projectId: run.input.projectId }).select('pageId totalScore').lean();
  const auditByPage = new Map(audits.map((a: any) => [String(a.pageId), a.totalScore as number]));
  run.pages = docs.map((d: any) => {
    const items: { level: number; text: string }[] = d.headings?.items ?? [];
    return {
      id: String(d._id),
      url: d.finalUrl,
      title: d.seo?.title ?? null,
      h1: items.filter((h) => h.level === 1).map((h) => h.text),
      headings: items.filter((h) => h.level >= 2).map((h) => h.text),
      bodyText: (d.mainContent?.text as string) || (d.pageContent?.text as string) || '',
      wordCount: d.mainContent?.wordCount ?? 0,
      httpStatus: d.httpStatus,
      extractionStatus: d.extractionStatus,
      auditScore: auditByPage.get(String(d._id)) ?? null,
    };
  });
  run.index = buildPageIndex(run.pages);
  run.hasUsablePages = run.index.length > 0;
  run.crawlFreshness = docs.reduce<string | null>((m: string | null, d: any) => (!m || d.crawledAt.toISOString() > m ? d.crawledAt.toISOString() : m), null);
  const label = (d: string) => d.split('.')[0];
  run.brand = detectBrand(run.pages);
  run.brandTerms = [label(run.targetDomain), ...(run.brand ? [run.brand] : []), ...run.input.competitors.map(label)].filter((b) => b.length >= 3);
  return `${run.pages.length} crawled pages (${run.index.length} usable for mapping)`;
}

function addKeyword(run: Run, raw: string, source: ProviderName, opts: { seed?: string; isSeed?: boolean } = {}) {
  const [d] = dedupeKeywords([{ keyword: raw }]);
  if (!d) return null;
  let rec = run.kws.get(d.normalized);
  if (!rec) {
    rec = { id: newId(), keyword: d.normalized, normalized: d.normalized, sources: new Set(), isSeed: false, metrics: { ...EMPTY_METRICS }, intent: { intent: 'uncertain', confidence: 0, method: 'none', explanation: 'Not classified yet', evidence: [] }, related: new Set(), clusterId: null, ownedSite: null, scoreInputs: null, opportunity: null };
    run.kws.set(d.normalized, rec);
  }
  rec.sources.add(source);
  if (opts.isSeed) rec.isSeed = true;
  if (opts.seed) {
    const sd = normalizeKeyword(opts.seed);
    const seedRec = run.kws.get(sd);
    if (seedRec && sd !== d.normalized) {
      if (seedRec.related.size < 15) seedRec.related.add(d.normalized);
      if (rec.related.size < 15) rec.related.add(sd);
    }
  }
  return rec;
}

async function discoverKeywords(run: Run) {
  const { input } = run;
  const max = input.settings.maxKeywords;
  const notes: string[] = [];

  for (const s of input.seedKeywords) addKeyword(run, s, 'user', { isSeed: true });

  if (run.providers.ownedSite) {
    try {
      const rows = await run.providers.ownedSite.getOwnedSiteQueries({ siteUrl: `https://${run.targetDomain}/`, target: input.target, limit: Math.min(500, max) });
      for (const r of rows) {
        const rec = addKeyword(run, r.query, run.providers.ownedSite.name);
        if (!rec) continue;
        const prev = rec.ownedSite ?? { clicks: 0, impressions: 0, ctr: 0, position: 0, pages: [] };
        const imp = prev.impressions + r.impressions;
        rec.ownedSite = { clicks: prev.clicks + r.clicks, impressions: imp, ctr: imp ? (prev.clicks + r.clicks) / imp : 0, position: imp ? (prev.position * prev.impressions + r.position * r.impressions) / imp : r.position, pages: r.page ? [...new Set([...prev.pages, r.page])] : prev.pages };
        if (r.page) run.owned.set(rec.normalized, [...(run.owned.get(rec.normalized) ?? []), { page: r.page, impressions: r.impressions, clicks: r.clicks, position: r.position }]);
      }
      notes.push(`${rows.length} Search Console queries`);
    } catch (e) {
      run.soft('keyword_discovery', `Search Console unavailable: ${errMsg(e)}`);
    }
  }

  let siteCandidates: { keyword: string; pageId: string }[] = [];
  if (input.settings.includeSiteKeywords) {
    siteCandidates = extractSiteKeywordCandidates(run.pages, run.brand);
    for (const c of siteCandidates) addKeyword(run, c.keyword, 'site_content');
    notes.push(`${siteCandidates.length} from site content`);
  }

  if (run.providers.keyword) {
    const seeds = input.seedKeywords.length ? input.seedKeywords : siteCandidates.slice(0, 5).map((c) => c.keyword);
    const limit = Math.max(0, max - run.kws.size);
    if (seeds.length && limit > 0) {
      try {
        const sug = await run.providers.keyword.getKeywordSuggestions({ seeds, target: input.target, limit });
        for (const s of sug) addKeyword(run, s.keyword, s.source, { seed: s.seed });
        notes.push(`${sug.length} provider suggestions (${run.providers.keyword.name})`);
      } catch (e) {
        run.soft('keyword_discovery', `Keyword suggestions failed: ${errMsg(e)}`);
      }
    }
  }

  if (input.settings.includeCompetitors && run.providers.competitor) {
    for (const domain of input.competitors) {
      try {
        const list = await run.providers.competitor.getCompetitorKeywords({ domain, target: input.target, limit: Math.min(100, max) });
        run.competitorKeywords.set(domain, list);
        for (const k of list) addKeyword(run, k.keyword, 'competitor');
      } catch (e) {
        run.competitorErrors.set(domain, errMsg(e));
        run.soft('keyword_discovery', `Competitor keywords failed for ${domain}: ${errMsg(e)}`);
      }
    }
  }

  // enforce the cap in priority order: seeds, owned queries, site content, provider suggestions, competitor
  if (run.kws.size > max) {
    const rank = (k: KwRec) => (k.isSeed ? 0 : k.ownedSite ? 1 : k.sources.has('site_content') ? 2 : k.sources.has('competitor') && k.sources.size === 1 ? 4 : 3);
    const kept = run.kwList.map((k, i) => ({ k, i })).sort((a, b) => rank(a.k) - rank(b.k) || a.i - b.i).slice(0, max);
    run.kws = new Map(kept.map(({ k }) => [k.normalized, k]));
    notes.push(`trimmed to maxKeywords=${max}`);
  }
  if (run.kws.size === 0) throw new Error('No keywords could be discovered: provide seedKeywords or crawl a site with usable pages');
  return `${run.kws.size} unique keywords (${notes.join('; ')})`;
}

async function fetchMetrics(run: Run, force = false, only?: KwRec[]) {
  if (!run.providers.keyword) {
    run.skip('keyword_metrics', 'No keyword provider configured: metrics unavailable (left null, not zero)');
    return;
  }
  const list = only ?? run.kwList;
  const res = await run.providers.keyword.getKeywordMetrics(list.map((k) => k.keyword), { target: run.input.target, force });
  const byNorm = new Map(res.map((r) => [normalizeKeyword(r.keyword), r]));
  let withData = 0;
  for (const k of list) {
    const r = byNorm.get(k.normalized);
    if (!r) continue;
    // where the volume came from and the short/long-tail label are kept even when no source has a figure yet
    const extra = { ...(r.volume ? { volume: r.volume } : {}), ...(r.tail ? { tail: r.tail } : {}) };
    if (r.source === null) {
      if (r.volume || r.tail) k.metrics = { ...k.metrics, ...extra };
      continue;
    }
    k.metrics = { searchVolume: r.searchVolume, keywordDifficulty: r.keywordDifficulty, cpc: r.cpc, competition: r.competition, trend: r.trend, source: r.source, retrievedAt: r.retrievedAt, ...extra };
    if (r.searchVolume !== null || r.keywordDifficulty !== null) withData += 1;
  }
  // each volume is checked (second source, freshness, our own Search Console impressions) and the result recorded
  const withVolume = list.filter((k) => k.metrics.volume);
  let checked = '';
  if (withVolume.length) {
    const c = await verifyKeywordVolumes(
      withVolume.map((k) => ({ keyword: k.normalized, volume: k.metrics.volume, owned: k.ownedSite ? { impressions: k.ownedSite.impressions, position: k.ownedSite.position, days: 90 } : null })),
      run.input.target,
      config.research.keywords.ttlDays,
      { researchId: run.researchId },
    ).catch(() => null);
    if (c) checked = `; volume checks: ${c.pass} passed, ${c.warn} warnings, ${c.fail} failed, ${c.unverified} not cross-checked yet`;
  }
  return `${withData}/${list.length} keywords have provider metrics (${run.providers.keyword.name}); the rest stay null${checked}`;
}

async function classifyIntents(run: Run) {
  let llm = 0;
  for (const k of run.kwList) k.intent = classifyByRules(k.keyword, { brandTerms: run.brandTerms });
  if (run.deps.intentLlm) {
    for (const k of run.kwList.filter((x) => x.intent.intent === 'uncertain').slice(0, 50)) {
      try {
        const r = await run.deps.intentLlm.classify(k.keyword, {});
        if (r) {
          k.intent = r;
          llm += 1;
        }
      } catch {
        /* optional layer: ignore failures */
      }
    }
  }
  const uncertain = run.kwList.filter((k) => k.intent.intent === 'uncertain').length;
  return `rules${llm ? `+llm(${llm})` : ''}; ${uncertain} left uncertain`;
}

async function researchSerps(run: Run, force = false, addQuestions = true) {
  if (!run.providers.serp) {
    run.skip('serp', 'No SERP provider configured');
    return;
  }
  const budget = Math.min(run.input.settings.maxSerpRequests, config.research.maxSerpRequests);
  const order = run.kwList
    .map((k, i) => ({ k, i }))
    .sort((a, b) => Number(b.k.isSeed) - Number(a.k.isSeed) || (b.k.metrics.searchVolume ?? -1) - (a.k.metrics.searchVolume ?? -1) || a.i - b.i)
    .slice(0, budget)
    .map((x) => x.k);
  let failures = 0;
  let firstErr = '';
  await pool(order, 3, async (k) => {
    try {
      const serp = await run.providers.serp!.getSearchResults({ keyword: k.keyword, target: run.input.target, depth: run.input.settings.serpDepth, force });
      run.serps.set(k.normalized, serp);
      const a = analyzeSerp(serp, { brandTerms: run.brandTerms });
      run.analyses.set(k.normalized, a);
      k.intent = combineIntent(classifyByRules(k.keyword, { brandTerms: run.brandTerms }), classifyBySerp(serp, { brandTerms: run.brandTerms }));
    } catch (e) {
      failures += 1;
      firstErr ||= errMsg(e);
    }
  });
  // People Also Ask questions are real, provider-sourced questions: add them (no metrics yet) as question keywords
  const room = addQuestions ? Math.max(0, run.input.settings.maxKeywords - run.kws.size) : 0;
  const newOnes: KwRec[] = [];
  if (room > 0) {
    for (const [norm, s] of run.serps) {
      for (const q of s.relatedQuestions) {
        if (newOnes.length >= room) break;
        const before = run.kws.size;
        const rec = addKeyword(run, q, 'serp', { seed: norm });
        if (rec && run.kws.size > before) {
          rec.intent = classifyByRules(rec.keyword, { brandTerms: run.brandTerms });
          newOnes.push(rec);
        }
      }
    }
    if (newOnes.length && run.providers.keyword) {
      try {
        await fetchMetrics(run, false, newOnes);
      } catch (e) {
        run.soft('serp', `Metrics for SERP-derived questions failed: ${errMsg(e)}`);
      }
    }
  }
  if (failures) run.soft('serp', `SERP research failed for ${failures}/${order.length} keywords (first error: ${firstErr})`);
  if (order.length > 0 && failures === order.length) throw new Error(`All SERP requests failed: ${firstErr}`);
  return `${run.serps.size}/${order.length} SERPs fetched (budget ${budget}); ${newOnes.length} question keywords added from People Also Ask`;
}

function clusterStep(run: Run) {
  const inputs = run.kwList.map((k) => ({
    id: k.id,
    keyword: k.keyword,
    normalized: k.normalized,
    searchVolume: k.metrics.searchVolume,
    intent: k.intent.intent,
    intentConfidence: k.intent.confidence,
    serpUrls: run.serps.has(k.normalized) ? new Set(run.serps.get(k.normalized)!.results.map((r) => r.url)) : undefined,
  }));
  if (!run.input.settings.includeKeywordClustering) {
    run.clusters = inputs.map((k, i) => ({ id: newId(), members: [k], primary: k, confidence: 0.5, name: k.keyword, searchIntent: k.intent, persist: false, _i: i } as any));
    run.skip('clustering', 'Clustering disabled in settings; each keyword treated as its own group for gap analysis');
    return;
  }
  const built = clusterKeywords(inputs, { threshold: run.input.settings.clusterSimilarityThreshold });
  run.clusters = built.map((c) => ({ ...c, id: newId(), persist: true }));
  for (const c of run.clusters) for (const m of c.members) run.kws.get(m.normalized)!.clusterId = c.id;
  // two clusters can share a name (e.g. a commercial and an informational "Running Shoes"): disambiguate by intent
  const nameCount = new Map<string, number>();
  for (const c of run.clusters) nameCount.set(c.name, (nameCount.get(c.name) ?? 0) + 1);
  const used = new Map<string, number>();
  for (const c of run.clusters) {
    if ((nameCount.get(c.name) ?? 0) < 2) continue;
    const labelled = `${c.name} (${c.searchIntent})`;
    const n = (used.get(labelled) ?? 0) + 1;
    used.set(labelled, n);
    c.name = n > 1 ? `${labelled} #${n}` : labelled;
  }
  const sized = run.clusters.filter((c) => c.members.length > 1).length;
  return `${run.clusters.length} clusters (${sized} with 2+ keywords, threshold ${run.input.settings.clusterSimilarityThreshold}${run.serps.size ? '; SERP overlap used where available' : '; lexical similarity only'})`;
}

function mapPages(run: Run) {
  if (!run.hasUsablePages) {
    run.skip('page_mapping', 'No usable crawled pages (none crawled, or all failed/4xx/5xx)');
    return;
  }
  const { mappingMinScore } = run.input.settings;
  for (const k of run.kwList) run.matches.set(k.normalized, matchAll(k.normalized, run.index, mappingMinScore));
  run.mappings = buildPageMappings(run.index, gapKeywords(run), gapClusters(run), { minScore: mappingMinScore, strongScore: run.input.settings.mappingStrongScore });
  const keyToCluster = new Map(run.clusters.flatMap((c) => c.members.map((m) => [m.normalized, c.id] as const)));
  void keyToCluster;
  return `${run.mappings.length} pages mapped to primary keywords; ${run.kwList.filter((k) => !run.matches.get(k.normalized)?.best).length} keywords have no matching page`;
}

function competitorEvidence(run: Run, norm: string): CompetitorEvidence[] {
  const out: CompetitorEvidence[] = [];
  const serp = run.serps.get(norm);
  if (serp) {
    for (const r of serp.results) {
      const d = run.input.competitors.find((c) => domainMatches(r.domain || hostOf(r.url) || '', c));
      if (d) out.push({ domain: d, url: r.url, position: r.position, source: `serp:${serp.source}` });
    }
  }
  for (const [domain, list] of run.competitorKeywords) {
    for (const k of list) if (normalizeKeyword(k.keyword) === norm) out.push({ domain, url: k.url, position: k.position, source: `competitor_keywords:${k.source}` });
  }
  return out;
}

function gapKeywords(run: Run): GapKeyword[] {
  return run.kwList.map((k) => ({
    id: k.id,
    keyword: k.keyword,
    normalized: k.normalized,
    intent: k.intent.intent,
    searchVolume: k.metrics.searchVolume,
    clusterId: k.clusterId,
    match: run.matches.get(k.normalized) ?? { best: null, candidates: [] },
    competitors: competitorEvidence(run, k.normalized),
    serp: run.analyses.get(k.normalized),
    owned: run.owned.get(k.normalized),
  }));
}

const gapClusters = (run: Run): GapCluster[] => run.clusters.map((c) => ({ id: c.id, name: c.name, primaryId: c.primary.id, memberIds: c.members.map((m) => m.id) }));

async function analyzeCompetitors(run: Run) {
  const domains = run.input.competitors;
  if (!run.input.settings.includeCompetitors || domains.length === 0) {
    run.skip('competitors', domains.length === 0 ? 'No competitor domains provided' : 'Competitors disabled in settings');
    return;
  }
  const unmapped = new Set(run.kwList.filter((k) => !(run.matches.get(k.normalized)?.best)).map((k) => k.normalized));
  const researchSet = new Set(run.kws.keys());
  const serpList = [...run.serps.values()];

  // optional: fetch a few competitor pages for headings (robots-aware, SSRF-safe, off by default)
  const fetched = new Map<string, FetchedCompetitorPage>();
  if (run.input.settings.fetchCompetitorPages) {
    const urls = new Set<string>();
    for (const s of serpList) for (const r of s.results) if (domains.some((d) => domainMatches(r.domain || hostOf(r.url) || '', d))) urls.add(r.url);
    const fetchFn = run.deps.fetchCompetitorPage ?? defaultFetchCompetitorPage;
    let denied = 0;
    for (const url of [...urls].slice(0, config.research.maxCompetitorPages)) {
      try {
        const p = await fetchFn(url);
        if (p) fetched.set(url, p);
        else denied += 1;
      } catch {
        denied += 1;
      }
    }
    if (denied) run.soft('competitors', `${denied} competitor page(s) could not be fetched (robots.txt disallow, error, or blocked URL)`);
  }

  run.competitorResults = domains.map((domain) =>
    analyzeCompetitor({ domain, serps: serpList, providerKeywords: run.competitorKeywords.get(domain) ?? [], unmappedKeywords: unmapped, researchKeywords: researchSet, fetchedPages: fetched, providerFailed: run.competitorErrors.get(domain) ?? null }),
  );
  buildComparisonTable(run);
  return `${run.competitorResults.length} competitors analysed; ${fetched.size} competitor pages fetched`;
}

function buildComparisonTable(run: Run) {
  const pageById = new Map(run.index.map((e) => [e.page.id, e.page]));
  const rows = run.kwList
    .map((k) => {
      const best = run.matches.get(k.normalized)?.best;
      return { keyword: k.keyword, normalized: k.normalized, bestPage: best ? { pageId: best.pageId, url: pageById.get(best.pageId)!.url, score: best.breakdown.total } : null, v: k.metrics.searchVolume ?? -1 };
    })
    .sort((a, b) => b.v - a.v);
  run.comparison = buildComparison({ keywords: rows, competitors: run.competitorResults, checkedSerpKeywords: new Set(run.serps.keys()), limit: 200 }).map((row) => {
    const serp = run.serps.get(normalizeKeyword(row.keyword));
    const own = serp?.results.find((r) => domainMatches(r.domain || hostOf(r.url) || '', run.targetDomain));
    return { ...row, site: { ...row.site, serpPosition: own?.position ?? null, serpChecked: Boolean(serp) } } as ComparisonRow;
  });
}

function gaps(run: Run) {
  if (!run.input.settings.includeContentGaps) {
    run.skip('content_gaps', 'Content gap analysis disabled in settings');
    return;
  }
  if (!run.hasUsablePages) {
    run.skip('content_gaps', 'Needs crawled pages to compare against');
    return;
  }
  const s = run.input.settings;
  run.findings = findGaps({ index: run.index, kws: gapKeywords(run), clusters: gapClusters(run), mappings: run.mappings, opts: { minScore: s.mappingMinScore, strongScore: s.mappingStrongScore }, hasPages: true });
  const by: Record<string, number> = {};
  for (const f of run.findings) by[f.type] = (by[f.type] ?? 0) + 1;
  return `${run.findings.length} findings (${Object.entries(by).map(([t, n]) => `${t}: ${n}`).join(', ') || 'none'})`;
}

function scoring(run: Run) {
  const cfg = run.deps.scoring;
  const s = run.input.settings;
  const seedTokenSets = run.input.seedKeywords.map((k) => topicTokens(k));
  const descriptionTokens = new Set(topicTokens(`${run.input.businessDescription ?? ''} ${run.input.industry ?? ''}`));
  const vocab = siteVocabulary(run.pages);
  const volumeReference = run.kwList.map((k) => k.metrics.searchVolume).filter((v): v is number => v !== null);
  const pageById = new Map(run.index.map((e) => [e.page.id, e.page]));
  for (const k of run.kwList) {
    const best = run.matches.get(k.normalized)?.best ?? null;
    const inputs = {
      businessRelevance: businessRelevance(topicTokens(k.keyword), { seedTokenSets, descriptionTokens, siteVocabulary: vocab }),
      searchVolume: k.metrics.searchVolume,
      volumeReference,
      keywordDifficulty: k.metrics.keywordDifficulty,
      intent: k.intent.intent,
      intentConfidence: k.intent.confidence,
      bestMatchScore: run.hasUsablePages ? (best?.breakdown.total ?? 0) : null,
      mappingMinScore: s.mappingMinScore,
      mappingStrongScore: s.mappingStrongScore,
    };
    k.scoreInputs = { ...inputs, volumeReference: undefined, bestPage: best ? { pageId: best.pageId, url: pageById.get(best.pageId)?.url ?? null, score: best.breakdown.total } : null };
    k.opportunity = scoreOpportunity(inputs, cfg);
  }
  const byId = new Map(run.kwList.map((k) => [k.id, k]));
  run.opportunityDocs = run.findings.map((f) => {
    const k = f.keywordId ? byId.get(f.keywordId) : undefined;
    return {
      researchId: oid(run.researchId),
      type: f.type,
      keywordId: f.keywordId ? oid(f.keywordId) : null,
      keyword: f.keyword,
      existingPageIds: f.existingPageIds.map(oid),
      competitorUrls: f.competitorUrls,
      priority: k?.opportunity?.priority ?? 'low',
      score: k?.opportunity?.score ?? null,
      rank: opportunityRank(k?.opportunity),
      scoreDetail: k?.opportunity ?? null,
      recommendedAction: f.recommendedAction,
      reason: f.reason,
      evidence: f.evidence,
      confidence: f.confidence,
      status: 'open',
    };
  });
  const high = run.kwList.filter((k) => k.opportunity?.priority === 'high').length;
  return `${run.kwList.length} keywords scored (${high} high priority); scoring version ${run.kwList[0]?.opportunity?.scoringVersion ?? 'n/a'}`;
}

// ======================================================================= persistence + report

const LIMITATIONS_BASE = [
  'Opportunity scores are rule-based heuristics, not Google ranking predictions, and do not forecast traffic.',
  'Search intent from rules is a heuristic; keywords without explicit wording are reported as "uncertain" until SERP data refines them.',
  'Keyword clustering uses lexical/SERP-overlap similarity (no embeddings): it cannot reliably tell an audience modifier from a product type without SERP data.',
  'Page-to-keyword mapping measures how much a page\'s text covers a keyword\'s terms; it does not know where the page actually ranks.',
  'Competitor authority, backlinks and traffic are not collected (no authorised data source is configured).',
];

function limitations(run: Run): string[] {
  const l = [...LIMITATIONS_BASE];
  const names = new Set(Object.values(run.providerNames));
  if (names.has('mock')) l.unshift('MOCK PROVIDER IN USE: keyword metrics, SERPs and competitor data are synthetic development data, not real search data.');
  if (!run.providers.keyword) l.push('No keyword provider: search volume, difficulty and CPC are unavailable (null).');
  if (run.kwList.length && run.kwList.every((k) => k.metrics.keywordDifficulty === null)) l.push('No keyword difficulty available; ranking feasibility is excluded from scores and weights are redistributed.');
  if (run.kwList.length && run.kwList.every((k) => k.metrics.searchVolume === null)) l.push('No search volume available; search demand is excluded from scores.');
  if (!run.hasUsablePages) l.push('No usable crawled pages: content-gap and page-mapping results are unavailable.');
  if (!run.providers.ownedSite) l.push('Google Search Console data not used (not configured or not requested); owned-site rankings are unknown.');
  if (run.serps.size === 0) l.push('No SERP data collected: SERP-based intent, topics and People Also Ask questions are unavailable.');
  if (run.failed.length) l.push(`${run.failed.length} step issue(s) occurred; see failedSteps. Results may be partial.`);
  return l;
}

async function persist(run: Run, finalStatus?: 'completed' | 'partial' | 'failed') {
  const rid = oid(run.researchId);
  const kws = run.kwList;
  await Promise.all([KeywordModel.deleteMany({ researchId: rid }), KeywordCluster.deleteMany({ researchId: rid }), PageMappingModel.deleteMany({ researchId: rid }), CompetitorModel.deleteMany({ researchId: rid }), ContentOpportunity.deleteMany({ researchId: rid })]);
  const now = new Date();
  if (kws.length) {
    await KeywordModel.insertMany(
      kws.map((k) => ({
        _id: oid(k.id),
        researchId: rid,
        keyword: k.keyword,
        normalizedKeyword: k.normalized,
        sources: [...k.sources],
        metrics: k.metrics,
        country: run.input.target.country,
        language: run.input.target.language,
        searchIntent: k.intent.intent,
        intentConfidence: k.intent.confidence,
        intent: k.intent,
        relatedKeywords: [...k.related],
        clusterId: k.clusterId && run.clusters.find((c) => c.id === k.clusterId)?.persist ? oid(k.clusterId) : null,
        opportunity: k.opportunity,
        rank: opportunityRank(k.opportunity),
        ownedSite: k.ownedSite,
        scoreInputs: k.scoreInputs,
        lastUpdated: now,
      })),
      { ordered: false },
    );
  }
  const persisted = run.clusters.filter((c) => c.persist);
  if (persisted.length) {
    const pagesByKeyword = new Map<string, Set<string>>();
    for (const k of kws) {
      const best = run.matches.get(k.normalized)?.best;
      if (best && best.breakdown.total >= run.input.settings.mappingMinScore) pagesByKeyword.set(k.id, new Set([best.pageId]));
    }
    await KeywordCluster.insertMany(
      persisted.map((c) => {
        const related = [...new Set(c.members.flatMap((m) => [...(pagesByKeyword.get(m.id) ?? [])]))];
        const kwTexts = c.members.map((m) => m.keyword);
        return {
          _id: oid(c.id),
          researchId: rid,
          name: c.name,
          primaryKeyword: c.primary.keyword,
          secondaryKeywords: c.members.filter((m) => m !== c.primary).map((m) => m.keyword),
          searchIntent: c.searchIntent,
          relatedPageIds: related.map(oid),
          recommendedContentType: related.length ? 'existing_page_update' : recommendContentType(c.searchIntent, kwTexts),
          confidence: c.confidence,
          keywordCount: c.members.length,
        };
      }),
      { ordered: false },
    );
  }
  if (run.mappings.length) {
    await PageMappingModel.insertMany(run.mappings.map((m) => ({ ...m, researchId: rid, pageId: oid(m.pageId), clusterId: m.clusterId && persisted.some((c) => c.id === m.clusterId) ? oid(m.clusterId) : null })), { ordered: false });
  }
  if (run.competitorResults.length) {
    await CompetitorModel.insertMany(run.competitorResults.map((c) => ({ researchId: rid, domain: c.domain, rankingPages: c.rankingPages, keywordsRanking: c.keywordsRanking, keywordOverlap: c.keywordOverlap, uniqueKeywordOpportunities: c.uniqueKeywordOpportunities, contentTopics: c.contentTopics, contentFormats: c.contentFormats, providerData: c.providerData, note: c.note, lastUpdated: new Date(c.lastUpdated) })), { ordered: false });
  }
  if (run.opportunityDocs.length) await ContentOpportunity.insertMany(run.opportunityDocs, { ordered: false });

  const intentDistribution = { informational: 0, navigational: 0, commercial: 0, transactional: 0, local: 0, uncertain: 0 } as Record<string, number>;
  for (const k of kws) intentDistribution[k.intent.intent] += 1;
  const dataSources: { name: string; kind: string; retrievedAt: string | null; note?: string }[] = [{ name: 'module1_crawl', kind: 'crawl', retrievedAt: run.crawlFreshness, note: `${run.pages.length} pages` }];
  for (const [kind, name] of Object.entries(run.providerNames)) {
    const at = kind === 'keyword' ? kws.find((k) => k.metrics.retrievedAt)?.metrics.retrievedAt ?? null : kind === 'serp' ? [...run.serps.values()][0]?.retrievedAt ?? null : null;
    dataSources.push({ name, kind: `${kind}_provider`, retrievedAt: at, note: name === 'mock' ? 'synthetic development data' : undefined });
  }
  const status = finalStatus ?? (run.failed.length ? 'partial' : 'completed');
  await SeoResearch.findByIdAndUpdate(run.researchId, {
    status,
    providers: run.providerNames,
    summary: {
      totalKeywords: kws.length,
      keywordsWithMetrics: kws.filter((k) => k.metrics.searchVolume !== null || k.metrics.keywordDifficulty !== null).length,
      keywordClusters: persisted.length,
      contentOpportunities: run.opportunityDocs.length,
      competitorsAnalyzed: run.competitorResults.length,
      pagesMapped: run.mappings.length,
      serpRequests: run.serps.size,
    },
    intentDistribution,
    dataSources,
    providerUsage: run.tracker.summary(),
    failedSteps: run.failed,
    limitations: limitations(run),
    comparison: run.comparison,
    generatedAt: new Date(),
    updatedAt: new Date(),
  });
}

function buildProviders(run: Run, research: any) {
  const raw = createProviders({ targetDomain: run.targetDomain, competitors: run.input.competitors, seeds: run.input.seedKeywords, useSearchConsole: run.input.settings.useSearchConsole }, run.deps.providers);
  run.providers = instrumentProviders(raw, { tracker: run.tracker, cache: run.cache, maxSerpRequests: Math.min(run.input.settings.maxSerpRequests, config.research.maxSerpRequests) });
  run.providerNames = Object.fromEntries(Object.entries(run.providers).map(([k, v]) => [k === 'ownedSite' ? 'owned_site' : k, (v as { name: string }).name]));
  void research;
}

function inputFromResearch(r: any): ResearchInput {
  return { projectId: String(r.projectId), target: r.target, seedKeywords: r.seedKeywords, competitors: r.competitors, businessDescription: r.businessDescription ?? undefined, industry: r.industry ?? undefined, settings: r.settings };
}

// ======================================================================= entry points

/** Full research pipeline. Never throws for step-level failures: results are saved and the failure is reported. */
async function runFull(run: Run) {
  const ok = await run.step('load_site', () => loadSite(run));
  if (!ok) {
    // a missing project is fatal; everything else depends on it
    for (const s of run.steps.filter((x) => x.status === 'pending')) s.status = 'skipped';
    return;
  }
  const discovered = await run.step('keyword_discovery', () => discoverKeywords(run));
  if (!discovered) {
    for (const s of run.steps.filter((x) => x.status === 'pending')) {
      s.status = 'skipped';
      s.detail = 'Skipped: keyword discovery produced no keywords';
    }
    return;
  }
  await run.step('keyword_metrics', () => fetchMetrics(run));
  await run.step('intent', () => classifyIntents(run));
  await persist(run, 'partial').catch((e) => logger.warn({ err: errMsg(e) }, 'checkpoint persist failed')); // checkpoint so partial results survive a later crash
  await run.step('serp', () => researchSerps(run));
  await run.step('clustering', async () => clusterStep(run));
  await run.step('page_mapping', async () => mapPages(run));
  await run.step('competitors', () => analyzeCompetitors(run));
  await run.step('content_gaps', async () => gaps(run));
  await run.step('scoring', async () => scoring(run));
  await run.step('report', async () => {
    await persist(run);
    return `${run.kwList.length} keywords, ${run.opportunityDocs.length} opportunities saved`;
  });
}

async function runRefreshKeywords(run: Run, researchDoc: any) {
  const stored = await KeywordModel.find({ researchId: oid(run.researchId) }).lean();
  const ok = await run.step('keyword_metrics', async () => {
    for (const d of stored as any[]) {
      run.kws.set(d.normalizedKeyword, {
        id: String(d._id), keyword: d.keyword, normalized: d.normalizedKeyword, sources: new Set(d.sources), isSeed: false, metrics: d.metrics, intent: d.intent, related: new Set(d.relatedKeywords),
        clusterId: d.clusterId ? String(d.clusterId) : null, ownedSite: d.ownedSite, scoreInputs: d.scoreInputs, opportunity: d.opportunity,
      });
    }
    return fetchMetrics(run, true);
  });
  await run.step('scoring', async () => {
    if (!ok) return 'Skipped re-scoring because the metrics refresh failed; stored scores unchanged';
    const volumeReference = run.kwList.map((k) => k.metrics.searchVolume).filter((v): v is number => v !== null);
    for (const k of run.kwList) {
      const si = (k.scoreInputs ?? {}) as any;
      k.opportunity = scoreOpportunity({ businessRelevance: si.businessRelevance ?? null, searchVolume: k.metrics.searchVolume, volumeReference, keywordDifficulty: k.metrics.keywordDifficulty, intent: k.intent.intent, intentConfidence: k.intent.confidence, bestMatchScore: si.bestMatchScore ?? null, mappingMinScore: si.mappingMinScore ?? research(researchDoc).mappingMinScore, mappingStrongScore: si.mappingStrongScore ?? research(researchDoc).mappingStrongScore }, run.deps.scoring);
      await KeywordModel.updateOne({ _id: oid(k.id) }, { $set: { metrics: k.metrics, opportunity: k.opportunity, rank: opportunityRank(k.opportunity), lastUpdated: new Date() } });
      await ContentOpportunity.updateMany({ researchId: oid(run.researchId), keywordId: oid(k.id) }, { $set: { priority: k.opportunity.priority, score: k.opportunity.score, rank: opportunityRank(k.opportunity), scoreDetail: k.opportunity } });
    }
    const withMetrics = run.kwList.filter((k) => k.metrics.searchVolume !== null || k.metrics.keywordDifficulty !== null).length;
    await SeoResearch.findByIdAndUpdate(run.researchId, { 'summary.keywordsWithMetrics': withMetrics, providerUsage: run.tracker.summary(), updatedAt: new Date() });
    return `${run.kwList.length} keywords re-scored`;
  });
}
const research = (doc: any) => ({ mappingMinScore: doc.settings.mappingMinScore as number, mappingStrongScore: doc.settings.mappingStrongScore as number });

async function runRefreshCompetitors(run: Run) {
  const rid = oid(run.researchId);
  const stored = await KeywordModel.find({ researchId: rid }).lean();
  const pageIds = new Set<string>();
  for (const d of stored as any[]) {
    const si = d.scoreInputs as any;
    const best = si?.bestPage;
    run.kws.set(d.normalizedKeyword, { id: String(d._id), keyword: d.keyword, normalized: d.normalizedKeyword, sources: new Set(d.sources), isSeed: d.sources.includes('user'), metrics: d.metrics, intent: d.intent, related: new Set(d.relatedKeywords), clusterId: null, ownedSite: d.ownedSite, scoreInputs: si, opportunity: d.opportunity });
    if (best?.pageId) pageIds.add(best.pageId);
    // rebuild "best page" for the comparison table from stored score inputs
    run.matches.set(d.normalizedKeyword, best?.pageId ? { best: { pageId: best.pageId, breakdown: { total: best.score, title: 0, h1: 0, url: 0, headings: 0, body: 0, exactPhraseInTitleOrH1: false } }, candidates: [] } : { best: null, candidates: [] });
    if (best?.pageId) run.index.push({ page: { id: best.pageId, url: best.url, title: null, h1: [], headings: [], bodyText: '', wordCount: 0, httpStatus: 200, extractionStatus: 'good' } } as unknown as PageIndexEntry);
  }
  await run.step('serp', () => researchSerps(run, true, false));
  await run.step('competitors', async () => {
    if (run.providers.competitor) {
      for (const domain of run.input.competitors) {
        try {
          run.competitorKeywords.set(domain, await run.providers.competitor.getCompetitorKeywords({ domain, target: run.input.target, limit: Math.min(100, run.input.settings.maxKeywords), force: true }));
        } catch (e) {
          run.competitorErrors.set(domain, errMsg(e));
          run.soft('competitors', `Competitor keywords failed for ${domain}: ${errMsg(e)}`);
        }
      }
    }
    const unmapped = new Set(run.kwList.filter((k) => !run.matches.get(k.normalized)?.best).map((k) => k.normalized));
    run.competitorResults = run.input.competitors.map((domain) => analyzeCompetitor({ domain, serps: [...run.serps.values()], providerKeywords: run.competitorKeywords.get(domain) ?? [], unmappedKeywords: unmapped, researchKeywords: new Set(run.kws.keys()), providerFailed: run.competitorErrors.get(domain) ?? null }));
    buildComparisonTable(run);
    await CompetitorModel.deleteMany({ researchId: rid });
    if (run.competitorResults.length) await CompetitorModel.insertMany(run.competitorResults.map((c) => ({ researchId: rid, domain: c.domain, rankingPages: c.rankingPages, keywordsRanking: c.keywordsRanking, keywordOverlap: c.keywordOverlap, uniqueKeywordOpportunities: c.uniqueKeywordOpportunities, contentTopics: c.contentTopics, contentFormats: c.contentFormats, providerData: c.providerData, note: c.note, lastUpdated: new Date(c.lastUpdated) })));
    await SeoResearch.findByIdAndUpdate(run.researchId, { comparison: run.comparison, 'summary.competitorsAnalyzed': run.competitorResults.length, providerUsage: run.tracker.summary(), updatedAt: new Date() });
    return `${run.competitorResults.length} competitors refreshed (content-gap findings are not recomputed; re-run full research for that)`;
  });
}

export async function executeResearchJob(jobId: string, deps: RunDeps = {}): Promise<void> {
  const job = await ResearchJob.findById(jobId);
  if (!job) throw new Error('Research job not found');
  const researchDoc: any = await SeoResearch.findById(job.researchId).lean();
  if (!researchDoc) throw new Error('Research not found');

  const type = job.type as 'full' | 'refresh_keywords' | 'refresh_competitors';
  const names = type === 'full' ? FULL_STEPS : type === 'refresh_keywords' ? REFRESH_KEYWORD_STEPS : REFRESH_COMPETITOR_STEPS;
  const run = new Run(jobId, String(job.researchId), deps, names);
  run.input = inputFromResearch(researchDoc);
  run.targetDomain = researchDoc.targetDomain;
  run.brandTerms = [run.targetDomain.split('.')[0], ...run.input.competitors.map((c) => c.split('.')[0])].filter((b) => b.length >= 3);

  await ResearchJob.findByIdAndUpdate(jobId, { status: 'active', startedAt: new Date(), steps: run.steps });
  await SeoResearch.findByIdAndUpdate(run.researchId, { status: 'running', updatedAt: new Date() });

  try {
    buildProviders(run, researchDoc);
  } catch (err) {
    // unusable provider configuration is a clear, fast failure (never a silent switch to mock data)
    await ResearchJob.findByIdAndUpdate(jobId, { status: 'failed', error: errMsg(err), finishedAt: new Date() });
    await SeoResearch.findByIdAndUpdate(run.researchId, { status: type === 'full' ? 'failed' : researchDoc.status, updatedAt: new Date() });
    return;
  }

  try {
    if (type === 'full') await runFull(run);
    else if (type === 'refresh_keywords') await runRefreshKeywords(run, researchDoc);
    else await runRefreshCompetitors(run);
  } catch (err) {
    run.failed.push({ step: 'report', error: `Unexpected error: ${errMsg(err)}` });
    logger.error({ err, jobId }, 'research run crashed');
    if (type === 'full' && run.kws.size > 0) await persist(run, 'partial').catch(() => undefined);
  }

  const fatal = type === 'full' && run.kws.size === 0;
  const discoveryFailed = run.steps.find((s) => s.name === 'load_site')?.status === 'failed' || run.steps.find((s) => s.name === 'keyword_discovery')?.status === 'failed';
  const status = fatal || (type === 'full' && discoveryFailed) ? 'failed' : 'completed';
  if (type === 'full' && status === 'failed') {
    await SeoResearch.findByIdAndUpdate(run.researchId, { status: 'failed', failedSteps: run.failed, providerUsage: run.tracker.summary(), updatedAt: new Date() });
  } else if (type !== 'full') {
    await SeoResearch.findByIdAndUpdate(run.researchId, { status: run.failed.length ? 'partial' : 'completed', failedSteps: [...(researchDoc.failedSteps ?? []), ...run.failed], updatedAt: new Date() });
  }
  await run.saveJob({ status, partial: run.failed.length > 0, error: status === 'failed' ? (run.failed[0]?.error ?? 'Research failed') : null, finishedAt: new Date(), progress: 100 });
}
