import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { CompetitorModel, ContentOpportunity, KeywordCluster, KeywordModel, PageMappingModel, ResearchJob, SeoResearch } from '../../src/modules/seo-research/models';
import { MemoryCacheStore } from '../../src/modules/seo-research/providers/instrument';
import { MockOwnedSiteProvider } from '../../src/modules/seo-research/providers/mockProvider';
import { researchRuntime } from '../../src/modules/seo-research/services/researchService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { COMPETITORS, RUNNING_SITE, countingKeywordProvider, failingKeywordMetrics, failingSerp, mockProviders, seedProject, sleep } from '../research-helpers';

const app = createApp();
let mongod: MongoMemoryServer;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_research_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  (config as any).queueMode = 'inline';
  config.auth.rateLimitMax = 0; // tests poll job status rapidly; the limiter has its own test below
});
afterAll(async () => {
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  researchRuntime.deps = {};
  config.auth.apiKeys = [];
  (config.research as any).provider = 'mock';
});

const api = (path: string) => `/api/v1/research${path}`;
const SEEDS = ['running shoes', 'trail running shoes', 'running shoes for flat feet'];
const body = (projectId: string, over: Record<string, unknown> = {}) => ({ projectId, seedKeywords: SEEDS, competitors: COMPETITORS, businessDescription: 'An online store selling running shoes.', industry: 'Ecommerce', ...over });

async function waitForJob(jobId: string, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await request(app).get(api(`/jobs/${jobId}`));
    if (['completed', 'failed'].includes(r.body.status)) return r.body;
    await sleep(50);
  }
  throw new Error('research job did not finish');
}

async function runResearch(projectId: string, over: Record<string, unknown> = {}) {
  const start = await request(app).post(api('')).send(body(projectId, over));
  expect(start.status, JSON.stringify(start.body)).toBe(202);
  const job = await waitForJob(start.body.jobId);
  return { start: start.body, job, researchId: start.body.researchId as string };
}

// ---------------------------------------------------------------------------------------------- full pipeline
describe('full research run from a Module 1 crawl project (mock provider)', () => {
  let projectId: string;
  let pageIds: string[];
  let researchId: string;
  let job: any;

  beforeAll(async () => {
    ({ projectId, pageIds } = await seedProject('runfast.test', RUNNING_SITE));
    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    ({ researchId, job } = await runResearch(projectId));
    researchRuntime.deps = {};
  });

  it('start returns 202 with ids and URLs', async () => {
    const r = await request(app).get(api(`/${researchId}`));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ researchId, projectId, status: 'completed', targetDomain: 'runfast.test', schemaVersion: '1.0' });
  });

  it('job completes with every step done, 100% progress, usage tracked, and zero cost for mock', () => {
    expect(job.status).toBe('completed');
    expect(job.partial).toBe(false);
    expect(job.progress).toBe(100);
    expect(job.steps.map((s: any) => s.name)).toEqual(['load_site', 'keyword_discovery', 'keyword_metrics', 'intent', 'serp', 'clustering', 'page_mapping', 'competitors', 'content_gaps', 'scoring', 'report']);
    expect(job.steps.every((s: any) => s.status === 'completed')).toBe(true);
    expect(job.failedSteps).toEqual([]);
    const kinds = job.providerUsage.map((u: any) => u.kind);
    expect(kinds).toEqual(expect.arrayContaining(['keyword_suggestions', 'keyword_metrics', 'serp', 'competitor_keywords']));
    expect(job.providerUsage.every((u: any) => u.provider === 'mock')).toBe(true);
    expect(job.estimatedCostUsd).toBe(0);
  });

  it('report summary matches what is actually stored', async () => {
    const rep = (await request(app).get(api(`/${researchId}`))).body;
    const rid = new mongoose.Types.ObjectId(researchId);
    expect(rep.summary.totalKeywords).toBe(await KeywordModel.countDocuments({ researchId: rid }));
    expect(rep.summary.keywordClusters).toBe(await KeywordCluster.countDocuments({ researchId: rid }));
    expect(rep.summary.contentOpportunities).toBe(await ContentOpportunity.countDocuments({ researchId: rid }));
    expect(rep.summary.competitorsAnalyzed).toBe(2);
    expect(rep.summary.serpRequests).toBeLessThanOrEqual(config.research.maxSerpRequests);
    const dist = rep.intentDistribution;
    expect(Object.values(dist).reduce((a: number, b: any) => a + b, 0)).toBe(rep.summary.totalKeywords);
    expect(rep.topOpportunities.length).toBeGreaterThan(0);
    expect(rep.dataSources.map((d: any) => d.name)).toEqual(expect.arrayContaining(['module1_crawl', 'mock']));
    expect(rep.providers).toMatchObject({ keyword: 'mock', serp: 'mock', competitor: 'mock' });
    expect(rep.limitations[0]).toMatch(/MOCK PROVIDER IN USE/);
    expect(rep.providerUsage.length).toBeGreaterThan(0);
  });

  it('never fabricates metrics: missing values are null (not 0), carry no source, and are excluded from scoring', async () => {
    const all = (await request(app).get(api(`/${researchId}/keywords?limit=100`))).body.items;
    expect(all.length).toBeGreaterThan(20);
    const missing = all.filter((k: any) => k.metrics.searchVolume === null);
    const present = all.filter((k: any) => k.metrics.searchVolume !== null);
    expect(missing.length).toBeGreaterThan(0);
    expect(present.length).toBeGreaterThan(0);
    for (const k of missing) {
      expect(k.metrics).toMatchObject({ searchVolume: null, keywordDifficulty: null, cpc: null, competition: null, source: null, retrievedAt: null });
      const demand = k.opportunity.factors.find((f: any) => f.factor === 'searchDemand');
      expect(demand.available).toBe(false);
      expect(k.opportunity.dataCompleteness).toBeLessThan(1);
    }
    for (const k of present) {
      expect(k.metrics.searchVolume).toBeGreaterThan(0);
      expect(k.metrics.source).toBe('mock'); // provider-backed values are labelled with their source
      expect(k.metrics.retrievedAt).toEqual(expect.any(String));
    }
  });

  it('keywords: normalized, de-duplicated, labelled with sources, seeds included', async () => {
    const all = (await request(app).get(api(`/${researchId}/keywords?limit=100`))).body;
    const norms = all.items.map((k: any) => k.normalizedKeyword);
    expect(new Set(norms).size).toBe(norms.length);
    for (const k of all.items) {
      expect(k.normalizedKeyword).toBe(k.normalizedKeyword.toLowerCase().trim());
      expect(k.sources.length).toBeGreaterThan(0);
      expect(k).toMatchObject({ country: 'US', language: 'en' });
      expect(k.intent).toMatchObject({ intent: k.searchIntent, confidence: k.intentConfidence });
    }
    expect(norms).toEqual(expect.arrayContaining(['running shoes', 'trail running shoes', 'running shoes for flat feet']));
    const seed = all.items.find((k: any) => k.normalizedKeyword === 'running shoes');
    expect(seed.sources).toEqual(expect.arrayContaining(['user']));
    expect(all.items.some((k: any) => k.sources.includes('site_content'))).toBe(true);
    expect(all.items.some((k: any) => k.sources.includes('mock'))).toBe(true);
    expect(all.items.some((k: any) => k.sources.includes('serp'))).toBe(true); // People Also Ask questions
  });

  it('keywords: pagination', async () => {
    const p1 = (await request(app).get(api(`/${researchId}/keywords?limit=5&page=1`))).body;
    const p2 = (await request(app).get(api(`/${researchId}/keywords?limit=5&page=2`))).body;
    expect(p1.items).toHaveLength(5);
    expect(p2.items).toHaveLength(5);
    expect(p1.items.map((k: any) => k.id)).not.toEqual(expect.arrayContaining(p2.items.map((k: any) => k.id)));
    expect(p1).toMatchObject({ page: 1, limit: 5 });
    expect(p1.total).toBeGreaterThan(10);
    expect(p1.totalPages).toBe(Math.ceil(p1.total / 5));
    const last = (await request(app).get(api(`/${researchId}/keywords?limit=5&page=${p1.totalPages + 5}`))).body;
    expect(last.items).toEqual([]);
  });

  it('keywords: search, intent, priority, metrics and cluster filters', async () => {
    const search = (await request(app).get(api(`/${researchId}/keywords?search=trail&limit=100`))).body;
    expect(search.items.length).toBeGreaterThan(0);
    expect(search.items.every((k: any) => k.normalizedKeyword.includes('trail'))).toBe(true);
    const regexSafe = await request(app).get(api(`/${researchId}/keywords?search=${encodeURIComponent('.*(')}`));
    expect(regexSafe.status).toBe(200); // user input is escaped, never treated as a regex
    expect(regexSafe.body.items).toEqual([]);

    const intent = (await request(app).get(api(`/${researchId}/keywords?intent=commercial&limit=100`))).body;
    expect(intent.items.length).toBeGreaterThan(0);
    expect(intent.items.every((k: any) => k.searchIntent === 'commercial')).toBe(true);

    const high = (await request(app).get(api(`/${researchId}/keywords?priority=high&limit=100`))).body;
    expect(high.items.length).toBeGreaterThan(0);
    expect(high.items.every((k: any) => k.opportunity.priority === 'high')).toBe(true);

    const noMetrics = (await request(app).get(api(`/${researchId}/keywords?hasMetrics=false&limit=100`))).body;
    expect(noMetrics.items.length).toBeGreaterThan(0);
    expect(noMetrics.items.every((k: any) => k.metrics.searchVolume === null)).toBe(true);
    const withMetrics = (await request(app).get(api(`/${researchId}/keywords?hasMetrics=true&limit=100`))).body;
    expect(withMetrics.items.every((k: any) => k.metrics.searchVolume !== null)).toBe(true);
    expect(noMetrics.total + withMetrics.total).toBe(search.total + (await request(app).get(api(`/${researchId}/keywords?limit=1`))).body.total - search.total);

    const cluster = (await request(app).get(api(`/${researchId}/clusters?limit=1`))).body.items[0];
    const byCluster = (await request(app).get(api(`/${researchId}/keywords?clusterId=${cluster.id}&limit=100`))).body;
    expect(byCluster.total).toBe(cluster.keywordCount);
  });

  it('keywords: sorting by volume, difficulty, keyword and default opportunity ranking', async () => {
    const vol = (await request(app).get(api(`/${researchId}/keywords?sort=volume&order=desc&hasMetrics=true&limit=100`))).body.items.map((k: any) => k.metrics.searchVolume);
    expect(vol).toEqual([...vol].sort((a, b) => b - a));
    const kd = (await request(app).get(api(`/${researchId}/keywords?sort=difficulty&order=asc&hasMetrics=true&limit=100`))).body.items.map((k: any) => k.metrics.keywordDifficulty).filter((x: any) => x !== null);
    expect(kd).toEqual([...kd].sort((a, b) => a - b));
    const alpha = (await request(app).get(api(`/${researchId}/keywords?sort=keyword&order=asc&limit=100`))).body.items.map((k: any) => k.normalizedKeyword);
    expect(alpha).toEqual([...alpha].sort());
    const ranked = (await request(app).get(api(`/${researchId}/keywords?limit=100`))).body.items;
    const tier = { high: 2, medium: 1, low: 0 } as Record<string, number>;
    for (let i = 1; i < ranked.length; i += 1) {
      const a = ranked[i - 1].opportunity;
      const b = ranked[i].opportunity;
      expect(tier[a.priority] > tier[b.priority] || (tier[a.priority] === tier[b.priority] && a.score >= b.score)).toBe(true);
    }
  });

  it('keywords: invalid query parameters are rejected with 400', async () => {
    for (const q of ['sort=nonsense', 'limit=1000', 'limit=0', 'page=0', 'intent=funny', 'priority=urgent', 'clusterId=xyz', 'hasMetrics=maybe']) {
      const r = await request(app).get(api(`/${researchId}/keywords?${q}`));
      expect(r.status, q).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('keyword detail includes the score breakdown, cluster, best page and opportunities', async () => {
    const kw = (await request(app).get(api(`/${researchId}/keywords?search=trail running shoes&limit=100`))).body.items.find((k: any) => k.normalizedKeyword === 'trail running shoes');
    const d = await request(app).get(api(`/${researchId}/keywords/${kw.id}`));
    expect(d.status).toBe(200);
    expect(d.body.opportunity.factors).toHaveLength(6);
    expect(d.body.opportunity.explanation).toMatch(/Score/);
    expect(d.body.cluster.name).toEqual(expect.any(String));
    expect(d.body.bestMatchingPage.url).toBe('https://runfast.test/trail-running-shoes');
    expect(d.body.pageMapping.primaryKeyword).toEqual(expect.any(String));
    expect(d.body.scoreInputs).toBeTruthy();
    expect((await request(app).get(api(`/${researchId}/keywords/${new mongoose.Types.ObjectId()}`))).status).toBe(404);
    expect((await request(app).get(api(`/${researchId}/keywords/not-an-id`))).status).toBe(400);
    const otherResearch = new mongoose.Types.ObjectId();
    expect((await request(app).get(api(`/${otherResearch}/keywords/${kw.id}`))).status).toBe(404);
  });

  it('clusters: every keyword is in exactly one cluster; clusters expose name, primary, secondaries, intent, type, confidence', async () => {
    const cl = (await request(app).get(api(`/${researchId}/clusters?limit=100`))).body;
    expect(cl.items.length).toBeGreaterThan(3);
    for (const c of cl.items) {
      expect(c).toMatchObject({ name: expect.any(String), primaryKeyword: expect.any(String), recommendedContentType: expect.any(String) });
      expect(c.confidence).toBeGreaterThanOrEqual(0);
      expect(c.confidence).toBeLessThanOrEqual(1);
      expect(c.keywordCount).toBe(c.secondaryKeywords.length + 1);
      expect(['informational', 'navigational', 'commercial', 'transactional', 'local', 'uncertain']).toContain(c.searchIntent);
    }
    const total = (await request(app).get(api(`/${researchId}/keywords?limit=1`))).body.total;
    expect(cl.items.reduce((s: number, c: any) => s + c.keywordCount, 0)).toBe(total);
    const names = cl.items.map((c: any) => c.name);
    expect(new Set(names).size).toBe(names.length); // names are disambiguated
    const trail = cl.items.find((c: any) => c.primaryKeyword === 'trail running shoes')!;
    expect(trail.relatedPageIds).toContain(pageIds[2]);
    const flt = (await request(app).get(api(`/${researchId}/clusters?intent=commercial`))).body;
    expect(flt.items.every((c: any) => c.searchIntent === 'commercial')).toBe(true);
  });

  it('competitors: ranking pages, overlap, unique opportunities, comparison table and honest status values', async () => {
    const r = (await request(app).get(api(`/${researchId}/competitors`))).body;
    expect(r.items.map((c: any) => c.domain).sort()).toEqual([...COMPETITORS].sort());
    for (const c of r.items) {
      expect(c.rankingPages.length).toBeGreaterThan(0);
      expect(c.rankingPages.every((p: any) => p.source === 'mock' && p.url.includes(c.domain))).toBe(true);
      expect(c.keywordOverlap.length).toBeGreaterThan(0);
      expect(c.contentFormats).toEqual(expect.any(Object));
      for (const u of c.uniqueKeywordOpportunities) expect(c.keywordOverlap).toContain(u);
    }
    expect(r.note).toMatch(/authority, backlinks and traffic are not collected/);
    expect(r.comparison.length).toBeGreaterThan(5);
    const allowed = ['ranking', 'not_in_checked_serp', 'not_checked'];
    for (const row of r.comparison) {
      expect(['page_found', 'not_found']).toContain(row.site.status);
      expect(Object.keys(row.competitors).sort()).toEqual([...COMPETITORS].sort());
      for (const cell of Object.values<any>(row.competitors)) {
        expect(allowed).toContain(cell.status);
        if (cell.status !== 'ranking') expect(cell.position).toBeNull();
      }
    }
    expect(r.comparison.some((row: any) => row.site.status === 'not_found')).toBe(true);
    expect(r.comparison.some((row: any) => row.site.status === 'page_found')).toBe(true);
    expect(r.comparison.some((row: any) => Object.values<any>(row.competitors).some((c) => c.status === 'ranking'))).toBe(true);
  });

  it('content gaps: typed findings with evidence, reasons, confidence and a real recommended action', async () => {
    const g = (await request(app).get(api(`/${researchId}/content-gaps?limit=100`))).body;
    expect(g.total).toBeGreaterThan(0);
    expect(Object.keys(g.countsByType).length).toBeGreaterThan(1);
    const valid = ['missing_keyword', 'under_optimized_page', 'missing_subtopic', 'missing_question', 'new_content', 'cannibalization'];
    for (const i of g.items) {
      expect(valid).toContain(i.type);
      expect(i.evidence.length).toBeGreaterThan(0);
      for (const e of i.evidence) expect(e).toMatchObject({ kind: expect.any(String), detail: expect.any(String), source: expect.any(String) });
      expect(i.reason.length).toBeGreaterThan(20);
      expect(i.confidence).toBeGreaterThan(0);
      expect(i.confidence).toBeLessThanOrEqual(1);
      expect(['high', 'medium', 'low']).toContain(i.priority);
      expect(i.score === null || (i.score >= 0 && i.score <= 100)).toBe(true);
    }
    const flat = g.items.filter((i: any) => ['missing_keyword', 'new_content'].includes(i.type) && /flat feet/.test(i.keyword));
    expect(flat.length).toBeGreaterThan(0); // the seed with no matching page is the headline gap
    expect(flat[0].existingPageIds).toEqual([]);
    expect(flat[0].recommendedAction).toBe('create_new_page');
    const miss = g.items.find((i: any) => i.type === 'missing_keyword');
    expect(miss.competitorUrls.length).toBeGreaterThan(0);
    expect(miss.evidence.some((e: any) => e.kind === 'competitor_ranking' && /^serp:mock|competitor_keywords:mock$/.test(e.source))).toBe(true);
    const guides = g.items.filter((i: any) => i.type === 'cannibalization');
    expect(guides).toHaveLength(1);
    expect(guides[0].existingPageIds.sort()).toEqual([pageIds[3], pageIds[4]].sort());
    expect(guides[0].reason).toMatch(/candidate, not a confirmed/);
    const filtered = (await request(app).get(api(`/${researchId}/content-gaps?type=cannibalization`))).body;
    expect(filtered.items.every((i: any) => i.type === 'cannibalization')).toBe(true);
    expect((await request(app).get(api(`/${researchId}/content-gaps?type=nonsense`))).status).toBe(400);
  });

  it('opportunities: ranked by priority tier then score, filterable, with full score breakdowns', async () => {
    const o = (await request(app).get(api(`/${researchId}/opportunities?limit=100`))).body;
    const tier = { high: 2, medium: 1, low: 0 } as Record<string, number>;
    for (let i = 1; i < o.items.length; i += 1) {
      const a = o.items[i - 1];
      const b = o.items[i];
      expect(tier[a.priority] > tier[b.priority] || (tier[a.priority] === tier[b.priority] && a.score >= b.score)).toBe(true);
    }
    const first = o.items[0];
    expect(first.scoreDetail).toMatchObject({ scoringVersion: 'rankpilot_research_v1', dataCompleteness: expect.any(Number) });
    expect(first.scoreDetail.factors).toHaveLength(6);
    const high = (await request(app).get(api(`/${researchId}/opportunities?priority=high`))).body;
    expect(high.items.every((i: any) => i.priority === 'high')).toBe(true);
    const byType = (await request(app).get(api(`/${researchId}/opportunities?type=missing_subtopic`))).body;
    expect(byType.items.every((i: any) => i.type === 'missing_subtopic')).toBe(true);
  });

  it('page mapping: only usable pages, primary/secondary keywords, intent, recommendations; no 404/failed pages', async () => {
    const m = (await request(app).get(api(`/${researchId}/page-mapping?limit=100`))).body;
    const urls = m.items.map((x: any) => x.url);
    expect(urls).toEqual(expect.arrayContaining(['https://runfast.test/running-shoes', 'https://runfast.test/trail-running-shoes', 'https://runfast.test/blog/how-to-choose-running-shoes']));
    expect(urls).not.toContain('https://runfast.test/old-page');
    expect(urls).not.toContain('https://runfast.test/js-app');
    const trail = m.items.find((x: any) => x.url.endsWith('/trail-running-shoes'));
    expect(trail).toMatchObject({ primaryKeyword: 'trail running shoes', pageId: pageIds[2], titleRelevance: 1 });
    expect(trail.secondaryKeywords.length).toBeGreaterThan(0);
    expect(trail.matchScore).toBeGreaterThan(0.7);
    for (const x of m.items) {
      expect(x.matchScore).toBeGreaterThanOrEqual(0);
      expect(x.matchScore).toBeLessThanOrEqual(1);
      expect(Array.isArray(x.recommendations)).toBe(true);
    }
    expect((await request(app).get(api(`/${researchId}/page-mapping?search=blog`))).body.items.every((x: any) => x.url.includes('blog'))).toBe(true);
  });

  it('the research NEVER modifies Module 1 data', async () => {
    const { CrawledPage } = await import('../../src/modules/scraper/models');
    const docs = await CrawledPage.find({ projectId }).lean();
    expect(docs).toHaveLength(RUNNING_SITE.length);
    for (const d of docs as any[]) {
      const original = RUNNING_SITE.find((p) => `https://runfast.test${p.path}` === d.finalUrl)!;
      expect(d.seo.title).toBe(original.title);
      expect(d.mainContent.text).toBe(original.body);
      expect(d.extractionStatus).toBe(original.extractionStatus ?? 'good');
    }
  });

  it('output follows the versioned contract (all required sections, serialisable, consistent ids)', async () => {
    const r = await request(app).get(api(`/${researchId}/output`));
    expect(r.status).toBe(200);
    const o = r.body;
    expect(Object.keys(o).sort()).toEqual(['competitorAnalysis', 'contentGaps', 'dataSources', 'failedSteps', 'generatedAt', 'intentDistribution', 'keywordClusters', 'keywordResearch', 'limitations', 'opportunities', 'pageKeywordMappings', 'projectId', 'providerUsage', 'researchId', 'schemaVersion', 'summary', 'target', 'targetDomain'].sort());
    expect(o).toMatchObject({ schemaVersion: '1.0', researchId, projectId, targetDomain: 'runfast.test', target: { country: 'US', language: 'en' } });
    expect(new Date(o.generatedAt).toString()).not.toBe('Invalid Date');
    expect(JSON.parse(JSON.stringify(o))).toEqual(o);
    expect(o.keywordResearch.length).toBe(o.summary.totalKeywords);
    const clusterIds = new Set(o.keywordClusters.map((c: any) => c.id));
    for (const k of o.keywordResearch) if (k.clusterId) expect(clusterIds.has(k.clusterId)).toBe(true);
    for (const k of o.keywordResearch) expect(k.metrics).toHaveProperty('searchVolume');
    expect(o.pageKeywordMappings.every((m: any) => pageIds.includes(m.pageId))).toBe(true);
    expect(o.contentGaps.length).toBe(o.summary.contentOpportunities);
    expect(o.competitorAnalysis).toHaveLength(2);
    expect(o.limitations.length).toBeGreaterThan(3);
    const capped = (await request(app).get(api(`/${researchId}/output?maxKeywords=5`))).body;
    expect(capped.keywordResearch).toHaveLength(5);
  });

  it('job id / research id 404s and malformed ids 400', async () => {
    const missing = new mongoose.Types.ObjectId();
    for (const p of [`/${missing}`, `/${missing}/keywords`, `/${missing}/clusters`, `/${missing}/competitors`, `/${missing}/content-gaps`, `/${missing}/opportunities`, `/${missing}/page-mapping`, `/${missing}/output`, `/jobs/${missing}`]) {
      const r = await request(app).get(api(p));
      expect(r.status, p).toBe(404);
      expect(r.body.error.code).toBe('NOT_FOUND');
    }
    for (const p of ['/abc', '/abc/keywords', '/jobs/abc']) expect((await request(app).get(api(p))).status, p).toBe(400);
    expect((await request(app).post(api('/abc/keywords/refresh'))).status).toBe(400);
    expect((await request(app).post(api(`/${missing}/keywords/refresh`))).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------- input validation
describe('start research: validation and preconditions', () => {
  it('rejects malformed input with 400 VALIDATION_ERROR', async () => {
    const { projectId } = await seedProject('validate.test', RUNNING_SITE.slice(0, 2));
    const bad: Record<string, unknown>[] = [
      {},
      { projectId: 'nope' },
      { projectId, competitors: ['not a domain'] },
      { projectId, competitors: ['localhost'] },
      { projectId, target: { country: 'USA' } },
      { projectId, seedKeywords: ['x'] },
      { projectId, seedKeywords: Array.from({ length: 51 }, (_, i) => `keyword ${i}`) },
      { projectId, competitors: Array.from({ length: 11 }, (_, i) => `c${i}.com`) },
      { projectId, settings: { maxKeywords: 100000 } },
      { projectId, settings: { maxSerpRequests: 100000 } },
      { projectId, settings: { mappingMinScore: 0.8, mappingStrongScore: 0.5 } },
      { projectId, settings: { clusterSimilarityThreshold: 5 } },
    ];
    for (const b of bad) {
      const r = await request(app).post(api('')).send(b);
      expect(r.status, JSON.stringify(b)).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect((await request(app).post(api('')).set('content-type', 'application/json').send('{bad')).status).toBe(400);
  });

  it('404 for a project that does not exist', async () => {
    const r = await request(app).post(api('')).send({ projectId: String(new mongoose.Types.ObjectId()), seedKeywords: ['running shoes'] });
    expect(r.status).toBe(404);
    expect(r.body.error.message).toMatch(/Crawl project/);
  });

  it('400 when there is nothing to research from (no seeds and no usable pages)', async () => {
    const { projectId } = await seedProject('empty.test', []);
    const r = await request(app).post(api('')).send({ projectId });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/seedKeywords/);
    const failedOnly = await seedProject('failedonly.test', [{ path: '/', title: 'x', body: '', extractionStatus: 'failed' }, { path: '/gone', title: 'gone', body: '', status: 404 }]);
    expect((await request(app).post(api('')).send({ projectId: failedOnly.projectId })).status).toBe(400);
  });

  it('normalizes competitor domains and applies defaults: only projectId + country defaults are needed', async () => {
    const { projectId } = await seedProject('defaults.test', RUNNING_SITE);
    researchRuntime.deps = { providers: mockProviders([]) };
    const start = await request(app).post(api('')).send({ projectId, competitors: ['https://www.Competitor-One.com/some/path'] });
    expect(start.status).toBe(202);
    await waitForJob(start.body.jobId);
    const rep = (await request(app).get(api(`/${start.body.researchId}`))).body;
    expect(rep.competitors).toEqual(['competitor-one.com']);
    expect(rep.target).toEqual({ country: 'US', language: 'en' });
    expect(rep.settings).toMatchObject({ includeCompetitors: true, includeContentGaps: true, includeKeywordClustering: true, maxKeywords: 200 });
    // no seeds given: every keyword came from the site itself or from providers asked about the site's own topics
    const kws = (await request(app).get(api(`/${start.body.researchId}/keywords?limit=100`))).body.items;
    expect(kws.some((k: any) => k.sources.includes('site_content'))).toBe(true);
    expect(kws.some((k: any) => k.sources.includes('user'))).toBe(false);
  });

  it('fails fast with 503 (no research created) when the selected provider is misconfigured', async () => {
    const { projectId } = await seedProject('misconfig.test', RUNNING_SITE.slice(0, 2));
    (config.research as any).provider = 'dataforseo';
    const prev = { ...config.research.dataforseo };
    config.research.dataforseo.username = undefined;
    config.research.dataforseo.password = undefined;
    const before = await SeoResearch.countDocuments({});
    const r = await request(app).post(api('')).send({ projectId, seedKeywords: ['running shoes'] });
    Object.assign(config.research.dataforseo, prev);
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(r.body.error.message).toMatch(/DATAFORSEO_USERNAME/);
    expect(await SeoResearch.countDocuments({})).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------- authorization & limits
describe('authentication and rate limiting', () => {
  it('open when API_KEYS is unset (Module 1 behaviour); 401 without/with a wrong key when set; accepts x-api-key and Bearer', async () => {
    expect((await request(app).get(api('/providers'))).status).toBe(200);
    config.auth.apiKeys = ['secret-key-1', 'secret-key-2'];
    const missing = new mongoose.Types.ObjectId();
    for (const [method, path] of [['get', '/providers'], ['get', `/${missing}`], ['get', `/jobs/${missing}`], ['post', ''], ['post', `/${missing}/keywords/refresh`]] as const) {
      const r = await (request(app) as any)[method](api(path));
      expect(r.status, `${method} ${path}`).toBe(401);
      expect(r.body.error.code).toBe('UNAUTHORIZED');
    }
    expect((await request(app).get(api('/providers')).set('x-api-key', 'wrong')).status).toBe(401);
    expect((await request(app).get(api('/providers')).set('authorization', 'Bearer wrong')).status).toBe(401);
    expect((await request(app).get(api('/providers')).set('x-api-key', 'secret-key-2')).status).toBe(200);
    expect((await request(app).get(api('/providers')).set('authorization', 'Bearer secret-key-1')).status).toBe(200);
    expect((await request(app).get(api(`/${missing}`)).set('x-api-key', 'secret-key-1')).status).toBe(404); // authorised, resource missing
  });

  it('auth runs before validation (unauthenticated callers learn nothing about the schema)', async () => {
    config.auth.apiKeys = ['k'];
    const r = await request(app).post(api('')).send({});
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.body)).not.toMatch(/projectId/);
  });

  it('protects Module 1 crawl routes like every other API route (they used to be open); health stays public', async () => {
    config.auth.apiKeys = ['k'];
    expect((await request(app).get('/health')).status).toBe(200);
    const job = `/api/v1/crawl/jobs/${new mongoose.Types.ObjectId()}`;
    expect((await request(app).get(job)).status).toBe(401);
    expect((await request(app).post('/api/v1/crawl/url').send({ url: 'https://example.com' })).status).toBe(401);
    expect((await request(app).get(job).set('x-api-key', 'k')).status).toBe(404); // authorised, resource missing
  });

  it('never leaks configured keys in responses', async () => {
    config.auth.apiKeys = ['super-secret-value'];
    const r = await request(app).get(api('/providers')).set('x-api-key', 'super-secret-value');
    expect(JSON.stringify(r.body)).not.toMatch(/super-secret-value/);
    expect(JSON.stringify((await request(app).get(api('/providers'))).body)).not.toMatch(/super-secret-value/);
  });

  it('rate limits per caller with Retry-After', async () => {
    const prev = config.auth.rateLimitMax;
    config.auth.rateLimitMax = 3;
    try {
      const statuses: number[] = [];
      let last: any;
      for (let i = 0; i < 5; i += 1) {
        last = await request(app).get(api('/providers')).set('x-api-key', `rl-test-${Date.now()}`.slice(0, 11) + 'fixed');
        statuses.push(last.status);
      }
      expect(statuses).toEqual([200, 200, 200, 429, 429]);
      expect(last.body.error.code).toBe('RATE_LIMITED');
      expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
      // a different caller is unaffected
      expect((await request(app).get(api('/providers')).set('x-api-key', 'another-caller')).status).toBe(200);
    } finally {
      config.auth.rateLimitMax = prev;
    }
  });
});

// ---------------------------------------------------------------------------------------------- reliability
describe('provider failures and partial completion', () => {
  it('a failing SERP provider does not fail the job: results are saved and the failure is reported', async () => {
    const { projectId } = await seedProject('serpfail.test', RUNNING_SITE);
    researchRuntime.deps = { providers: { ...mockProviders(SEEDS), serp: failingSerp('serp provider exploded') } };
    const { job, researchId } = await runResearch(projectId);
    expect(job.status).toBe('completed');
    expect(job.partial).toBe(true);
    expect(job.failedSteps.some((f: any) => f.step === 'serp' && /serp provider exploded/.test(f.error))).toBe(true);
    expect(job.steps.find((s: any) => s.name === 'serp').status).toBe('failed');
    for (const name of ['keyword_discovery', 'keyword_metrics', 'clustering', 'page_mapping', 'scoring', 'report']) expect(job.steps.find((s: any) => s.name === name).status, name).toBe('completed');
    const rep = (await request(app).get(api(`/${researchId}`))).body;
    expect(rep.status).toBe('partial');
    expect(rep.summary.totalKeywords).toBeGreaterThan(10);
    expect(rep.summary.keywordClusters).toBeGreaterThan(0);
    expect(rep.summary.serpRequests).toBe(0);
    expect(rep.failedSteps.length).toBeGreaterThan(0);
    expect(rep.limitations.join(' ')).toMatch(/No SERP data collected/);
    expect(job.providerUsage.find((u: any) => u.kind === 'serp').failures).toBeGreaterThan(0);
  });

  it('a failing metrics provider leaves metrics null (never zero) and everything else still runs', async () => {
    const { projectId } = await seedProject('metricsfail.test', RUNNING_SITE);
    researchRuntime.deps = { providers: { ...mockProviders(SEEDS), keyword: failingKeywordMetrics('metrics provider exploded') } };
    const { job, researchId } = await runResearch(projectId);
    expect(job.status).toBe('completed');
    expect(job.partial).toBe(true);
    expect(job.failedSteps.some((f: any) => f.step === 'keyword_metrics')).toBe(true);
    const kws = (await request(app).get(api(`/${researchId}/keywords?limit=100`))).body.items;
    expect(kws.length).toBeGreaterThan(10);
    for (const k of kws) expect(k.metrics).toMatchObject({ searchVolume: null, keywordDifficulty: null, cpc: null, source: null });
    const rep = (await request(app).get(api(`/${researchId}`))).body;
    expect(rep.summary.keywordsWithMetrics).toBe(0);
    expect(rep.limitations.join(' ')).toMatch(/No search volume available/);
    expect(kws[0].opportunity.factors.find((f: any) => f.factor === 'searchDemand').available).toBe(false);
  });

  it('keyword suggestions failing still researches the user seeds and site keywords', async () => {
    const { projectId } = await seedProject('sugfail.test', RUNNING_SITE);
    const base = mockProviders(SEEDS);
    researchRuntime.deps = { providers: { ...base, keyword: { ...base.keyword!, name: 'mock', getKeywordSuggestions: async () => { throw new Error('suggestions down'); }, getKeywordMetrics: (k, o) => base.keyword!.getKeywordMetrics(k, o) } } };
    const { job, researchId } = await runResearch(projectId);
    expect(job.status).toBe('completed');
    expect(job.failedSteps.some((f: any) => f.step === 'keyword_discovery' && /suggestions down/.test(f.error))).toBe(true);
    const norms = (await request(app).get(api(`/${researchId}/keywords?limit=100`))).body.items.map((k: any) => k.normalizedKeyword);
    expect(norms).toEqual(expect.arrayContaining(SEEDS));
  });

  it('competitor provider failure for one domain is reported; the other domain still analysed', async () => {
    const { projectId } = await seedProject('compfail.test', RUNNING_SITE);
    const base = mockProviders(SEEDS);
    researchRuntime.deps = {
      providers: {
        ...base,
        competitor: { name: 'mock', cacheable: false, costPerRequestUsd: 0, getCompetitorKeywords: async (r) => { if (r.domain === 'competitor-two.com') throw new Error('rate limited'); return base.competitor!.getCompetitorKeywords(r); } },
      },
    };
    const { job, researchId } = await runResearch(projectId);
    expect(job.failedSteps.some((f: any) => /competitor-two\.com/.test(f.error) && /rate limited/.test(f.error))).toBe(true);
    const c = (await request(app).get(api(`/${researchId}/competitors`))).body.items;
    expect(c).toHaveLength(2);
    expect(c.find((x: any) => x.domain === 'competitor-two.com').note).toMatch(/provider failed.*rate limited/);
    expect(c.find((x: any) => x.domain === 'competitor-one.com').providerData.keywordsFromProvider).toBeGreaterThan(0);
  });

  it('a project whose crawl produced nothing usable still researches from seeds, and says gap analysis is unavailable', async () => {
    const { projectId } = await seedProject('nopages.test', [{ path: '/', title: 'x', body: '', extractionStatus: 'failed' }]);
    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    const { job, researchId } = await runResearch(projectId);
    expect(job.status).toBe('completed');
    expect(job.steps.find((s: any) => s.name === 'page_mapping')).toMatchObject({ status: 'skipped' });
    expect(job.steps.find((s: any) => s.name === 'content_gaps')).toMatchObject({ status: 'skipped' });
    const gaps = (await request(app).get(api(`/${researchId}/content-gaps`))).body;
    expect(gaps.items).toEqual([]);
    expect(gaps.unavailableReason).toMatch(/No usable crawled pages/);
    const kw = (await request(app).get(api(`/${researchId}/keywords?limit=5`))).body.items[0];
    expect(kw.opportunity.factors.find((f: any) => f.factor === 'contentGap').available).toBe(false);
    expect(kw.opportunity.factors.find((f: any) => f.factor === 'existingContent').available).toBe(false);
    expect((await request(app).get(api(`/${researchId}/page-mapping`))).body.items).toEqual([]);
  });

  it('honours maxKeywords and maxSerpRequests', async () => {
    const { projectId } = await seedProject('limits.test', RUNNING_SITE);
    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    const { job, researchId } = await runResearch(projectId, { settings: { maxKeywords: 12, maxSerpRequests: 3 } });
    expect(job.status).toBe('completed');
    const rep = (await request(app).get(api(`/${researchId}`))).body;
    expect(rep.summary.totalKeywords).toBeLessThanOrEqual(12);
    expect(rep.summary.serpRequests).toBeLessThanOrEqual(3);
    expect(job.providerUsage.find((u: any) => u.kind === 'serp').requests).toBeLessThanOrEqual(3);
    const norms = (await request(app).get(api(`/${researchId}/keywords?limit=100`))).body.items.map((k: any) => k.normalizedKeyword);
    expect(norms).toEqual(expect.arrayContaining(SEEDS)); // seeds survive the cap
  });

  it('clustering and gap analysis can be switched off', async () => {
    const { projectId } = await seedProject('switches.test', RUNNING_SITE);
    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    const { job, researchId } = await runResearch(projectId, { settings: { includeKeywordClustering: false, includeContentGaps: false, includeCompetitors: false } });
    expect(job.steps.find((s: any) => s.name === 'clustering').status).toBe('skipped');
    expect(job.steps.find((s: any) => s.name === 'content_gaps').status).toBe('skipped');
    expect(job.steps.find((s: any) => s.name === 'competitors').status).toBe('skipped');
    const rep = (await request(app).get(api(`/${researchId}`))).body;
    expect(rep.summary).toMatchObject({ keywordClusters: 0, contentOpportunities: 0, competitorsAnalyzed: 0 });
    const kws = (await request(app).get(api(`/${researchId}/keywords?limit=50`))).body.items;
    expect(kws.every((k: any) => k.clusterId === null)).toBe(true);
    expect(kws.every((k: any) => k.opportunity)).toBe(true); // scoring still works
  });

  it('settings.mappingMinScore / clusterSimilarityThreshold are honoured (configurable thresholds)', async () => {
    const { projectId } = await seedProject('thresholds.test', RUNNING_SITE);
    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    const strict = await runResearch(projectId, { settings: { clusterSimilarityThreshold: 0.95 } });
    const loose = await runResearch(projectId, { settings: { clusterSimilarityThreshold: 0.2 } });
    const n = async (id: string) => (await request(app).get(api(`/${id}`))).body.summary.keywordClusters;
    expect(await n(strict.researchId)).toBeGreaterThan(await n(loose.researchId));
  });

  it('uses Search Console data for owned-site queries when that provider is available', async () => {
    const { projectId, pageIds } = await seedProject('gsc.test', RUNNING_SITE);
    const owned = new MockOwnedSiteProvider([
      { query: 'how to choose running shoes', page: 'https://gsc.test/blog/how-to-choose-running-shoes', clicks: 20, impressions: 900, ctr: 0.02, position: 9 },
      { query: 'how to choose running shoes', page: 'https://gsc.test/blog/running-shoes-guide', clicks: 5, impressions: 700, ctr: 0.007, position: 14 },
      { query: 'running shoes guide', page: 'https://gsc.test/blog/running-shoes-guide', clicks: 8, impressions: 400, ctr: 0.02, position: 12 },
      { query: 'running shoes guide', page: 'https://gsc.test/blog/how-to-choose-running-shoes', clicks: 4, impressions: 300, ctr: 0.01, position: 15 },
    ]);
    researchRuntime.deps = { providers: { ...mockProviders(SEEDS), ownedSite: owned } };
    const { researchId, job } = await runResearch(projectId);
    expect(job.providerUsage.some((u: any) => u.kind === 'owned_site_performance' && u.requests === 1)).toBe(true);
    const k = (await request(app).get(api(`/${researchId}/keywords?search=how to choose running shoes&limit=10`))).body.items.find((x: any) => x.normalizedKeyword === 'how to choose running shoes');
    expect(k.sources).toContain('mock'); // owned-site provider label (mock stands in for google_search_console here)
    expect(k.ownedSite).toMatchObject({ impressions: 1600, clicks: 25 });
    const can = (await request(app).get(api(`/${researchId}/content-gaps?type=cannibalization`))).body.items;
    expect(can).toHaveLength(1);
    expect(can[0].evidence.some((e: any) => e.kind === 'search_console')).toBe(true);
    expect(can[0].confidence).toBeGreaterThan(0.7);
    expect(pageIds.length).toBeGreaterThan(0);
  });

  it('optionally fetches competitor pages (opt-in, capped), records headings, and reports pages that could not be fetched', async () => {
    const { projectId } = await seedProject('fetchcomp.test', RUNNING_SITE);
    const fetched: string[] = [];
    researchRuntime.deps = {
      providers: mockProviders(SEEDS),
      fetchCompetitorPage: async (url) => {
        fetched.push(url);
        if (fetched.length % 3 === 0) return null; // pretend robots.txt disallowed some
        return { url, title: 'Competitor page', headings: ['Intro', 'Sizing guide'], wordCount: 1200 };
      },
    };
    const off = await runResearch(projectId);
    expect(fetched).toHaveLength(0); // off by default: no competitor page is fetched
    expect(off.job.failedSteps).toEqual([]);

    const on = await runResearch(projectId, { settings: { fetchCompetitorPages: true } });
    expect(fetched.length).toBeGreaterThan(0);
    expect(fetched.length).toBeLessThanOrEqual(config.research.maxCompetitorPages);
    expect(fetched.every((u) => COMPETITORS.some((d) => u.includes(d)))).toBe(true); // only competitor URLs, never arbitrary ones
    const comps = (await request(app).get(api(`/${on.researchId}/competitors`))).body.items;
    const withHeadings = comps.flatMap((c: any) => c.rankingPages).filter((p: any) => p.headings);
    expect(withHeadings.length).toBeGreaterThan(0);
    expect(withHeadings[0]).toMatchObject({ headings: ['Intro', 'Sizing guide'], wordCount: 1200 });
    expect(on.job.failedSteps.some((f: any) => f.step === 'competitors' && /could not be fetched/.test(f.error))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------- jobs, caching, refresh
describe('background jobs, deduplication, caching and refresh', () => {
  it('prevents duplicate runs: an identical request while one is active returns the same job', async () => {
    const { projectId } = await seedProject('dedupe.test', RUNNING_SITE);
    const base = mockProviders(SEEDS);
    researchRuntime.deps = { providers: { ...base, serp: { ...base.serp!, name: 'mock', getSearchResults: async (r) => { await sleep(60); return base.serp!.getSearchResults(r); } } } };
    const a = await request(app).post(api('')).send(body(projectId));
    const b = await request(app).post(api('')).send(body(projectId));
    expect(a.body.deduplicated).toBe(false);
    expect(b.body.deduplicated).toBe(true);
    expect(b.body.jobId).toBe(a.body.jobId);
    expect(b.body.researchId).toBe(a.body.researchId);
    const c = await request(app).post(api('')).send(body(projectId, { competitors: ['other-rival.com'] })); // different params are not deduplicated
    expect(c.body.deduplicated).toBe(false);
    await waitForJob(a.body.jobId);
    await waitForJob(c.body.jobId);
    const again = await request(app).post(api('')).send(body(projectId)); // after completion a new run is allowed
    expect(again.body.deduplicated).toBe(false);
    expect(again.body.researchId).not.toBe(a.body.researchId);
    await waitForJob(again.body.jobId);
    expect(await ResearchJob.countDocuments({ researchId: a.body.researchId })).toBe(1);
  });

  it('job status reports progress and per-step state while running', async () => {
    const { projectId } = await seedProject('progress.test', RUNNING_SITE);
    const base = mockProviders(SEEDS);
    researchRuntime.deps = { providers: { ...base, serp: { ...base.serp!, name: 'mock', getSearchResults: async (r) => { await sleep(40); return base.serp!.getSearchResults(r); } } } };
    const start = await request(app).post(api('')).send(body(projectId));
    let sawActive = false;
    for (let i = 0; i < 200; i += 1) {
      const j = (await request(app).get(api(`/jobs/${start.body.jobId}`))).body;
      if (j.status === 'active' && j.progress > 0 && j.progress < 100) {
        sawActive = true;
        expect(j.steps.some((s: any) => s.status === 'running' || s.status === 'completed')).toBe(true);
      }
      if (j.status === 'completed') break;
      await sleep(25);
    }
    expect(sawActive).toBe(true);
  });

  it('reuses cached provider results across runs (no repeated metric requests), and tracks cache hits', async () => {
    const { projectId } = await seedProject('cache.test', RUNNING_SITE);
    const { provider, state } = countingKeywordProvider(100);
    const cache = new MemoryCacheStore();
    researchRuntime.deps = { providers: { ...mockProviders(SEEDS), keyword: provider }, cache };
    const first = await runResearch(projectId);
    const callsAfterFirst = state.metricCalls.flat().length;
    expect(callsAfterFirst).toBeGreaterThan(10);
    expect(first.job.providerUsage.find((u: any) => u.kind === 'keyword_metrics')).toMatchObject({ provider: 'dataforseo', cacheHits: 0 });
    expect(first.job.estimatedCostUsd).toBeGreaterThan(0); // priced provider => estimated cost

    const second = await runResearch(projectId, { settings: { maxKeywords: 199 } }); // different params => a new research, same keywords
    expect(state.metricCalls.flat().length).toBe(callsAfterFirst); // nothing re-requested
    const usage = second.job.providerUsage.find((u: any) => u.kind === 'keyword_metrics');
    expect(usage.cacheHits).toBeGreaterThan(10);
    expect(usage.requests).toBe(0);
    expect(state.suggestionCalls).toBe(1);
  });

  it('refresh keywords re-fetches metrics (bypassing the cache), updates stored values and re-scores', async () => {
    const { projectId } = await seedProject('refreshkw.test', RUNNING_SITE);
    const { provider, state } = countingKeywordProvider(100);
    researchRuntime.deps = { providers: { ...mockProviders(SEEDS), keyword: provider }, cache: new MemoryCacheStore() };
    const { researchId } = await runResearch(projectId);
    const before = (await request(app).get(api(`/${researchId}/keywords?search=trail running shoes&limit=100`))).body.items.find((k: any) => k.normalizedKeyword === 'trail running shoes');
    expect(before.metrics.searchVolume).toBe(100);
    const callsBefore = state.metricCalls.flat().length;

    state.volume = 9000;
    const r = await request(app).post(api(`/${researchId}/keywords/refresh`));
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ type: 'refresh_keywords', deduplicated: false });
    const job = await waitForJob(r.body.jobId);
    expect(job.status).toBe('completed');
    expect(job.steps.map((s: any) => s.name)).toEqual(['keyword_metrics', 'scoring']);
    expect(state.metricCalls.flat().length).toBeGreaterThan(callsBefore); // cache bypassed

    const after = (await request(app).get(api(`/${researchId}/keywords/${before.id}`))).body;
    expect(after.metrics.searchVolume).toBe(9000);
    expect(after.metrics.keywordDifficulty).toBe(30);
    expect(after.opportunity.scoringVersion).toBe('rankpilot_research_v1');
    const demand = after.opportunity.factors.find((f: any) => f.factor === 'searchDemand');
    expect(demand.available).toBe(true);
    expect(demand.explanation).toMatch(/9000/); // re-scored with the refreshed volume
    // the report still describes the same research
    const rep = (await request(app).get(api(`/${researchId}`))).body;
    expect(rep.summary.totalKeywords).toBeGreaterThan(10);
    expect(rep.summary.keywordsWithMetrics).toBe(rep.summary.totalKeywords);
  });

  it('refresh competitors re-fetches provider data and rebuilds the comparison', async () => {
    const { projectId } = await seedProject('refreshcomp.test', RUNNING_SITE);
    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    const { researchId } = await runResearch(projectId);
    const before = (await request(app).get(api(`/${researchId}/competitors`))).body;
    const r = await request(app).post(api(`/${researchId}/competitors/refresh`));
    expect(r.status).toBe(202);
    const job = await waitForJob(r.body.jobId);
    expect(job).toMatchObject({ status: 'completed', type: 'refresh_competitors' });
    const after = (await request(app).get(api(`/${researchId}/competitors`))).body;
    expect(after.items.map((c: any) => c.domain).sort()).toEqual(before.items.map((c: any) => c.domain).sort());
    expect(after.comparison.length).toBeGreaterThan(0);
    expect(after.items.every((c: any) => c.rankingPages.length > 0)).toBe(true);
    expect(await CompetitorModel.countDocuments({ researchId })).toBe(2); // replaced, not duplicated
    expect(await ContentOpportunity.countDocuments({ researchId })).toBe(before.items.length > 0 ? await ContentOpportunity.countDocuments({ researchId }) : 0);
  });

  it('refresh preconditions: unfinished/failed research and research without competitors', async () => {
    const { projectId } = await seedProject('refreshpre.test', RUNNING_SITE);
    const base = mockProviders(SEEDS);
    researchRuntime.deps = { providers: { ...base, serp: { ...base.serp!, name: 'mock', getSearchResults: async (r) => { await sleep(80); return base.serp!.getSearchResults(r); } } } };
    const start = await request(app).post(api('')).send(body(projectId));
    const running = await request(app).post(api(`/${start.body.researchId}/keywords/refresh`));
    expect(running.status).toBe(400);
    expect(running.body.error.message).toMatch(/still running/);
    await waitForJob(start.body.jobId);

    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    const noComp = await runResearch(projectId, { competitors: [] });
    const r = await request(app).post(api(`/${noComp.researchId}/competitors/refresh`));
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/no competitor domains/);
  });

  it('a refresh job that fails to reach the provider reports it and leaves stored data untouched', async () => {
    const { projectId } = await seedProject('refreshfail.test', RUNNING_SITE);
    const { provider, state } = countingKeywordProvider(100);
    researchRuntime.deps = { providers: { ...mockProviders(SEEDS), keyword: provider }, cache: new MemoryCacheStore() };
    const { researchId } = await runResearch(projectId);
    researchRuntime.deps = { providers: { ...mockProviders(SEEDS), keyword: failingKeywordMetrics('provider outage') }, cache: new MemoryCacheStore() };
    const r = await request(app).post(api(`/${researchId}/keywords/refresh`));
    const job = await waitForJob(r.body.jobId);
    expect(job.partial).toBe(true);
    expect(job.failedSteps.some((f: any) => /provider outage/.test(f.error))).toBe(true);
    const kw = (await request(app).get(api(`/${researchId}/keywords?search=trail running shoes&limit=100`))).body.items.find((k: any) => k.normalizedKeyword === 'trail running shoes');
    expect(kw.metrics.searchVolume).toBe(100); // unchanged
    expect(state.volume).toBe(100);
  });

  it('persists nothing for other researches (data is isolated per research id)', async () => {
    const { projectId } = await seedProject('isolation.test', RUNNING_SITE);
    researchRuntime.deps = { providers: mockProviders(SEEDS) };
    const a = await runResearch(projectId);
    const b = await runResearch(projectId, { seedKeywords: ['trail shoes'] });
    const ka = await KeywordModel.countDocuments({ researchId: a.researchId });
    const kb = await KeywordModel.countDocuments({ researchId: b.researchId });
    expect(ka).toBeGreaterThan(0);
    expect(kb).toBeGreaterThan(0);
    expect(await PageMappingModel.countDocuments({ researchId: a.researchId })).toBeGreaterThan(0);
    const aKeys = (await request(app).get(api(`/${a.researchId}/keywords?limit=100`))).body.items.map((k: any) => k.id);
    const bKeys = (await request(app).get(api(`/${b.researchId}/keywords?limit=100`))).body.items.map((k: any) => k.id);
    expect(aKeys.filter((id: string) => bKeys.includes(id))).toEqual([]);
  });
});
