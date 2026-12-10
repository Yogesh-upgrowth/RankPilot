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
import { DEFAULT_FIXES } from '../../src/modules/campaigns/service';
import { pageDeps } from '../../src/modules/serp-snapshots/pages';
import { snapshotDeps } from '../../src/modules/serp-snapshots/service';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { startTestSite, type TestSite } from '../test-sites/server';

/** Save the top results of a search, read the pages behind them (real pages of a local website), compare, and use it in a campaign. */
const app = createApp();
let mongod: MongoMemoryServer;
let site: TestSite;
let searches = 0;
let scrapes = 0;
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks, scrape: pageDeps.scrape, provider: snapshotDeps.provider };

const answer = (n: number) => (r: any) => {
  searches++;
  const urls = [`${site.baseUrl}/standard`, `${site.baseUrl}/jsonld`, `${site.baseUrl}/different-ids-classes`, `${site.baseUrl}/no-meta-description`];
  const domains = ['rival-one.test', 'rival-two.test', 'www.rival-three.test', 'www.camp.test'];
  return Promise.resolve({
    keyword: r.keyword, searchEngine: 'google', country: 'IN', language: 'en', location: null, featuredSnippet: null, relatedQuestions: ['what?'], relatedSearches: [], serpFeatures: ['organic'], source: 'serper', retrievedAt: new Date().toISOString(),
    results: urls.slice(0, n).map((url, i) => ({ position: i + 1, title: `T${i + 1}`, url, domain: domains[i], snippet: null, type: 'organic' })),
  } as any);
};

beforeAll(async () => {
  if (!process.env.TEST_MONGO_URI) mongod = await MongoMemoryServer.create();
  await connectMongo(process.env.TEST_MONGO_URI ?? mongod.getUri('rankpilot_serp_snapshots_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  const real = pageDeps.scrape;
  pageDeps.scrape = (u) => {
    scrapes++;
    return real(u);
  };
  snapshotDeps.provider = () => ({ name: 'serper', cacheable: false, costPerRequestUsd: null, getSearchResults: answer(4) }) as any;
}, 120_000);

afterAll(async () => {
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  pageDeps.scrape = prev.scrape;
  snapshotDeps.provider = prev.provider;
  if (process.env.TEST_MONGO_URI) await mongoose.connection.dropDatabase();
  await disconnectMongo();
  await site?.close();
  await mongod?.stop();
});

describe('saved searches', () => {
  let id = '';

  it('saves the results with our rank and a note when fewer came back than asked for', async () => {
    const r = await request(app).post('/api/v1/serp-snapshots').send({ keyword: 'Flats in Gurgaon', depth: 50, domain: 'camp.test' }).expect(201);
    id = r.body.id;
    expect(r.body.returned).toBe(4);
    expect(r.body.requested).toBe(50);
    expect(r.body.note).toMatch(/Asked for 50/);
    expect(r.body.ownRank).toMatchObject({ domain: 'camp.test', position: 4 });
    expect(searches).toBe(1);
  });

  it('reads the pages of other sites only, and reuses a page read in the last day', async () => {
    const a = await request(app).post(`/api/v1/serp-snapshots/${id}/read`).send({ top: 20 }).expect(200);
    expect(a.body.tried).toBe(3);
    expect(a.body.read).toBeGreaterThan(0);
    const first = scrapes;
    expect(first).toBe(3);
    const b = await request(app).post(`/api/v1/serp-snapshots/${id}/read`).send({ top: 20 }).expect(200);
    expect(b.body.fromCache).toBe(b.body.read);
    expect(scrapes).toBe(first);
  });

  it('compares one of our pages and says what the winners share', async () => {
    const r = await request(app).post(`/api/v1/serp-snapshots/${id}/analyze`).send({ page: `${site.baseUrl}/no-meta-description` }).expect(200);
    expect(r.body.profile.pages).toBeGreaterThan(0);
    expect(Array.isArray(r.body.ideas)).toBe(true);
    const saved = await request(app).get(`/api/v1/serp-snapshots/${id}`).expect(200);
    expect(saved.body.analysis.profile.pages).toBe(r.body.profile.pages);
  });

  it('refuses to compare before the pages are read', async () => {
    const s = await request(app).post('/api/v1/serp-snapshots').send({ keyword: 'another search' }).expect(201);
    await request(app).post(`/api/v1/serp-snapshots/${s.body.id}/analyze`).send({}).expect(409);
  });

  it('lists saved searches and shows what moved between two copies', async () => {
    const list = await request(app).get('/api/v1/serp-snapshots').query({ keyword: 'flats  in gurgaon' }).expect(200);
    expect(list.body.snapshots).toHaveLength(1);
    expect((await request(app).get('/api/v1/serp-snapshots/changes').query({ keyword: 'Flats in Gurgaon' }).expect(200)).body.enough).toBe(false);
    snapshotDeps.provider = () => ({ name: 'serper', cacheable: false, costPerRequestUsd: null, getSearchResults: answer(3) }) as any;
    await request(app).post('/api/v1/serp-snapshots').send({ keyword: 'Flats in Gurgaon', domain: 'camp.test' }).expect(201);
    const ch = (await request(app).get('/api/v1/serp-snapshots/changes').query({ keyword: 'Flats in Gurgaon' }).expect(200)).body;
    expect(ch.enough).toBe(true);
    expect(ch.left).toHaveLength(1);
    expect(ch.entered).toHaveLength(0);
  });
});

describe('deeper check inside a campaign', () => {
  it('saves the search, reads the pages, and replaces the step 2 ideas', async () => {
    snapshotDeps.provider = () => ({ name: 'serper', cacheable: false, costPerRequestUsd: null, getSearchResults: answer(4) }) as any;
    const c = await Campaign.create({ siteUrl: 'sc-domain:camp.test', name: 'Deep', source: 'paste', urls: [`${site.baseUrl}/no-meta-description`], stage: 'competitors', fixes: { ...DEFAULT_FIXES } });
    const r = await request(app).post(`/api/v1/campaigns/${c._id}/deep-check`).send({}).expect(200);
    const comp = r.body.competitors;
    expect(comp.deep).toMatchObject({ requested: 50, returned: 4 });
    expect(comp.deep.profile.pages).toBeGreaterThan(0);
    expect(comp.searches[0].results.length).toBe(4);
    expect(comp.example.page).toBe(`${site.baseUrl}/no-meta-description`);
  });
});
