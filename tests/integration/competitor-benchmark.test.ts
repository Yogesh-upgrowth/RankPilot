import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { CompetitorBenchmark } from '../../src/modules/competitor-benchmark/models';
import { benchmarkDeps, benchmarkIdle, continueBenchmark } from '../../src/modules/competitor-benchmark/services/benchmarkService';
import type { FetchedPage } from '../../src/modules/competitor-benchmark/services/pageFetcher';
import { extractPage } from '../../src/modules/scraper/extractors';
import { GscSnapshot } from '../../src/modules/search-console/models';
import { GoogleSeoAudit, GoogleSeoSiteAudit } from '../../src/modules/seo-auditor/models';
import { MemoryCacheStore, instrumentProviders } from '../../src/modules/seo-research/providers/instrument';
import type { SerpProvider } from '../../src/modules/seo-research/providers/interfaces';
import type { SerpResearchRequest, SerpResearchResult } from '../../src/modules/seo-research/types';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { runtimeTest } from '../../src/shared/runtime/background';
import { continuationDeps } from '../../src/shared/runtime/continuation';
import { htmlPage } from '../competitor-helpers';
import { doc, prose, reportFor } from '../strategist-helpers';

const app = createApp();
const api = (p = '') => `/api/v1/competitor-benchmarks${p}`;
let mongod: MongoMemoryServer;

const OWN = 'https://homz.example/baner/2-bhk';
const OWN2 = 'https://homz.example/wakad/2-bhk';
const SECRET_SENTENCE = 'Competitor body sentence that must never be stored anywhere.';

/** What each URL answers with in these tests (no network). */
const sites: Record<string, { status: number; html: string }> = {
  [OWN]: { status: 200, html: htmlPage({ title: '2 BHK Flats in Baner | Homz', h1: '2 BHK Flats in Baner', headings: [[2, 'Schools near Baner']], body: prose(3, 'Baner') }) },
  [OWN2]: { status: 200, html: htmlPage({ title: '2 BHK Flats in Wakad | Homz', h1: '2 BHK Flats in Wakad', headings: [[2, 'Schools near Wakad']], body: prose(3, 'Wakad') }) },
  'https://99acres.example/baner': { status: 200, html: htmlPage({ title: '2 BHK Flats for Sale in Baner', h1: '2 BHK Flats in Baner', headings: [[2, 'Price Trends in Baner'], [2, 'Frequently asked questions']], body: SECRET_SENTENCE, jsonLd: [{ '@type': 'BreadcrumbList', itemListElement: [] }], tables: 1 }) },
  'https://magicbricks.example/baner': { status: 200, html: htmlPage({ title: '2 BHK Flat in Baner Pune', h1: '2 BHK flats Baner', headings: [[2, 'Baner price trend 2026'], [2, 'Metro connectivity']], body: SECRET_SENTENCE, jsonLd: [{ '@type': 'BreadcrumbList', itemListElement: [] }] }) },
  'https://housing.example/baner': { status: 403, html: '<html><head><title>Access denied</title></head><body>denied</body></html>' },
  'https://nobroker.example/baner': { status: 200, html: htmlPage({ title: 'Flats in Baner', headings: [[2, 'Property price trends'], [2, 'Nearby hospitals']], body: SECRET_SENTENCE, jsonLd: [{ '@type': 'BreadcrumbList', itemListElement: [] }] }) },
  'https://squareyards.example/baner': { status: 200, html: htmlPage({ title: 'Baner flats', headings: [[2, 'Builders in Baner']], body: SECRET_SENTENCE }) },
  'https://builder.example/baner-project': { status: 200, html: htmlPage({ title: 'Our Baner project', headings: [[2, 'Floor plans'], [2, 'Price trends']], body: SECRET_SENTENCE }) },
  'https://99acres.example/wakad': { status: 200, html: htmlPage({ title: 'Flats in Wakad', headings: [[2, 'Wakad price trends']] }) },
  'https://magicbricks.example/wakad': { status: 200, html: htmlPage({ title: 'Wakad flats', headings: [[2, 'Price trends in Wakad']] }) },
};

const fetched: string[] = [];
async function fakeFetch(url: string): Promise<FetchedPage> {
  fetched.push(url);
  const s = sites[url];
  if (!s) return { status: 'failed', detail: 'HTTP 404', provider: 'fetch', httpStatus: 404, finalUrl: url, page: null, creditsUsed: 0 };
  if (s.status === 403) return { status: 'blocked', detail: 'the site refused automated reading (HTTP 403)', provider: 'fetch', httpStatus: 403, finalUrl: url, page: null, creditsUsed: 0 };
  return { status: 'ok', detail: null, provider: 'fetch', httpStatus: 200, finalUrl: url, page: extractPage({ html: s.html, requestedUrl: url, finalUrl: url, statusCode: 200, contentType: 'text/html', xRobotsTag: null, redirectChain: [] }), creditsUsed: 0 };
}

const serpCalls: string[] = [];
function fakeSerp(over: Partial<SerpResearchResult> = {}, name: SerpProvider['name'] = 'dataforseo'): SerpProvider {
  return {
    name,
    cacheable: true,
    costPerRequestUsd: null,
    async getSearchResults(req: SerpResearchRequest): Promise<SerpResearchResult> {
      serpCalls.push(req.keyword);
      const area = /wakad/.test(req.keyword) ? 'wakad' : 'baner';
      const urls = area === 'baner'
        ? ['https://99acres.example/baner', OWN, 'https://magicbricks.example/baner', 'https://housing.example/baner', 'https://nobroker.example/baner', 'https://squareyards.example/baner', 'https://makaan.example/baner']
        : ['https://99acres.example/wakad', 'https://magicbricks.example/wakad'];
      return {
        keyword: req.keyword,
        searchEngine: 'google',
        country: req.target.country,
        language: req.target.language,
        location: req.target.location ?? null,
        results: urls.map((url, i) => ({ position: i + 1, url, title: sites[url] ? `2 BHK Flats in ${area} ${i}` : 'Other', domain: new URL(url).hostname, snippet: 'snippet', type: 'organic' as const })),
        featuredSnippet: null,
        relatedQuestions: ['What is the price of a 2 BHK flat in Baner?'],
        relatedSearches: [],
        serpFeatures: ['organic', 'people_also_ask'],
        source: 'dataforseo',
        retrievedAt: new Date().toISOString(),
        checkUrl: null,
        costUsd: 0.002,
        ...over,
      };
    },
  };
}

const configured = { provider: 'dataforseo' as const, configured: true, services: ['dataforseo' as const], label: 'DataForSEO', reason: null, market: { country: 'IN', language: 'en', location: null }, topN: 5 };
const freeChain = { provider: 'free' as const, configured: true, services: ['serper' as const], label: 'Serper', reason: null, market: { country: 'IN', language: 'en', location: null }, topN: 5 };
const off = { provider: null, configured: false, services: [], label: null, reason: 'Finding the pages that rank on Google needs a search results service.', market: { country: 'IN', language: 'en', location: null }, topN: 5 };
const realDeps = { ...benchmarkDeps };
let cache = new MemoryCacheStore();

const seedAudit = async (url: string, html = doc({ title: '2 BHK Flats in Baner | Homz', h1: '2 BHK Flats in Baner', body: `<h2>Schools near Baner</h2><p>${prose(5, 'Baner')}</p>` })) => {
  const report = reportFor(html, url);
  const d = await GoogleSeoAudit.create({ status: 'completed', input: { url }, submittedUrl: url, finalUrl: url, pageTitle: report.overview.pageTitle, report });
  return String(d._id);
};
const run = async (body: Record<string, unknown>) => {
  const res = await request(app).post(api()).send(body);
  await benchmarkIdle();
  return res;
};
const get = async (id: string) => (await request(app).get(api(`/${id}`))).body;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_competitor_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  // pasted URLs are checked with the SSRF guard, which resolves DNS; the example hosts here do not resolve
  config.security.allowPrivateNetworks = true;
});
afterAll(async () => {
  config.security.allowPrivateNetworks = false;
  Object.assign(benchmarkDeps, realDeps);
  await disconnectMongo();
  await mongod?.stop();
});
beforeEach(() => {
  cache = new MemoryCacheStore();
  fetched.length = 0;
  serpCalls.length = 0;
  benchmarkDeps.serpStatus = () => configured;
  // the fake answers like DataForSEO; caching and counting are the production wrapper's
  benchmarkDeps.serp = (d) => instrumentProviders({ serp: fakeSerp() }, d).serp!;
  benchmarkDeps.fetchPage = (url) => fakeFetch(url);
  benchmarkDeps.cache = () => cache;
});
afterEach(async () => {
  await benchmarkIdle();
});

describe('POST /competitor-benchmarks (single page)', () => {
  it('compares the page with the top 5 Google results (own site excluded) and the URLs you add', async () => {
    const auditId = await seedAudit(OWN);
    const res = await run({ auditId, keyword: '2 BHK flats in Baner', competitorUrls: ['https://builder.example/baner-project'] });
    expect(res.status).toBe(202);
    expect(res.body.reused).toBe(false);
    const b = await get(res.body.id);
    expect(b.status).toBe('completed');
    expect(b.usage).toMatchObject({ serpRequests: 1, estimatedCostUsd: 0.002 });
    const p = b.pages[0];
    expect(p).toMatchObject({ status: 'done', keyword: '2 bhk flats in baner', keywordSource: 'user' });
    expect(p.serp).toMatchObject({ ownPosition: 2, peopleAlsoAsk: ['What is the price of a 2 BHK flat in Baner?'] });
    expect(p.competitors.map((c: any) => [c.domain, c.position, c.source])).toEqual([
      ['99acres.example', 1, 'serp'],
      ['magicbricks.example', 3, 'serp'],
      ['housing.example', 4, 'serp'],
      ['nobroker.example', 5, 'serp'],
      ['squareyards.example', 6, 'serp'],
      ['builder.example', null, 'user'],
    ]);
    const housing = p.competitors.find((c: any) => c.domain === 'housing.example');
    expect(housing.fetch.status).toBe('blocked');
    expect(housing.profile).toBeNull();
    expect(housing.serpTitle).toBeTruthy(); // compared on its Google title and snippet only
    expect(p.own.basis).toBe('fetched');
    const trend = p.gaps.find((g: any) => g.id === 'subtopic:price-trend');
    expect(trend).toMatchObject({ strength: 'strong', coverage: { includesTop1: true } });
    expect(trend.citations.map((c: any) => c.observed)).toEqual(expect.arrayContaining(['Price Trends in Baner', 'Baner price trend 2026', 'Property price trends']));
    expect(p.gaps.some((g: any) => g.id === 'schema:BreadcrumbList')).toBe(true);
    expect(p.limitations.join(' ')).toMatch(/housing\.example \(blocked\)/);
    // only headings, counts and types of competitor pages are stored, never their text
    expect(JSON.stringify(await CompetitorBenchmark.findById(res.body.id).lean())).not.toContain(SECRET_SENTENCE);
    expect((await CompetitorBenchmark.findById(res.body.id).lean())!.lease).toBeNull();
  });

  it('returns an identical recent run instead of starting another, unless refresh is set', async () => {
    const auditId = await seedAudit(OWN);
    const first = await run({ auditId, keyword: '2 bhk flats in baner' });
    const again = await run({ auditId, keyword: '2 bhk flats in baner' });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ reused: true, id: first.body.id });
    const fresh = await run({ auditId, keyword: '2 bhk flats in baner', refresh: true });
    expect(fresh.status).toBe(202);
    expect(fresh.body.id).not.toBe(first.body.id);
    // the repeat read the Google results and competitor profiles from the cache
    expect(serpCalls).toHaveLength(1);
    expect((await get(fresh.body.id)).usage).toMatchObject({ serpRequests: 0, serpCacheHits: 1 });
  });

  it('without Google results it compares only the URLs you add, and never uses made-up results', async () => {
    benchmarkDeps.serpStatus = () => off;
    benchmarkDeps.serp = () => null;
    const auditId = await seedAudit(OWN);
    const res = await run({ auditId, competitorUrls: ['https://builder.example/baner-project', 'https://99acres.example/baner'] });
    const b = await get(res.body.id);
    expect(b.status).toBe('completed');
    expect(b.serpSource.configured).toBe(false);
    expect(b.notes.join(' ')).toMatch(/Only the 2 URLs you added are compared: no Google results were used/);
    expect(b.pages[0].serp).toBeNull();
    expect(b.pages[0].competitors.every((c: any) => c.source === 'user')).toBe(true);
    expect(b.pages[0].gaps.find((g: any) => g.id === 'subtopic:price-trend')).toMatchObject({ coverage: { onlyUserUrls: true } });
    expect(serpCalls).toEqual([]);
  });

  it('with neither Google results nor URLs the run is skipped with the reason', async () => {
    benchmarkDeps.serpStatus = () => off;
    benchmarkDeps.serp = () => null;
    const auditId = await seedAudit(OWN);
    const res = await run({ auditId });
    expect(res.body.status).toBe('skipped');
    expect(res.body.limitations[0]).toMatch(/search results service.*No competitor URLs were added/);
    expect(fetched).toEqual([]);
  });

  it('refuses stored results that are not Google\'s (a Brave Search copy) instead of comparing them', async () => {
    benchmarkDeps.serpStatus = () => freeChain;
    benchmarkDeps.serp = (d) => instrumentProviders({ serp: fakeSerp({ source: 'brave', searchEngine: 'brave' }, 'free') }, d).serp!;
    const auditId = await seedAudit(OWN);
    const res = await run({ auditId, keyword: '2 BHK flats in Baner', competitorUrls: ['https://builder.example/baner-project'] });
    const b = await get(res.body.id);
    expect(b.pages[0].serp).toBeNull();
    expect(b.pages[0].serpError).toMatch(/came from brave \(brave\), not Google/);
    expect(b.pages[0].competitors.every((c: any) => c.source === 'user')).toBe(true);
  });

  it('rejects private addresses, bad input and unfinished audits', async () => {
    const auditId = await seedAudit(OWN);
    config.security.allowPrivateNetworks = false;
    try {
      const r = await request(app).post(api()).send({ auditId, competitorUrls: ['http://127.0.0.1/admin'] });
      expect(r.status).toBe(400);
    } finally {
      config.security.allowPrivateNetworks = true;
    }
    expect((await request(app).post(api()).send({})).status).toBe(400);
    expect((await request(app).post(api()).send({ auditId, siteAuditId: auditId })).status).toBe(400);
    expect((await request(app).post(api()).send({ auditId: 'c'.repeat(24) })).status).toBe(404);
    const running = await GoogleSeoAudit.create({ status: 'running', input: { url: OWN }, submittedUrl: OWN });
    expect((await request(app).post(api()).send({ auditId: String(running._id) })).status).toBe(409);
    expect((await request(app).get(api('/not-an-id'))).status).toBe(400);
    expect((await request(app).get(api(`/${'d'.repeat(24)}`))).status).toBe(404);
  });
});

describe('site audits and hand-offs', () => {
  async function seedSite() {
    const a1 = await seedAudit(OWN);
    const a2 = await seedAudit(OWN2, doc({ title: '2 BHK Flats in Wakad | Homz', h1: '2 BHK Flats in Wakad', body: `<h2>Schools near Wakad</h2><p>${prose(5, 'Wakad')}</p>` }));
    const s = await GoogleSeoSiteAudit.create({ status: 'completed', input: {}, startUrl: OWN, mode: 'list', pagesRequested: 2, pages: [{ url: OWN, auditId: a1 }, { url: OWN2, auditId: a2 }] });
    return String(s._id);
  }

  it('hands off before the invocation deadline and finishes in a fresh invocation, reading nothing twice', async () => {
    const siteAuditId = await seedSite();
    let invocation = 0;
    runtimeTest.deadline = () => (invocation++ === 0 ? Date.now() + 150_000 : Number.POSITIVE_INFINITY);
    const budget = config.competitors.pageBudgetMs;
    const sent: string[] = [];
    const realSend = continuationDeps.send;
    continuationDeps.send = async (kind, id) => {
      sent.push(`${kind}:${id}`);
      return continueBenchmark(id);
    };
    // after the first page, the remaining time is less than one page may need
    const realFetch = benchmarkDeps.fetchPage;
    benchmarkDeps.fetchPage = async (url, o) => {
      if (url === OWN) config.competitors.pageBudgetMs = 150_000;
      return realFetch(url, o);
    };
    try {
      const res = await run({ siteAuditId });
      await benchmarkIdle();
      const b = await get(res.body.id);
      expect(b.status).toBe('completed');
      expect(sent).toEqual([`benchmark:${res.body.id}`]);
      expect(b.pages.map((p: any) => [p.url, p.status, p.keywordSource])).toEqual([
        [OWN, 'done', 'title'],
        [OWN2, 'done', 'title'],
      ]);
      expect(serpCalls).toEqual(['2 bhk flats in baner', '2 bhk flats in wakad']);
      expect(fetched.filter((u) => u === 'https://99acres.example/baner')).toHaveLength(1);
      const stored = (await CompetitorBenchmark.findById(res.body.id).lean())!;
      expect(stored.continuations).toBe(1);
      expect(stored.lease).toBeNull();
    } finally {
      runtimeTest.deadline = null;
      continuationDeps.send = realSend;
      benchmarkDeps.fetchPage = realFetch;
      config.competitors.pageBudgetMs = budget;
    }
  });

  it('does not accept pasted URLs for a site audit', async () => {
    const siteAuditId = await seedSite();
    const r = await request(app).post(api()).send({ siteAuditId, competitorUrls: ['https://builder.example/baner-project'] });
    expect(r.status).toBe(400);
  });
});

describe('keyword suggestion and providers', () => {
  it("suggests the page's top non-branded Search Console query, else its title without the brand", async () => {
    await GscSnapshot.create({
      siteUrl: 'sc-domain:homz.example',
      startDate: '2026-11-01',
      endDate: '2026-11-28',
      days: 28,
      pages: [{ url: `${OWN}/`, clicks: 10, impressions: 900, ctr: 0.01, position: 9, prev: null, queries: [{ query: 'homz baner', clicks: 5, impressions: 2000, ctr: 0.01, position: 1 }, { query: '2 bhk flats in baner pune', clicks: 4, impressions: 700, ctr: 0.01, position: 8.4 }] }],
    });
    const r = await request(app).post(api('/keyword-suggestion')).send({ url: OWN });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ keyword: '2 bhk flats in baner pune', source: 'search_console', searchConsole: { siteUrl: 'sc-domain:homz.example', days: 28 } });
    await seedAudit('https://homz.example/hinjewadi', doc({ title: '1 BHK Flats in Hinjewadi | Homz', h1: 'Hinjewadi flats', body: `<p>${prose(3)}</p>` }));
    const t = await request(app).post(api('/keyword-suggestion')).send({ url: 'https://homz.example/hinjewadi' });
    expect(t.body).toMatchObject({ keyword: '1 bhk flats in hinjewadi', source: 'title' });
  });

  it('reports whether Google results are available, without secrets', async () => {
    const r = await request(app).get(api('/providers'));
    expect(r.status).toBe(200);
    expect(r.body.defaults).toMatchObject({ topN: 5, market: { country: 'IN', language: 'en' } });
    expect(r.body.serp).toHaveProperty('configured');
  });
});

describe('improvement plan with a competitor analysis (Agent 2)', () => {
  const plans = (p = '') => `/api/v1/seo-improvement-plans${p}`;

  it('adds competitor-backed recommendations and keys plan reuse on the analysis', async () => {
    const auditId = await seedAudit(OWN);
    const b = await run({ auditId, keyword: '2 BHK flats in Baner' });
    expect((await get(b.body.id)).status).toBe('completed');

    const plain = await request(app).post(plans()).send({ auditId });
    expect(plain.status).toBe(201);
    expect(plain.body.report.recommendations.some((r: { evidence: { competitors?: unknown } }) => r.evidence.competitors)).toBe(false);

    const withRivals = await request(app).post(plans()).send({ auditId, competitorBenchmarkId: b.body.id });
    // the plain plan must not be reused for a request with a competitor analysis
    expect(withRivals.status).toBe(201);
    expect(withRivals.body.competitorBenchmarkId).toBe(b.body.id);
    const backed = withRivals.body.report.recommendations.filter((r: { evidence: { competitors?: unknown } }) => r.evidence.competitors);
    expect(backed.length).toBeGreaterThan(0);
    const trend = backed.find((r: { title: string }) => /price trend/i.test(r.title));
    expect(trend.evidence.competitors.items.map((i: { domain: string }) => i.domain)).toContain('99acres.example');
    expect(withRivals.body.report.competitors).toMatchObject({ benchmarkId: b.body.id, status: 'completed', source: 'dataforseo', used: true });
    expect(withRivals.body.report.pages[0].competition).toMatchObject({ keyword: '2 bhk flats in baner', pagesNotRead: [{ domain: 'housing.example', status: 'blocked' }] });
    // competitor body text is never copied into the plan
    expect(JSON.stringify(withRivals.body)).not.toContain(SECRET_SENTENCE);

    const again = await request(app).post(plans()).send({ auditId, competitorBenchmarkId: b.body.id });
    expect(again.status).toBe(200);
    expect(again.body.reused).toBe(true);
    expect(again.body.id).toBe(withRivals.body.id);
    const plainAgain = await request(app).post(plans()).send({ auditId });
    expect(plainAgain.body.id).toBe(plain.body.id);

    const md = await request(app).get(plans(`/${withRivals.body.id}/report?format=markdown`));
    expect(md.text).toMatch(/Based on competitors/);
  });

  it('names the free service that answered (Serper) in the analysis, the evidence and the report, at no cost', async () => {
    benchmarkDeps.serpStatus = () => freeChain;
    benchmarkDeps.serp = (d) => instrumentProviders({ serp: fakeSerp({ source: 'serper', costUsd: undefined }, 'free') }, d).serp!;
    const auditId = await seedAudit(OWN);
    const b = await run({ auditId, keyword: '2 BHK flats in Baner' });
    const done = await get(b.body.id);
    expect(done.status).toBe('completed');
    expect(done.pages[0].serp.provider).toBe('serper');
    expect(done.notes.join(' ')).toMatch(/from Serper, excluding your own site/);
    expect(done.usage).toMatchObject({ serpRequests: 1, estimatedCostUsd: 0 });

    const plan = await request(app).post(plans()).send({ auditId, competitorBenchmarkId: b.body.id });
    expect(plan.status).toBe(201);
    const backed = plan.body.report.recommendations.filter((r: { evidence: { competitors?: unknown } }) => r.evidence.competitors);
    expect(backed.length).toBeGreaterThan(0);
    expect(backed.every((r: { evidence: { competitors: { source: string } } }) => r.evidence.competitors.source === 'serper')).toBe(true);
    expect(plan.body.report.competitors).toMatchObject({ source: 'serper', used: true });
    expect(plan.body.report.notes.join(' ')).toMatch(/live results via Serper/);
    const md = await request(app).get(plans(`/${plan.body.id}/report?format=markdown`));
    expect(md.text).toMatch(/Google results via Serper/);
  });

  it('refuses an analysis of another audit (400) or one still running (409)', async () => {
    const auditId = await seedAudit(OWN);
    const other = await seedAudit(OWN2, doc({ title: '2 BHK Flats in Wakad | Homz', h1: 'Wakad', body: `<p>${prose(5, 'Wakad')}</p>` }));
    const b = await run({ auditId, keyword: '2 BHK flats in Baner' });
    const mismatch = await request(app).post(plans()).send({ auditId: other, competitorBenchmarkId: b.body.id });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe('BENCHMARK_MISMATCH');
    await CompetitorBenchmark.updateOne({ _id: b.body.id }, { $set: { status: 'running' } });
    const busy = await request(app).post(plans()).send({ auditId, competitorBenchmarkId: b.body.id, regenerate: true });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('BENCHMARK_NOT_READY');
  });

  it('a skipped analysis only adds a note', async () => {
    benchmarkDeps.serpStatus = () => off;
    const auditId = await seedAudit(OWN);
    const b = await run({ auditId });
    expect((await get(b.body.id)).status).toBe('skipped');
    const plan = await request(app).post(plans()).send({ auditId, competitorBenchmarkId: b.body.id });
    expect(plan.status).toBe(201);
    expect(plan.body.report.competitors).toMatchObject({ used: false, status: 'skipped' });
    expect(plan.body.report.notes.join(' ')).toMatch(/competitor analysis was not used/);
  });
});
