import mongoose from 'mongoose';
import { config } from '../../../config';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../../../shared/errors';
import { CrawlProject, CrawledPage } from '../../scraper/models';
import { ContentOpportunity, CompetitorModel, KeywordCluster, KeywordModel, PageMappingModel, ResearchJob, SeoResearch } from '../models';
import { createProviders, providerStatus } from '../providers/factory';
import { enqueueResearch } from '../queues/researchQueue';
import { RESEARCH_SCHEMA_VERSION, type ResearchInput, type SeoResearchOutput } from '../types';
import { hashKey } from '../utils/keywordNormalizer';
import { executeResearchJob, type RunDeps } from './researchRunner';

/** Test/ops seam: lets tests inject mock providers and caches without touching the pipeline. */
export const researchRuntime: { deps: RunDeps } = { deps: {} };

const oid = (s: string) => new mongoose.Types.ObjectId(s);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : (d as string | null));

const runJob = (jobId: string) => executeResearchJob(jobId, researchRuntime.deps);

// ------------------------------------------------------------------ serializers (Mongo doc -> API shape)
export const ser = {
  keyword: (d: any) => ({
    id: String(d._id),
    keyword: d.keyword,
    normalizedKeyword: d.normalizedKeyword,
    sources: d.sources,
    metrics: d.metrics,
    country: d.country,
    language: d.language,
    searchIntent: d.searchIntent,
    intentConfidence: d.intentConfidence,
    intent: d.intent,
    relatedKeywords: d.relatedKeywords,
    clusterId: d.clusterId ? String(d.clusterId) : null,
    opportunity: d.opportunity ?? null,
    ownedSite: d.ownedSite ?? null,
    lastUpdated: iso(d.lastUpdated),
  }),
  cluster: (d: any) => ({
    id: String(d._id),
    name: d.name,
    primaryKeyword: d.primaryKeyword,
    secondaryKeywords: d.secondaryKeywords,
    searchIntent: d.searchIntent,
    relatedPageIds: (d.relatedPageIds ?? []).map(String),
    recommendedContentType: d.recommendedContentType,
    confidence: d.confidence,
    keywordCount: d.keywordCount,
  }),
  opportunity: (d: any) => ({
    id: String(d._id),
    type: d.type,
    keyword: d.keyword,
    keywordId: d.keywordId ? String(d.keywordId) : null,
    priority: d.priority,
    score: d.score,
    scoreDetail: d.scoreDetail,
    recommendedAction: d.recommendedAction,
    existingPageIds: (d.existingPageIds ?? []).map(String),
    competitorUrls: d.competitorUrls,
    reason: d.reason,
    evidence: d.evidence,
    confidence: d.confidence,
    status: d.status,
  }),
  mapping: (d: any) => ({
    pageId: String(d.pageId),
    url: d.url,
    title: d.title,
    primaryKeyword: d.primaryKeyword,
    secondaryKeywords: d.secondaryKeywords,
    searchIntent: d.searchIntent,
    clusterId: d.clusterId ? String(d.clusterId) : null,
    titleRelevance: d.titleRelevance,
    headingRelevance: d.headingRelevance,
    missingSubtopics: d.missingSubtopics,
    recommendations: d.recommendations,
    matchScore: d.matchScore,
  }),
  competitor: (d: any) => ({
    id: String(d._id),
    domain: d.domain,
    rankingPages: d.rankingPages,
    keywordOverlap: d.keywordOverlap,
    uniqueKeywordOpportunities: d.uniqueKeywordOpportunities,
    keywordsRankingCount: (d.keywordsRanking ?? []).length,
    contentTopics: d.contentTopics,
    contentFormats: d.contentFormats,
    providerData: d.providerData,
    note: d.note,
    lastUpdated: iso(d.lastUpdated),
  }),
  job: (j: any) => ({
    jobId: String(j._id),
    researchId: String(j.researchId),
    projectId: String(j.projectId),
    type: j.type,
    status: j.status,
    partial: j.partial,
    progress: j.progress,
    steps: j.steps,
    failedSteps: j.failedSteps,
    providerUsage: j.providerUsage,
    estimatedCostUsd: j.estimatedCostUsd,
    error: j.error,
    queuedAt: iso(j.queuedAt),
    startedAt: iso(j.startedAt),
    finishedAt: iso(j.finishedAt),
  }),
};

const page = (q: { page: number; limit: number }) => ({ skip: (q.page - 1) * q.limit, limit: q.limit });
const envelope = <T>(items: T[], total: number, q: { page: number; limit: number }) => ({ items, total, page: q.page, limit: q.limit, totalPages: Math.max(1, Math.ceil(total / q.limit)) });

async function mustResearch(researchId: string) {
  const r = await SeoResearch.findById(researchId).lean();
  if (!r) throw new NotFoundError('Research');
  return r as any;
}

// ------------------------------------------------------------------ start
export async function startResearch(body: Omit<ResearchInput, 'projectId'> & { projectId: string }) {
  const project = await CrawlProject.findById(body.projectId).lean();
  if (!project) throw new NotFoundError('Crawl project');
  const usable = await CrawledPage.countDocuments({ projectId: body.projectId, extractionStatus: { $ne: 'failed' }, httpStatus: { $lt: 400 } });
  if (body.seedKeywords.length === 0 && usable === 0) {
    throw new ValidationError('Nothing to research from: provide seedKeywords, or crawl the project first so keywords can be derived from its pages');
  }
  // Fail fast on provider misconfiguration (e.g. dataforseo selected without credentials) instead of inside a background job.
  createProviders({ targetDomain: (project as any).rootDomain, competitors: body.competitors, seeds: body.seedKeywords, useSearchConsole: body.settings.useSearchConsole }, researchRuntime.deps.providers);

  const paramsHash = hashKey(body.projectId, JSON.stringify(body.target), [...body.seedKeywords].sort().join('|'), [...body.competitors].sort().join('|'), body.businessDescription, body.industry, JSON.stringify(body.settings), config.research.provider);
  const existing = await SeoResearch.findOne({ paramsHash, status: { $in: ['pending', 'running'] } }).lean();
  if (existing) {
    const job = await ResearchJob.findOne({ researchId: (existing as any)._id, status: { $in: ['queued', 'active'] } }).sort({ queuedAt: -1 }).lean();
    if (job) return { research: existing as any, job: job as any, deduplicated: true };
  }

  const research = await SeoResearch.create({
    projectId: oid(body.projectId),
    targetDomain: (project as any).rootDomain.replace(/^www\./, ''),
    target: body.target,
    seedKeywords: body.seedKeywords,
    competitors: body.competitors,
    businessDescription: body.businessDescription ?? null,
    industry: body.industry ?? null,
    settings: body.settings,
    status: 'pending',
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    paramsHash,
  });
  const job = await ResearchJob.create({ researchId: research._id, projectId: research.projectId, type: 'full', status: 'queued' });
  await dispatch(String(job._id), String(research._id), 'full');
  return { research: research.toObject() as any, job: job.toObject() as any, deduplicated: false };
}

async function dispatch(jobId: string, researchId: string, type: string) {
  try {
    await enqueueResearch(jobId, runJob);
  } catch (err) {
    await ResearchJob.findByIdAndUpdate(jobId, { status: 'failed', error: `Could not enqueue: ${(err as Error).message}`, finishedAt: new Date() });
    if (type === 'full') await SeoResearch.findByIdAndUpdate(researchId, { status: 'failed' });
    throw new ServiceUnavailableError('Queue unavailable (is Redis running? Set QUEUE_MODE=inline for local runs)');
  }
}

async function startRefresh(researchId: string, type: 'refresh_keywords' | 'refresh_competitors') {
  const r = await mustResearch(researchId);
  if (['pending', 'running'].includes(r.status)) throw new ValidationError('Research is still running; wait for it to finish before refreshing');
  if (r.status === 'failed') throw new ValidationError('Research failed; start a new research instead of refreshing');
  const active = await ResearchJob.findOne({ researchId, status: { $in: ['queued', 'active'] } }).lean();
  if (active) return { job: active as any, deduplicated: true };
  // refreshing competitors with no competitors configured is a caller error, not a silent no-op
  if (type === 'refresh_competitors' && (r.competitors ?? []).length === 0) throw new ValidationError('This research has no competitor domains to refresh');
  const job = await ResearchJob.create({ researchId: oid(researchId), projectId: r.projectId, type, status: 'queued' });
  await dispatch(String(job._id), researchId, type);
  return { job: job.toObject() as any, deduplicated: false };
}
export const refreshKeywords = (id: string) => startRefresh(id, 'refresh_keywords');
export const refreshCompetitors = (id: string) => startRefresh(id, 'refresh_competitors');

export async function getJob(jobId: string) {
  const job = await ResearchJob.findById(jobId).lean();
  if (!job) throw new NotFoundError('Research job');
  return ser.job(job);
}

// ------------------------------------------------------------------ queries
export async function getReport(researchId: string) {
  const r = await mustResearch(researchId);
  const rid = oid(researchId);
  const [top, clusters, gaps, mappings, jobs] = await Promise.all([
    ContentOpportunity.find({ researchId: rid }).sort({ rank: -1 }).limit(10).lean(),
    KeywordCluster.find({ researchId: rid }).sort({ keywordCount: -1 }).limit(50).lean(),
    ContentOpportunity.find({ researchId: rid }).sort({ rank: -1 }).limit(50).lean(),
    PageMappingModel.find({ researchId: rid }).sort({ matchScore: -1 }).limit(50).lean(),
    ResearchJob.find({ researchId: rid }).sort({ queuedAt: -1 }).limit(5).lean(),
  ]);
  const topKeywords = await KeywordModel.find({ researchId: rid, 'opportunity.score': { $ne: null } }).sort({ rank: -1 }).limit(10).lean();
  return {
    researchId,
    projectId: String(r.projectId),
    status: r.status,
    schemaVersion: r.schemaVersion,
    targetDomain: r.targetDomain,
    target: r.target,
    seedKeywords: r.seedKeywords,
    competitors: r.competitors,
    settings: r.settings,
    summary: r.summary,
    intentDistribution: r.intentDistribution,
    topKeywordOpportunities: topKeywords.map(ser.keyword),
    topOpportunities: top.map(ser.opportunity),
    clusters: clusters.map(ser.cluster),
    contentGaps: gaps.map(ser.opportunity),
    pageMappings: mappings.map(ser.mapping),
    competitorComparison: r.comparison ?? [],
    dataSources: r.dataSources,
    providerUsage: r.providerUsage,
    providers: r.providers,
    failedSteps: r.failedSteps,
    limitations: r.limitations,
    recentJobs: jobs.map(ser.job),
    createdAt: iso(r.createdAt),
    generatedAt: iso(r.generatedAt),
  };
}

export async function listKeywords(researchId: string, q: any) {
  await mustResearch(researchId);
  const filter: Record<string, unknown> = { researchId: oid(researchId) };
  if (q.search) filter.normalizedKeyword = { $regex: escapeRe(q.search.toLowerCase()) };
  if (q.intent) filter.searchIntent = q.intent;
  if (q.priority) filter['opportunity.priority'] = q.priority;
  if (q.clusterId) filter.clusterId = oid(q.clusterId);
  if (q.hasMetrics === 'true') filter['metrics.searchVolume'] = { $ne: null };
  if (q.hasMetrics === 'false') filter['metrics.searchVolume'] = null;
  const field = { opportunity: 'rank', volume: 'metrics.searchVolume', difficulty: 'metrics.keywordDifficulty', keyword: 'normalizedKeyword' }[q.sort as string]!;
  const dir = q.order === 'asc' ? 1 : -1;
  const { skip, limit } = page(q);
  // nulls sort first ascending / last descending in Mongo; push unknown metrics to the end in both directions via a secondary key
  const [items, total] = await Promise.all([
    KeywordModel.find(filter).sort({ [field]: dir, normalizedKeyword: 1 }).skip(skip).limit(limit).lean(),
    KeywordModel.countDocuments(filter),
  ]);
  return envelope(items.map(ser.keyword), total, q);
}

export async function getKeyword(researchId: string, keywordId: string) {
  await mustResearch(researchId);
  const k: any = await KeywordModel.findOne({ _id: keywordId, researchId: oid(researchId) }).lean();
  if (!k) throw new NotFoundError('Keyword');
  const [cluster, opps, mapping] = await Promise.all([
    k.clusterId ? KeywordCluster.findById(k.clusterId).lean() : null,
    ContentOpportunity.find({ researchId: oid(researchId), keywordId: k._id }).lean(),
    k.scoreInputs?.bestPage?.pageId ? PageMappingModel.findOne({ researchId: oid(researchId), pageId: oid(k.scoreInputs.bestPage.pageId) }).lean() : null,
  ]);
  return { ...ser.keyword(k), scoreInputs: k.scoreInputs ?? null, cluster: cluster ? ser.cluster(cluster) : null, bestMatchingPage: k.scoreInputs?.bestPage ?? null, pageMapping: mapping ? ser.mapping(mapping) : null, opportunities: opps.map(ser.opportunity) };
}

export async function listClusters(researchId: string, q: any) {
  await mustResearch(researchId);
  const filter: Record<string, unknown> = { researchId: oid(researchId) };
  if (q.intent) filter.searchIntent = q.intent;
  const { skip, limit } = page(q);
  const [items, total] = await Promise.all([KeywordCluster.find(filter).sort({ keywordCount: -1, primaryKeyword: 1 }).skip(skip).limit(limit).lean(), KeywordCluster.countDocuments(filter)]);
  return envelope(items.map(ser.cluster), total, q);
}

export async function listCompetitors(researchId: string, q: any) {
  const r = await mustResearch(researchId);
  const { skip, limit } = page(q);
  const filter = { researchId: oid(researchId) };
  const [items, total] = await Promise.all([CompetitorModel.find(filter).sort({ domain: 1 }).skip(skip).limit(limit).lean(), CompetitorModel.countDocuments(filter)]);
  return { ...envelope(items.map(ser.competitor), total, q), comparison: r.comparison ?? [], note: 'Competitor authority, backlinks and traffic are not collected. "not_checked" means no SERP/provider data covered that keyword; it is not evidence the competitor does not rank.' };
}

export async function listOpportunities(researchId: string, q: any, gapsOnly = false) {
  const r = await mustResearch(researchId);
  const filter: Record<string, unknown> = { researchId: oid(researchId) };
  if (q.type) filter.type = q.type;
  if (q.priority) filter.priority = q.priority;
  if (q.status) filter.status = q.status;
  const { skip, limit } = page(q);
  const [items, total, byType] = await Promise.all([
    ContentOpportunity.find(filter).sort({ rank: -1, confidence: -1 }).skip(skip).limit(limit).lean(),
    ContentOpportunity.countDocuments(filter),
    gapsOnly ? ContentOpportunity.aggregate([{ $match: { researchId: oid(researchId) } }, { $group: { _id: '$type', count: { $sum: 1 } } }]) : Promise.resolve([]),
  ]);
  const base = envelope(items.map(ser.opportunity), total, q);
  if (!gapsOnly) return base;
  const reason = (r.limitations as string[]).find((l) => /No usable crawled pages/.test(l)) ?? null;
  return { ...base, countsByType: Object.fromEntries((byType as any[]).map((b) => [b._id, b.count])), unavailableReason: total === 0 ? reason : null };
}

export async function listPageMapping(researchId: string, q: any) {
  await mustResearch(researchId);
  const filter: Record<string, unknown> = { researchId: oid(researchId) };
  if (q.search) filter.url = { $regex: escapeRe(q.search) };
  const { skip, limit } = page(q);
  const [items, total] = await Promise.all([PageMappingModel.find(filter).sort({ matchScore: -1, url: 1 }).skip(skip).limit(limit).lean(), PageMappingModel.countDocuments(filter)]);
  return envelope(items.map(ser.mapping), total, q);
}

/** Full versioned contract for downstream agents (Modules 3-5). */
export async function buildOutput(researchId: string, maxKeywords = 1000): Promise<SeoResearchOutput> {
  const r = await mustResearch(researchId);
  const rid = oid(researchId);
  const [kws, clusters, comps, opps, maps] = await Promise.all([
    KeywordModel.find({ researchId: rid }).sort({ rank: -1 }).limit(maxKeywords).lean(),
    KeywordCluster.find({ researchId: rid }).lean(),
    CompetitorModel.find({ researchId: rid }).lean(),
    ContentOpportunity.find({ researchId: rid }).sort({ rank: -1 }).lean(),
    PageMappingModel.find({ researchId: rid }).lean(),
  ]);
  const opportunities = opps.map(ser.opportunity);
  return {
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    researchId,
    projectId: String(r.projectId),
    targetDomain: r.targetDomain,
    target: r.target,
    keywordResearch: kws.map(ser.keyword) as any,
    keywordClusters: clusters.map(ser.cluster) as any,
    competitorAnalysis: comps.map((c: any) => ({
      domain: c.domain,
      rankingPages: c.rankingPages,
      keywordsRanking: c.keywordsRanking,
      keywordOverlap: c.keywordOverlap,
      uniqueKeywordOpportunities: c.uniqueKeywordOpportunities,
      contentTopics: c.contentTopics,
      contentFormats: c.contentFormats,
      providerData: c.providerData,
      note: c.note,
      lastUpdated: iso(c.lastUpdated)!,
    })),
    contentGaps: opportunities as any,
    pageKeywordMappings: maps.map(ser.mapping) as any,
    opportunities: opportunities as any,
    summary: r.summary,
    intentDistribution: r.intentDistribution,
    dataSources: r.dataSources,
    providerUsage: r.providerUsage,
    failedSteps: r.failedSteps,
    limitations: r.limitations,
    generatedAt: iso(r.generatedAt) ?? new Date().toISOString(),
  };
}

export { providerStatus };
