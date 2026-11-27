import fs from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { GoogleSearchConsoleClient, GscApiError, gscRuntime, type GscRow, type UrlInspection } from '../../src/modules/search-console/client/googleClient';
import { UrlInventory } from '../../src/modules/url-inventory/models';
import { recoverInterruptedInventories, inventoryDeps, inventoryIdle } from '../../src/modules/url-inventory/services/inventoryService';
import { urlInventoryRouter } from '../../src/modules/url-inventory/routes';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { errorHandler } from '../../src/shared/middleware';

const app = express().use(express.json()).use('/api/v1/url-inventory', urlInventoryRouter).use(errorHandler);
const api = (p = '') => `/api/v1/url-inventory${p}`;
let mongod: MongoMemoryServer;
const prev = { refresh: config.research.google.refreshToken };
const realFetch = inventoryDeps.fetchText;
const realClient = gscRuntime.client;
const H = 'https://www.example.com';

const SITEMAP = `<urlset>${['/', '/indexed-hot', '/indexed-cold', '/noindexed', '/crawled', '/gone', '/not-asked'].map((p) => `<url><loc>${H}${p}</loc></url>`).join('')}<url><loc>https://other.com/x</loc></url></urlset>`;
const ANSWERS: Record<string, Partial<UrlInspection>> = {
  '/indexed-hot': { verdict: 'PASS', coverageState: 'Submitted and indexed' },
  '/indexed-cold': { verdict: 'PASS', coverageState: 'Indexed, not submitted in sitemap' },
  '/noindexed': { coverageState: "Excluded by 'noindex' tag", indexingState: 'BLOCKED_BY_META_TAG' },
  '/crawled': { coverageState: 'Crawled - currently not indexed' },
  '/gone': { coverageState: 'Not found (404)', pageFetchState: 'NOT_FOUND' },
};
const inspected: string[] = [];
let quotaAfter = Infinity;

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async query(_t: string, _s: string, b: { dimensions: string[] }): Promise<GscRow[]> {
    if (b.dimensions.length === 2) return [];
    return [{ keys: [`${H}/indexed-hot/`], clicks: 5, impressions: 400, ctr: 0.01, position: 4 }];
  }
  override async listSitemaps() {
    return [`${H}/sitemap.xml`];
  }
  override async inspectUrl(_t: string, _s: string, url: string): Promise<UrlInspection> {
    if (inspected.length >= quotaAfter) throw new GscApiError(429, 'Search Console quota reached (URL Inspection allows about 2000 URLs a day per property).');
    inspected.push(url);
    const path = new URL(url).pathname.replace(/\/$/, '') || '/';
    return { verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google', indexingState: null, robotsTxtState: null, pageFetchState: null, googleCanonical: null, userCanonical: null, lastCrawlTime: null, ...(ANSWERS[path] ?? {}) };
  }
}

const run = async (extra: Record<string, unknown> = {}) => {
  const res = await request(app).post(api()).send({ siteUrl: 'sc-domain:example.com', ...extra }).expect(202);
  await inventoryIdle();
  return (await request(app).get(api(`/${res.body.id}`)).expect(200)).body;
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_inventory_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  inventoryDeps.pauseMs = 0;
  inventoryDeps.sitemapPauseMs = 0;
  inventoryDeps.fetchText = async (u) => {
    if (u === `${H}/sitemap.xml`) return SITEMAP;
    throw new Error('not found');
  };
});
afterEach(async () => {
  inspected.length = 0;
  quotaAfter = Infinity;
  await UrlInventory.deleteMany({});
});
afterAll(async () => {
  config.research.google.refreshToken = prev.refresh;
  gscRuntime.client = realClient;
  inventoryDeps.fetchText = realFetch;
  await disconnectMongo();
  await mongod.stop();
});

describe('POST /api/v1/url-inventory', () => {
  it('collects sitemap and Search Console URLs once each, inspects them and sorts them into buckets', async () => {
    const r = await run();
    expect(r.status).toBe('completed');
    const by = Object.fromEntries(r.urls.map((u: any) => [new URL(u.url).pathname, u]));
    expect(r.summary).toMatchObject({ total: 7, A: 1, B: 1, C: 2, D: 3 }); // D: crawled, plus two URLs Google has never seen. The other.com URL is ignored; the trailing-slash URL matches the sitemap one.
    expect(by['/indexed-hot']).toMatchObject({ bucket: 'A', indexed: true, impressions: 400, sources: ['search_console', 'sitemap'] });
    expect(by['/indexed-cold']).toMatchObject({ bucket: 'B', indexed: true });
    expect(by['/noindexed']).toMatchObject({ bucket: 'C', indexed: false });
    expect(by['/gone'].bucket).toBe('C');
    expect(by['/crawled']).toMatchObject({ bucket: 'D', indexed: false });
    expect(by['/not-asked'].reason).toBeTruthy();
  });

  it('only inspects as many URLs as asked, those with unknown status first, and says which were not inspected', async () => {
    const r = await run({ maxInspect: 2 });
    expect(inspected).toHaveLength(2);
    expect(inspected.some((u) => u.includes('/indexed-hot'))).toBe(false); // already shown in search: inspected last
    expect(r.summary.inspected).toBe(2);
    const skipped = r.urls.filter((u: any) => !u.inspected);
    expect(skipped.length).toBe(5);
    expect(skipped.every((u: any) => u.bucket === 'unknown' || u.bucket === 'A')).toBe(true); // never guessed as not indexed
    expect(r.notes.join(' ')).toContain('not inspected');
  });

  it('stops cleanly when the Google quota is reached and keeps what it has', async () => {
    quotaAfter = 2;
    const r = await run();
    expect(r.status).toBe('completed');
    expect(r.summary.quotaHit).toBe(true);
    expect(r.summary.inspected).toBe(2);
    expect(r.notes.join(' ')).toContain('quota');
  });

  it('filters by bucket', async () => {
    const id = (await request(app).post(api()).send({ siteUrl: 'sc-domain:example.com' }).expect(202)).body.id;
    await inventoryIdle();
    const r = (await request(app).get(api(`/${id}?bucket=C`)).expect(200)).body;
    expect(r.urls).toHaveLength(2);
    await request(app).get(api(`/${id}?bucket=Z`)).expect(400);
  });

  it('notes a sitemap that cannot be read instead of failing', async () => {
    inventoryDeps.fetchText = async () => {
      throw new Error('down');
    };
    const r = await run();
    inventoryDeps.fetchText = async (u) => (u === `${H}/sitemap.xml` ? SITEMAP : Promise.reject(new Error('not found')));
    expect(r.status).toBe('completed');
    expect(r.summary.total).toBe(1);
    expect(r.notes.join(' ')).toContain('Sitemap not read');
  });

  it('fails with a clear message when Search Console is not connected, and rejects a bad id', async () => {
    config.research.google.refreshToken = undefined as unknown as string;
    const r = await run();
    config.research.google.refreshToken = 'rt';
    expect(r.status).toBe('failed');
    expect(r.error.code).toBe('GSC_NOT_CONNECTED');
    await request(app).get(api('/nope')).expect(400);
    await request(app).get(api('/6b005ae658c6d3e092b33400')).expect(404);
  });

  it('marks runs left running by a stopped server as failed', async () => {
    const d = await UrlInventory.create({ status: 'running' });
    expect(await recoverInterruptedInventories()).toBe(1);
    expect((await UrlInventory.findById(d._id).lean())!.status).toBe('failed');
  });
});
