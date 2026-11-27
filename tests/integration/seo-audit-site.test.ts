import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { GoogleSeoSiteAudit } from '../../src/modules/seo-auditor/models';
import { scannerDeps } from '../../src/modules/seo-auditor/scanner/pageScanner';
import { auditQueue } from '../../src/modules/seo-auditor/services/auditService';
import { discoverCandidates, siteDeps } from '../../src/modules/seo-auditor/services/pageSelection';
import { siteIdle } from '../../src/modules/seo-auditor/services/siteAuditService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { startTestSite, type TestSite } from '../test-sites/server';

const app = createApp();
const api = (p = '') => `/api/v1/seo-audits${p}`;
let mongod: MongoMemoryServer;
let site: TestSite;
const realScrape = scannerDeps.scrape;
const prev = { ...config.security, audit: { ...config.audit } };

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_site_audit_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  (config.audit as any).linkCheckEnabled = false;
});
afterAll(async () => {
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  Object.assign(config.audit, prev.audit);
  await site.close();
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(async () => {
  siteDeps.discover = discoverCandidates;
  scannerDeps.scrape = realScrape;
  config.auth.apiKeys = [];
  (config.audit as any).maxConcurrent = prev.audit.maxConcurrent;
  await siteIdle();
  await auditQueue.idle();
});

const post = (body: object) => request(app).post(api('/site')).send(body);
async function finish(id: string) {
  await siteIdle();
  await auditQueue.idle();
  return (await request(app).get(api(`/site/${id}`))).body;
}

describe('site-sample audit (POST /seo-audits/site)', () => {
  it('takes ONE url, reads its sitemap, audits the chosen pages and summarises them', async () => {
    const r = await post({ url: `${site.baseUrl}/standard`, pages: 3 });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body.statusUrl).toBe(`/api/v1/seo-audits/site/${r.body.id}`);
    const body = await finish(r.body.id);
    expect(body.status).toBe('completed');
    expect(body.progress).toBe(100);
    expect(body.selection.method).toBe('sitemap');
    expect(body.selection.sitemapUrl).toBe(`${site.baseUrl}/sitemap.xml`);
    expect(body.pages.length).toBe(3);
    expect(body.pages[0]).toMatchObject({ url: `${site.baseUrl}/standard`, source: 'start' });
    expect(new Set(body.pages.map((p: any) => p.url)).size).toBe(3);
    for (const p of body.pages) {
      expect(p.status).toBe('completed');
      expect(p.auditId).toMatch(/^[a-f0-9]{24}$/);
    }
    const s = body.summary;
    expect(s).toMatchObject({ pagesRequested: 3, pagesCompleted: 3, pagesScored: 3 });
    expect(s.averageSeoScore).toBeGreaterThan(0);
    expect(s.lowest.seoScore).toBeLessThanOrEqual(s.averageSeoScore);
    expect(s.rows.length).toBe(3);
    // every page is an ordinary audit that can be opened
    expect((await request(app).get(api(`/${body.pages[1].auditId}/report`))).status).toBe(200);
    const list = await request(app).get(api('/sites'));
    expect(list.body.items[0]).toMatchObject({ id: r.body.id, status: 'completed', mode: 'site' });
  });

  it('defaults to 5 pages, never exceeds what the site has, and says so', async () => {
    const body = await finish((await post({ url: `${site.baseUrl}/standard` })).body.id);
    expect(body.pagesRequested).toBe(5);
    expect(body.pages.length).toBe(3); // the test sitemap lists three distinct pages
    expect(body.selection.note).toMatch(/Only 3 pages could be found \(5 requested\)/);
  });

  it('audits a provided list as given (at most 10), de-duplicated', async () => {
    const r = await post({ urls: [`${site.baseUrl}/standard`, `${site.baseUrl}/multiple-h1`, `${site.baseUrl}/standard#again`] });
    const body = await finish(r.body.id);
    expect(body.mode).toBe('list');
    expect(body.selection.method).toBe('provided');
    expect(body.pages.map((p: any) => p.url)).toEqual([`${site.baseUrl}/standard`, `${site.baseUrl}/multiple-h1`]);
    expect(body.pages.every((p: any) => p.source === 'provided')).toBe(true);
  });

  it("falls back to the starting page's links without a sitemap, and to the start page alone when there is nothing", async () => {
    siteDeps.discover = async () => ({ urls: [`${site.baseUrl}/mini/a`, `${site.baseUrl}/mini/b`], sitemapUrl: null, method: 'homepage_links', note: 'No usable sitemap was found, so pages were taken from the links on the starting page.' });
    const a = await finish((await post({ url: `${site.baseUrl}/mini`, pages: 3 })).body.id);
    expect(a.selection.method).toBe('homepage_links');
    expect(a.pages.map((p: any) => p.source)).toEqual(['start', 'homepage_links', 'homepage_links']);
    siteDeps.discover = async () => ({ urls: [], sitemapUrl: null, method: 'none', note: 'No sitemap was found and the starting page offered no internal links, so only the starting page was audited.' });
    const b = await finish((await post({ url: `${site.baseUrl}/mini`, pages: 5 })).body.id);
    expect(b.selection.method).toBe('start_only');
    expect(b.pages.length).toBe(1);
    expect(b.selection.note).toMatch(/only the starting page was audited/);
  });

  it('one page requested means a single audit', async () => {
    const b = await finish((await post({ url: `${site.baseUrl}/standard`, pages: 1 })).body.id);
    expect(b.mode).toBe('single');
    expect(b.pages.length).toBe(1);
  });

  it('enforces the limits and validates every URL before storing anything', async () => {
    expect((await post({ urls: Array.from({ length: 11 }, (_, i) => `${site.baseUrl}/p${i}`) })).status).toBe(400);
    expect((await post({ url: `${site.baseUrl}/standard`, pages: 11 })).status).toBe(400);
    expect((await post({ url: `${site.baseUrl}/standard`, urls: [`${site.baseUrl}/standard`] })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post({ urls: [] })).status).toBe(400);
    const before = await GoogleSeoSiteAudit.countDocuments({});
    config.security.allowPrivateNetworks = false;
    try {
      const bad = await post({ urls: ['https://example.com/ok', 'http://169.254.169.254/latest/meta-data/'] });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      expect(bad.status).toBeLessThan(500);
    } finally {
      config.security.allowPrivateNetworks = true;
    }
    expect(await GoogleSeoSiteAudit.countDocuments({})).toBe(before);
  });

  it('runs pages through the shared queue: never more than AUDIT_MAX_CONCURRENT at once', async () => {
    (config.audit as any).maxConcurrent = 1;
    let active = 0;
    let peak = 0;
    scannerDeps.scrape = async (u, o) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 40));
      try {
        return await realScrape(u, o);
      } finally {
        active--;
      }
    };
    await finish((await post({ url: `${site.baseUrl}/standard`, pages: 3 })).body.id);
    expect(peak).toBe(1);
  });

  it('keeps going when a page fails, and leaves it out of the average instead of counting it as zero', async () => {
    const body = await finish((await post({ urls: [`${site.baseUrl}/standard`, `${site.baseUrl}/redirect-loop`] })).body.id);
    expect(body.status).toBe('completed');
    expect(body.summary).toMatchObject({ pagesCompleted: 1, pagesFailed: 1, pagesScored: 1 });
    expect(body.pages.find((p: any) => p.url.endsWith('/redirect-loop')).error).toBeTruthy();
    expect(body.summary.averageSeoScore).toBe(body.summary.rows.find((x: any) => x.url.endsWith('/standard')).seoScore);
  });

  it('is protected by API keys and returns 404/400 for unknown or malformed ids', async () => {
    config.auth.apiKeys = ['secret-key'];
    expect((await post({ url: `${site.baseUrl}/standard` })).status).toBe(401);
    expect((await request(app).get(api('/sites'))).status).toBe(401);
    config.auth.apiKeys = [];
    expect((await request(app).get(api(`/site/${new mongoose.Types.ObjectId()}`))).status).toBe(404);
    expect((await request(app).get(api('/site/not-an-id'))).status).toBe(400);
  });
});
