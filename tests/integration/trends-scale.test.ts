import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { discoverDeps } from '../../src/modules/trends/discover';
import { trendDeps } from '../../src/modules/trends/sources';
import { InventoryPage } from '../../src/modules/url-inventory/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

/** The real site: ~9,800 pages stored under the www address while the picker says sc-domain:. */
const app = createApp();
let mongod: MongoMemoryServer;
const PICKER = 'sc-domain:homzrealtor.com';
const STORED = 'https://www.homzrealtor.com/';
const H = 'https://www.homzrealtor.com';
const prev = { ...trendDeps };

beforeAll(async () => {
  if (!process.env.TEST_MONGO_URI) mongod = await MongoMemoryServer.create();
  await connectMongo(process.env.TEST_MONGO_URI ?? mongod.getUri('rankpilot_trends_scale_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  discoverDeps.suggest = async () => ['sector 56 gurgaon metro', 'sector 56 gurgaon price trend'];
  discoverDeps.sleep = async () => undefined;
  discoverDeps.volumes = async () => ({ rows: new Map(), notes: [] });
  trendDeps.googleTop = (async () => ({ id: 's', source: 'serper', results: [{ position: 1, title: 'Sector 56 Gurgaon guide', url: 'https://a.com/1', domain: 'a.com', snippet: 'DLF golf course extension' }], featuredSnippet: null, relatedQuestions: [], relatedSearches: [], ownRank: { domain: 'homzrealtor.com', position: null, url: null } })) as never;
  trendDeps.fetchJson = async () => ({ data: { children: [] } });
  trendDeps.serp = () => null;
  const rows: Record<string, unknown>[] = [];
  const add = (path: string) => rows.push({ siteUrl: STORED, url: `${H}${path}`, template: '/x/*', bucket: 'A', impressions: rows.length % 97, clicks: 1, missingSince: null });
  for (let i = 1; i <= 146; i++) add(`/project-listing/gurgaon/sectors/sector-${i}`);
  for (let i = 0; i < 46; i++) add(`/developer/builder-${i}`);
  for (let i = 0; i < 2106; i++) add(`/project/gurgaon/some-project-${i}`);
  for (let i = 0; i < 7400; i++) add(`/gurgaon-pin-codes/${100000 + i}`);
  await InventoryPage.insertMany(rows);
}, 180_000);

afterAll(async () => {
  Object.assign(trendDeps, prev);
  if (process.env.TEST_MONGO_URI) await mongoose.connection.dropDatabase();
  await disconnectMongo();
  await mongod?.stop();
});

describe('trends on the real-sized site', () => {
  it('finds the pages although they are stored under the www address, and answers quickly', async () => {
    const t0 = Date.now();
    const res = await request(app).post('/api/v1/trends').send({ siteUrl: PICKER, topic: 'Sector 56 Gurgaon' });
    const took = Date.now() - t0;
    expect(res.status).toBe(201);
    expect(res.body.notes.join(' ')).not.toMatch(/no pages in the inventory/);
    const primary = res.body.targets.find((g: any) => g.primary);
    expect(primary.pages.map((p: any) => p.url)).toContain(`${H}/project-listing/gurgaon/sectors/sector-56`);
    expect(took).toBeLessThan(15_000);
  }, 60_000);
});
