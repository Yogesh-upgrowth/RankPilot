import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Use the locally installed mongod instead of downloading one
const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { CrawledPage } from '../../src/modules/scraper/models';
import { savePage } from '../../src/modules/scraper/services/pageService';
import { services } from '../../src/modules/scraper/services/container';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { startTestSite, type TestSite } from '../test-sites/server';

const app = createApp();
let mongod: MongoMemoryServer;
let site: TestSite;
const fast = { minDelayMs: 0, retryBaseDelayMs: 10, requestTimeoutMs: 3000 };

async function waitForJob(jobId: string, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await request(app).get(`/api/v1/crawl/jobs/${jobId}`);
    if (['completed', 'failed'].includes(r.body.status)) return r.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('job did not finish');
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  (config as any).queueMode = 'inline';
  config.security.allowPrivateNetworks = true; // local fixture server lives on 127.0.0.1
});

afterAll(async () => {
  await site?.close();
  await disconnectMongo();
  await mongod?.stop();
});

describe('infrastructure', () => {
  it('health and OpenAPI document', async () => {
    expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
    const spec = (await request(app).get('/openapi.json')).body;
    expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(['/api/v1/crawl/url', '/api/v1/crawl/domain', '/api/v1/crawl/sitemap', '/api/v1/crawl/jobs/{jobId}', '/api/v1/crawl/projects/{projectId}/pages', '/api/v1/pages/{pageId}', '/api/v1/pages/{pageId}/audit', '/api/v1/crawl/projects/{projectId}/report']));
  });

  it('unknown route -> 404 JSON; malformed JSON -> 400', async () => {
    const r = await request(app).get('/nope');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('ROUTE_NOT_FOUND');
    const bad = await request(app).post('/api/v1/crawl/url').set('content-type', 'application/json').send('{bad');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_JSON');
  });
});

describe('validation and SSRF at the API boundary', () => {
  it('rejects invalid bodies, non-http protocols and out-of-range options', async () => {
    expect((await request(app).post('/api/v1/crawl/url').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/crawl/url').send({ url: 'ftp://example.com' })).status).toBe(400);
    expect((await request(app).post('/api/v1/crawl/url').send({ url: 'file:///etc/passwd' })).status).toBe(400);
    const r = await request(app).post('/api/v1/crawl/domain').send({ domain: 'example.com', options: { maxPages: 5000 } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
    expect((await request(app).post('/api/v1/crawl/urls').send({ urls: [] })).status).toBe(400);
  });

  it('rejects malformed ids', async () => {
    expect((await request(app).get('/api/v1/pages/not-an-id')).status).toBe(400);
    expect((await request(app).get('/api/v1/crawl/jobs/123')).status).toBe(400);
  });

  it('returns 404 for unknown ids', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    for (const path of [`/api/v1/pages/${id}`, `/api/v1/pages/${id}/audit`, `/api/v1/crawl/jobs/${id}`, `/api/v1/crawl/projects/${id}/pages`, `/api/v1/crawl/projects/${id}/report`]) {
      expect((await request(app).get(path)).status, path).toBe(404);
    }
    expect((await request(app).post(`/api/v1/pages/${id}/audit`)).status).toBe(404);
  });

  it('blocks private/loopback/metadata targets when the private-network policy is on', async () => {
    config.security.allowPrivateNetworks = false;
    try {
      for (const [path, body] of [
        ['/api/v1/crawl/url', { url: 'http://127.0.0.1:3000/' }],
        ['/api/v1/crawl/url', { url: 'http://169.254.169.254/latest/meta-data/' }],
        ['/api/v1/crawl/url', { url: 'http://localhost/admin' }],
        ['/api/v1/crawl/domain', { domain: 'http://10.0.0.1' }],
        ['/api/v1/crawl/sitemap', { sitemapUrl: 'http://192.168.1.1/sitemap.xml' }],
        ['/api/v1/crawl/urls', { urls: ['https://example.com/', 'http://[::1]/'] }],
      ] as const) {
        const r = await request(app).post(path).send(body);
        expect(r.status, `${path} ${JSON.stringify(body)}`).toBe(400);
        expect(r.body.error.code).toBe('UNSAFE_URL');
      }
    } finally {
      config.security.allowPrivateNetworks = true;
    }
  });
});

describe('POST /crawl/url (single page)', () => {
  let pageId: string;

  it('crawls, stores and audits a standard page', async () => {
    const r = await request(app).post('/api/v1/crawl/url').send({ url: `${site.baseUrl}/standard`, options: fast });
    expect(r.status).toBe(201);
    expect(r.body.provider).toBe('fetch');
    expect(r.body.extractionStatus).toBe('good');
    expect(r.body.page.schemaVersion).toBe('1.0');
    expect(r.body.page.seo.title).toBe('A Practical Guide to On-Page SEO Fundamentals');
    expect(r.body.page.seo.canonical).toBe(`${site.baseUrl}/standard`);
    expect(r.body.audit.totalScore).toBeGreaterThan(70);
    expect(r.body.audit.categoryScores).toHaveLength(7);
    pageId = r.body.pageId;
  });

  it('GET /pages/:id returns the normalized contract; GET audit returns checks', async () => {
    const p = await request(app).get(`/api/v1/pages/${pageId}`);
    expect(p.status).toBe(200);
    expect(p.body.page).toMatchObject({ schemaVersion: '1.0', statusCode: 200 });
    expect(p.body.page.content.article.wordCount).toBeGreaterThan(300);
    expect(p.body.page.rawHtml).toBeUndefined();
    const a = await request(app).get(`/api/v1/pages/${pageId}/audit`);
    expect(a.status).toBe(200);
    expect(a.body.checks.length).toBeGreaterThan(20);
    expect(a.body.checks[0]).toEqual(expect.objectContaining({ id: expect.any(String), severity: expect.any(String), evidence: expect.any(String), explanation: expect.any(String) }));
    expect(a.body.offPage).toMatchObject({ available: false });
  });

  it('POST /pages/:id/audit re-runs scoring without re-crawling', async () => {
    const hitsBefore = site.hits.get('/standard') ?? 0;
    const r = await request(app).post(`/api/v1/pages/${pageId}/audit`);
    expect(r.status).toBe(200);
    expect(r.body.totalScore).toBeGreaterThan(0);
    expect(site.hits.get('/standard')).toBe(hitsBefore);
    expect(await mongoose.model('SEOAudit').countDocuments({ pageId })).toBe(1); // replaced, not duplicated
  });

  it('follows redirects and records the chain', async () => {
    const r = await request(app).post('/api/v1/crawl/url').send({ url: `${site.baseUrl}/redirect-a`, options: fast });
    expect(r.status).toBe(201);
    expect(r.body.page.finalUrl).toBe(`${site.baseUrl}/standard`);
    expect(r.body.page.technical.redirectChain).toHaveLength(2);
    const redirectCheck = r.body.audit.checks.find((c: any) => c.id === 'redirects');
    expect(redirectCheck.status).toBe('warn');
  });

  it('stores 404 pages and flags them in the audit', async () => {
    const r = await request(app).post('/api/v1/crawl/url').send({ url: `${site.baseUrl}/status/404`, options: fast });
    expect(r.status).toBe(201);
    expect(r.body.page.statusCode).toBe(404);
    expect(r.body.extractionStatus).toBe('failed');
    expect(r.body.audit.checks.find((c: any) => c.id === 'http-status').status).toBe('fail');
  });

  it('retries transient 503s with backoff and succeeds', async () => {
    const r = await request(app).post('/api/v1/crawl/url').send({ url: `${site.baseUrl}/flaky`, options: fast });
    expect(r.status).toBe(201);
    expect(r.body.page.statusCode).toBe(200);
    const job = await request(app).get(`/api/v1/crawl/jobs/${r.body.jobId}`);
    expect(job.body.retryCount).toBe(2);
    expect(site.hits.get('/flaky')).toBe(3);
  });

  it('reports failure (502) for unreachable URLs and timeouts, with job details', async () => {
    const closed = await request(app).post('/api/v1/crawl/url').send({ url: 'http://127.0.0.1:1/', options: { ...fast, retryAttempts: 1 } });
    expect(closed.status).toBe(502);
    expect(closed.body.error.code).toBe('CRAWL_FAILED');
    const slow = await request(app).post('/api/v1/crawl/url').send({ url: `${site.baseUrl}/slow`, options: { ...fast, requestTimeoutMs: 1000, retryAttempts: 0 } });
    expect(slow.status).toBe(502);
    expect(JSON.stringify(slow.body.error.details.failures)).toMatch(/Timed out/);
  });

  it('non-HTML content is a failure, not a crash', async () => {
    const r = await request(app).post('/api/v1/crawl/url').send({ url: `${site.baseUrl}/not-html`, options: fast });
    expect(r.status).toBe(502);
  });

  it('JS-dependent page without any fallback is stored as failed/empty rather than dropped', async () => {
    const r = await request(app).post('/api/v1/crawl/url').send({ url: `${site.baseUrl}/js-dependent`, options: fast });
    expect(r.status).toBe(201);
    expect(r.body.extractionStatus).toBe('failed');
    expect(r.body.audit.checks.find((c: any) => c.id === 'main-content-extracted').status).toBe('fail');
  });
});

describe('domain crawl (sitemap discovery + links + robots + dedupe)', () => {
  let projectId: string;
  let jobId: string;

  it('starts asynchronously and completes', async () => {
    const r = await request(app).post('/api/v1/crawl/domain').send({ domain: `${site.baseUrl}/mini`, projectName: 'mini', options: { ...fast, maxDepth: 3 } });
    expect(r.status).toBe(202);
    projectId = r.body.projectId;
    jobId = r.body.jobId;
    const job = await waitForJob(jobId);
    expect(job.status).toBe('completed');
    expect(job.progress).toBe(100);
    expect(job.providerUsage.fetch).toBe(job.successfulUrls + job.failedUrls);
  });

  it('crawled exactly the expected, deduplicated, in-scope pages', async () => {
    const r = await request(app).get(`/api/v1/crawl/projects/${projectId}/pages?limit=100`);
    const urls = r.body.items.map((p: any) => p.requestedUrl).map((u: string) => u.replace(site.baseUrl, '')).sort();
    // 5 mini-site pages + 3 sitemap pages (standard listed twice -> deduped) + links discovered on /standard (/, /about, /contact, /guides/*).
    // Excluded: /private (robots.txt), /mini/doc.pdf (non-HTML), external host, ?utm_ duplicate of /mini/a, trailing-slash duplicate of /mini/b.
    expect(urls).toEqual(['/', '/about', '/contact', '/guides/content', '/guides/technical-seo', '/mini', '/mini/a', '/mini/a/deep', '/mini/a/deep/deeper', '/mini/b', '/multiple-h1', '/no-meta-description', '/standard']);
  });

  it('respected robots.txt (Disallow: /private) and skipped PDFs/external links', async () => {
    const job = (await request(app).get(`/api/v1/crawl/jobs/${jobId}`)).body;
    expect(job.skippedUrls).toBeGreaterThanOrEqual(1);
    expect(site.hits.get('/private') ?? 0).toBe(0);
    expect(site.hits.get('/mini/doc.pdf') ?? 0).toBe(0);
  });

  it('paginates pages', async () => {
    const p1 = await request(app).get(`/api/v1/crawl/projects/${projectId}/pages?limit=3&page=1`);
    const p3 = await request(app).get(`/api/v1/crawl/projects/${projectId}/pages?limit=3&page=5`);
    expect(p1.body).toMatchObject({ page: 1, limit: 3, total: 13, totalPages: 5 });
    expect(p1.body.items).toHaveLength(3);
    expect(p3.body.items).toHaveLength(1); // 13 = 4 full pages + 1
    const ids = new Set([...p1.body.items.map((i: any) => i._id)]);
    expect(ids.has(p3.body.items[0]._id)).toBe(false);
    expect((await request(app).get(`/api/v1/crawl/projects/${projectId}/pages?limit=1000`)).status).toBe(400);
    expect((await request(app).get(`/api/v1/crawl/projects/${projectId}/pages?status=good`)).body.total).toBeGreaterThan(0);
  });

  it('every page got an audit; project report aggregates them', async () => {
    expect(await mongoose.model('SEOAudit').countDocuments({ projectId })).toBe(13);
    const r = await request(app).get(`/api/v1/crawl/projects/${projectId}/report`);
    expect(r.status).toBe(200);
    expect(r.body.pages.total).toBe(13);
    expect(r.body.onPageScore.scoreType).toBe('rankpilot_on_page_v1');
    expect(r.body.onPageScore.note).toMatch(/Not a Google ranking score/);
    expect(r.body.onPageScore.average).toBeGreaterThan(0);
    expect(r.body.offPageScore.available).toBe(false);
    expect(r.body.categoryAverages).toHaveLength(7);
    expect(r.body.extractionCoverage.pagesMeasured).toBe(13);
    expect(r.body.topIssues.length).toBeGreaterThan(0);
    expect(r.body.job.providerUsage.fetch).toBeGreaterThan(0);
  });
});

describe('sitemap crawl (index + nested sitemaps, no link following)', () => {
  it('reads sitemap index, dedupes URLs, crawls only listed pages', async () => {
    const r = await request(app).post('/api/v1/crawl/sitemap').send({ sitemapUrl: `${site.baseUrl}/sitemap-index.xml`, options: fast });
    expect(r.status).toBe(202);
    const job = await waitForJob(r.body.jobId);
    expect(job.status).toBe('completed');
    expect(job.successfulUrls).toBe(5); // standard (listed twice), no-meta-description, multiple-h1, jsonld, missing-alt
    const pages = await request(app).get(`/api/v1/crawl/projects/${r.body.projectId}/pages`);
    expect(pages.body.items.map((p: any) => p.requestedUrl.replace(site.baseUrl, '')).sort()).toEqual(['/jsonld', '/missing-alt', '/multiple-h1', '/no-meta-description', '/standard']);
  });

  it('fails the job clearly when the sitemap is empty/unreachable', async () => {
    const r = await request(app).post('/api/v1/crawl/sitemap').send({ sitemapUrl: `${site.baseUrl}/missing-sitemap.xml`, options: fast });
    const job = await waitForJob(r.body.jobId);
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/No URLs found in sitemap/);
  });
});

describe('URL list crawl and duplicate detection', () => {
  it('detects duplicate titles, descriptions and content within a project', async () => {
    const r = await request(app).post('/api/v1/crawl/urls').send({ urls: [`${site.baseUrl}/dup-1`, `${site.baseUrl}/dup-2`, `${site.baseUrl}/standard`], options: fast });
    expect(r.status).toBe(202);
    const job = await waitForJob(r.body.jobId);
    expect(job.successfulUrls).toBe(3);
    const pages = await CrawledPage.find({ projectId: r.body.projectId }).lean();
    const dup1 = pages.find((p) => p.requestedUrl.endsWith('/dup-1'))!;
    const audit = (await request(app).get(`/api/v1/pages/${dup1._id}/audit`)).body;
    const byId = (id: string) => audit.checks.find((c: any) => c.id === id);
    expect(byId('content-unique')).toMatchObject({ status: 'fail', severity: 'high' });
    expect(byId('metadata-unique').status).toBe('warn'); // identical title (no description on both)
    const std = pages.find((p) => p.requestedUrl.endsWith('/standard'))!;
    const stdAudit = (await request(app).get(`/api/v1/pages/${std._id}/audit`)).body;
    expect(stdAudit.checks.find((c: any) => c.id === 'content-unique').status).toBe('pass');
  });
});

describe('content-hash dedupe (no unnecessary rewrites)', () => {
  it('re-saving identical content updates only crawledAt and reports unchanged', async () => {
    const scrape = await services.scrape.scrape(`${site.baseUrl}/multiple-h1`, { timeoutMs: 3000 });
    const pid = new mongoose.Types.ObjectId();
    const first = await savePage(pid, 0, scrape);
    expect(first).toMatchObject({ unchanged: false, created: true });
    const second = await savePage(pid, 0, { ...scrape, page: { ...scrape.page, fetchedAt: new Date(Date.now() + 1000).toISOString() } });
    expect(second).toMatchObject({ unchanged: true, created: false });
    expect(await CrawledPage.countDocuments({ projectId: pid })).toBe(1);
    const changed = structuredClone(scrape);
    changed.page.contentHash = 'different';
    expect((await savePage(pid, 0, changed)).unchanged).toBe(false);
    expect(await CrawledPage.countDocuments({ projectId: pid })).toBe(1);
  });
});
