import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { KeywordVolume } from '../../src/modules/seo-research/models/keywordVolume';
import { buildVolumeSource, freeKeywordDeps, SuggestSource, type VolumeSourceName } from '../../src/modules/seo-research/providers/freeKeywords';
import type { FetchLike } from '../../src/modules/seo-research/providers/http';
import { resetRatioCache } from '../../src/modules/seo-research/services/keywordVolumes';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { resetServiceHealth } from '../../src/shared/quota/serviceHealth';

/**
 * Keyword volumes end to end: uploaded exports, the free services (faked HTTP), what is stored, the cross-check
 * between sources, and the Bing ratio learnt from keywords that have both figures.
 */
const app = createApp();
let mongod: MongoMemoryServer;
const saved = { kw: JSON.parse(JSON.stringify(config.research.keywords)), google: { ...config.research.google }, dfs: { ...config.research.dataforseo }, bing: config.backlinks.bingKey, deps: { ...freeKeywordDeps } };
const calls: string[] = [];
const fakeFetch: FetchLike = async (url, init) => {
  calls.push(url);
  const u = new URL(url);
  let body: unknown = {};
  if (u.host === 'oauth2.googleapis.com') body = { access_token: 'at', expires_in: 3600 };
  if (u.host === 'googleads.googleapis.com') body = { results: (JSON.parse(init.body!).keywords as string[]).map((k) => ({ text: k, keywordMetrics: { avgMonthlySearches: k === 'flats in baner' ? '2900' : '170' } })) };
  if (u.host === 'suggestqueries.google.com') body = [u.searchParams.get('q'), [`${u.searchParams.get('q')} price`, 'how to buy a flat in baner']];
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_keywords_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  resetServiceHealth();
  Object.assign(config.research.keywords, { chain: ['googleads'], ideasChain: ['google_suggest'], suggestMaxRequests: 4, googleAds: { customerId: '1234567890', loginCustomerId: undefined, refreshToken: 'rt', developerToken: 'dt', version: 'v26' } });
  Object.assign(config.research.google, { clientId: 'cid', clientSecret: 'cs' });
  Object.assign(config.research.dataforseo, { username: undefined, password: undefined });
  config.backlinks.bingKey = undefined;
  freeKeywordDeps.build = (n: VolumeSourceName) => buildVolumeSource(n, { fetchImpl: fakeFetch, retries: 0 });
  freeKeywordDeps.suggest = (n) => new SuggestSource(n, { fetchImpl: fakeFetch, retries: 0 });
  freeKeywordDeps.sleep = async () => undefined;
});
afterAll(async () => {
  Object.assign(config.research.keywords, saved.kw);
  Object.assign(config.research.google, saved.google);
  Object.assign(config.research.dataforseo, saved.dfs);
  config.backlinks.bingKey = saved.bing;
  Object.assign(freeKeywordDeps, saved.deps);
  await disconnectMongo();
  await mongod?.stop();
});

const planner = [
  'Keyword Stats 2026-12-01 at 10_00_00',
  'December 1, 2025 - November 30, 2026',
  'Keyword\tCurrency\tAvg. monthly searches\tCompetition\tCompetition (indexed value)\tTop of page bid (low range)',
  'flats in wakad\tINR\t1K – 10K\tHigh\t85\t12.50',
  '2 bhk flats in wakad\tINR\t880\tHigh\t90\t15.00',
].join('\n');

describe('uploads', () => {
  it('stores a Keyword Planner export and a Semrush export side by side, and cross-checks them', async () => {
    const a = await request(app).post('/api/v1/research/volumes/import').send({ csv: planner, tool: 'keyword_planner' });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ tool: 'keyword_planner', target: { country: 'IN', language: 'en' }, keywords: 2, skipped: 0, ranges: 1 });
    const b = await request(app).post('/api/v1/research/volumes/import').send({ csv: 'Keyword,Volume\n2 bhk flats in wakad,8100\nflats in wakad,2400\n', tool: 'semrush' });
    expect(b.body.keywords).toBe(2);
    expect(await KeywordVolume.countDocuments()).toBe(4);

    const r = await request(app).post('/api/v1/research/volumes/lookup').send({ keywords: ['Flats in Wakad', '2 BHK flats in Wakad', 'villa in hinjewadi'] });
    expect(r.status).toBe(200);
    const [wakad, twoBhk, villa] = r.body.keywords;
    expect(wakad).toMatchObject({ keyword: 'flats in wakad', tail: 'short', source: 'import:semrush', searchVolume: 2400, volume: { kind: 'measured', agreement: 'agree' } });
    // Semrush says 8,100, Keyword Planner 880: reported, not averaged
    expect(twoBhk).toMatchObject({ source: 'import:keyword_planner', searchVolume: 880, volume: { agreement: 'disagree' } });
    expect(villa).toMatchObject({ searchVolume: null, volume: { kind: 'none' } });
  });

  it('refuses a file it cannot read', async () => {
    const r = await request(app).post('/api/v1/research/volumes/import').send({ csv: 'a,b\n1,2' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('UNKNOWN_COLUMNS');
  });
});

describe('the free services', () => {
  it('lookup with fetch asks Google only for keywords with no fresh Google figure, and stores the answers', async () => {
    calls.length = 0;
    const r = await request(app).post('/api/v1/research/volumes/lookup').send({ keywords: ['flats in wakad', 'flats in baner'], fetch: true });
    expect(r.status).toBe(200);
    expect(r.body.keywords[1]).toMatchObject({ keyword: 'flats in baner', searchVolume: 2900, source: 'googleads', volume: { kind: 'measured', agreement: 'single' } });
    const asked = calls.filter((c) => c.includes('generateKeywordHistoricalMetrics'));
    expect(asked).toHaveLength(1);
    expect(await KeywordVolume.findOne({ keyword: 'flats in baner', source: 'googleads' }).lean()).toMatchObject({ value: 2900, country: 'IN', language: 'en' });
    // asked again: stored, so nothing is sent
    calls.length = 0;
    await request(app).post('/api/v1/research/volumes/lookup').send({ keywords: ['flats in baner'], fetch: true });
    expect(calls).toEqual([]);
  });

  it('keyword ideas come with their tail and volume', async () => {
    const r = await request(app).post('/api/v1/research/keyword-ideas').send({ seeds: ['flats in baner'], limit: 5 });
    expect(r.status).toBe(200);
    const q = r.body.ideas.find((i: { keyword: string }) => i.keyword === 'how to buy a flat in baner');
    expect(q).toMatchObject({ kind: 'question', tail: 'long', from: 'google_suggest', searchVolume: 170 });
    expect(r.body.ideas[0]).toMatchObject({ keyword: 'flats in baner', kind: 'seed', searchVolume: 2900 });
    expect(r.body.tails.long).toBeGreaterThan(0);
  });

  it('learns the Bing-to-Google ratio once enough keywords have both', async () => {
    const now = new Date();
    const rows = Array.from({ length: 9 }, (_, i) => `kw ${i} pune`);
    await KeywordVolume.insertMany(rows.flatMap((k, i) => [
      { keyword: k, country: 'IN', language: 'en', source: 'googleads', value: 1000 + i * 100, measuredAt: now },
      { keyword: k, country: 'IN', language: 'en', source: 'bing', value: 10, measuredAt: now },
    ]));
    resetRatioCache();
    const s = await request(app).get('/api/v1/research/volumes/status');
    expect(s.status).toBe(200);
    expect(s.body.bingRatio).toEqual({ ratio: 140, pairs: 9, calibrated: true });
    expect(s.body.stored.bySource.map((x: { source: string }) => x.source)).toEqual(expect.arrayContaining(['googleads', 'bing', 'import:keyword_planner', 'import:semrush']));
    expect(s.body.volumes[0]).toMatchObject({ name: 'googleads', configured: true });
  });
});
