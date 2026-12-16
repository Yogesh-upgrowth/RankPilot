import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { Campaign } from '../../src/modules/campaigns/models';
import { discoverDeps } from '../../src/modules/trends/discover';
import { trendDeps } from '../../src/modules/trends/sources';
import { InventoryPage } from '../../src/modules/url-inventory/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

/** A topic is searched on three sources; the tags point at pages of the site; a campaign starts at step 3 with the brief. */
const app = createApp();
let mongod: MongoMemoryServer;
const SITE = 'sc-domain:homzrealtor.com';
const H = 'https://homzrealtor.com';
const prev = { ...trendDeps };

const snap = {
  id: 'snapshot-1',
  source: 'serper',
  results: [
    { position: 1, title: 'Sector 57 Gurgaon 3 BHK price', url: 'https://a.com/1', domain: 'a.com', snippet: 'possession and price' },
    { position: 2, title: 'M3M or DLF in Sector 57', url: 'https://b.com/2', domain: 'b.com', snippet: null },
  ],
  featuredSnippet: null,
  relatedQuestions: ['Is Sector 57 good for investment?'],
  relatedSearches: [],
  ownRank: { domain: 'homzrealtor.com', position: null, url: null },
};

beforeAll(async () => {
  if (!process.env.TEST_MONGO_URI) mongod = await MongoMemoryServer.create();
  await connectMongo(process.env.TEST_MONGO_URI ?? mongod.getUri('rankpilot_trends_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  discoverDeps.suggest = async (q) => (q === 'Sector 56 Gurgaon' ? ['sector 57 gurgaon possession date', 'sector 57 gurgaon 3 bhk'] : []);
  discoverDeps.sleep = async () => undefined;
  discoverDeps.volumes = async () => ({ rows: new Map(), notes: [] });
  trendDeps.googleTop = (async () => snap) as never;
  trendDeps.fetchJson = async () => ({ data: { children: [{ data: { title: 'M3M possession delay in Sector 57', selftext: '', score: 80, num_comments: 30, created_utc: Date.now() / 1000 - 86400 * 20, permalink: '/r/gurgaon/comments/9' } }] } });
  trendDeps.serp = () => ({ getSearchResults: async () => ({ results: [{ position: 1, title: 'Which builder is best in Sector 57? - Quora', url: 'https://www.quora.com/q', domain: 'www.quora.com', snippet: 'DLF' }] }) }) as never;
  const rows = [`${H}/project-listing/gurgaon/sectors/sector-56`, `${H}/project-listing/gurgaon/sectors/sector-57`, `${H}/developer/m3m`, `${H}/blog/x`].map((url) => ({ siteUrl: SITE, url, template: '/x/*', bucket: 'A', impressions: 100, clicks: 1, missingSince: null }));
  await InventoryPage.insertMany(rows);
}, 120_000);

afterAll(async () => {
  Object.assign(trendDeps, prev);
  if (process.env.TEST_MONGO_URI) await mongoose.connection.dropDatabase();
  await disconnectMongo();
  await mongod?.stop();
});

describe('trends', () => {
  let id = '';

  it('reads the three sources, counts tags and points them at pages', async () => {
    const res = await request(app).post('/api/v1/trends').send({ siteUrl: SITE, topic: 'Sector 56 Gurgaon' });
    expect(res.status).toBe(201);
    id = res.body.id;
    expect(res.body.kind).toBe('sector');
    expect(Object.values(res.body.sources).every((s: any) => s.ok)).toBe(true);
    const keys = res.body.tags.map((t: any) => t.key);
    expect(keys).toContain('sector:sector-57');
    expect(keys).toContain('developer:m3m');
    const primary = res.body.targets.find((g: any) => g.primary);
    expect(primary.pages.map((p: any) => p.url)).toEqual([`${H}/project-listing/gurgaon/sectors/sector-56`, `${H}/project-listing/gurgaon/sectors/sector-57`]);
    expect(res.body.brief).toMatch(/Do not change prices, RERA/);
  });

  it('lists and reads a saved run', async () => {
    expect((await request(app).get(`/api/v1/trends?siteUrl=${encodeURIComponent(SITE)}`)).body.runs).toHaveLength(1);
    expect((await request(app).get(`/api/v1/trends/${id}`)).body.topic).toBe('Sector 56 Gurgaon');
    expect((await request(app).get('/api/v1/trends/000000000000000000000000')).status).toBe(404);
  });

  it('starts a campaign at step 3 with the brief, for the chosen pages only', async () => {
    const res = await request(app).post(`/api/v1/trends/${id}/campaign`).send({ urls: [`${H}/project-listing/gurgaon/sectors/sector-57`, `${H}/blog/x`] });
    expect(res.status).toBe(201);
    expect(res.body.stage).toBe('fixes');
    expect(res.body.pages).toBe(1);
    expect(res.body.name).toBe('Trending: Sector 56 Gurgaon');
    const c = (await Campaign.findById(res.body.id).lean()) as any;
    expect(c.urls).toEqual([`${H}/project-listing/gurgaon/sectors/sector-57`]);
    expect(c.competitors.brief).toMatch(/trending/i);
    expect(c.competitors.trend.topic).toBe('Sector 56 Gurgaon');
    expect(c.competitors.ideas).toEqual([]);
  });

  it('refuses when no chosen page is among the targets', async () => {
    const res = await request(app).post(`/api/v1/trends/${id}/campaign`).send({ urls: [`${H}/blog/x`] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('NO_PAGES');
  });

  it('says so when none of the sources gives anything', async () => {
    trendDeps.googleTop = (async () => {
      throw new Error('no search service');
    }) as never;
    trendDeps.fetchJson = async () => {
      throw new Error('HTTP 403');
    };
    trendDeps.serp = () => null;
    const res = await request(app).post('/api/v1/trends').send({ siteUrl: SITE, topic: 'Sector 99' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('NO_TREND_DATA');
  });
});
