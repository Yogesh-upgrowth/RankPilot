import fs from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { HandoffDoc } from '../../src/modules/handoff/models';
import { impactRouter } from '../../src/modules/impact-tracker/routes';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { errorHandler, notFoundHandler } from '../../src/shared/middleware';

const app = express();
app.use(express.json());
app.use('/api/v1/impact', impactRouter);
app.use(notFoundHandler);
app.use(errorHandler);
const api = (p = '') => `/api/v1/impact${p}`;
let mongod: MongoMemoryServer;
const SITE = 'sc-domain:example.com';
const A = 'https://example.com/a', B = 'https://example.com/b', C = 'https://example.com/c', D = 'https://example.com/d';

const row = (url: string, clicks: number, impressions: number, ctr: number, position: number): GscRow => ({ keys: [url], clicks, impressions, ctr, position });
class FakeClient extends GoogleSearchConsoleClient {
  calls: Array<{ startDate: string; endDate: string }> = [];
  data: Record<string, GscRow[]> = {};
  override async accessToken() { return 'at'; }
  override async query(_t: string, _s: string, b: { startDate: string; endDate: string }): Promise<GscRow[]> {
    this.calls.push({ startDate: b.startDate, endDate: b.endDate });
    return this.data[b.startDate] ?? [];
  }
}
let fake: FakeClient;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400000));

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_impact_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  Object.assign(config.research.google, { refreshToken: 'env-token' });
  fake = new FakeClient();
  gscRuntime.client = fake;
});
afterAll(async () => { await disconnectMongo(); await mongod?.stop(); });
afterEach(() => { config.auth.apiKeys = []; fake.data = {}; fake.calls = []; });

const chg = (id: string, type: string, decision: string) => ({ changeId: id, type, decision });
async function seedHandoff(published = true) {
  const pages = [A, B, C, D].map((u) => ({ pageUrl: u, changes: [chg(`${u}-1`, 'replace_title', published ? 'published' : 'ready')], needsAPerson: [] }));
  pages.push({ pageUrl: 'https://example.com/untouched', changes: [chg('X-1', 'replace_h1', 'ready')], needsAPerson: [] });
  const d = await HandoffDoc.create({ reauditId: 'r', draftId: 'd', planId: 'p', url: A, engineVersion: 't', report: { pages } });
  return String(d._id);
}

describe('impact tracking', () => {
  it('stores the baseline for the window before publishedAt, only for pages with published changes', async () => {
    const hid = await seedHandoff();
    const pub = daysAgo(0);
    const start = daysAgo(28);
    fake.data[start] = [row(A, 20, 1000, 0.02, 6), row(B, 100, 2000, 0.05, 4)];
    const res = await request(app).post(api()).send({ handoffId: hid, siteUrl: SITE, publishedAt: pub });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    expect(fake.calls[0]).toEqual({ startDate: start, endDate: daysAgo(1) });
    expect(res.body.status).toBe('tracking');
    expect(res.body.pages.map((p: any) => p.pageUrl)).toEqual([A, B, C, D]);
    expect(res.body.pages[0]).toMatchObject({ baseline: { clicks: 20, impressions: 1000 }, changes: [{ type: 'replace_title' }], after: null });
    expect(res.body.measureAfter).toBe(iso(new Date(Date.parse(pub) + 31 * 86400000)));
  });

  it('409 NO_PUBLISHED_CHANGES when nothing is marked published', async () => {
    const hid = await seedHandoff(false);
    const res = await request(app).post(api()).send({ handoffId: hid, siteUrl: SITE });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('NO_PUBLISHED_CHANGES');
  });

  it('409 TOO_EARLY before measureAfter, with the date', async () => {
    const hid = await seedHandoff();
    const id = (await request(app).post(api()).send({ handoffId: hid, siteUrl: SITE })).body.id;
    const res = await request(app).post(api(`/${id}/measure`));
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('TOO_EARLY');
    expect(JSON.stringify(res.body)).toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it('measures deltas and the verdicts, and leaves the hand-off unchanged', async () => {
    const hid = await seedHandoff();
    const pub = daysAgo(40);
    const baseStart = iso(new Date(Date.parse(pub) - 28 * 86400000));
    fake.data[baseStart] = [row(A, 20, 1000, 0.02, 6), row(B, 100, 2000, 0.05, 4), row(C, 50, 1000, 0.05, 5), row(D, 1, 10, 0.1, 9)];
    const created = await request(app).post(api()).send({ handoffId: hid, siteUrl: SITE, publishedAt: pub });
    expect(created.status).toBe(201);
    const before = JSON.stringify(await HandoffDoc.findById(hid).lean());
    fake.data[pub] = [row(A, 30, 1000, 0.03, 5), row(B, 60, 1900, 0.0316, 4), row(C, 49, 1000, 0.049, 5), row(D, 5, 500, 0.01, 8)];
    const res = await request(app).post(api(`/${created.body.id}/measure`));
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    const by = Object.fromEntries(res.body.pages.map((p: any) => [p.pageUrl, p]));
    expect(by[A].verdict).toBe('improved');
    expect(by[A].delta).toEqual({ clicks: 10, impressions: 0, ctrPercentagePoints: 1, position: -1 });
    expect(by[B].verdict).toBe('worse');
    expect(by[C].verdict).toBe('no clear change');
    expect(by[D].verdict).toBe('too little data');
    expect(res.body.status).toBe('measured');
    expect(res.body.caveat).toMatch(/not proof of cause/);
    expect(JSON.stringify(await HandoffDoc.findById(hid).lean())).toBe(before);

    const md = await request(app).get(api(`/${created.body.id}/report?format=markdown`));
    expect(md.status).toBe(200);
    expect(md.text).toContain('not proof of cause');
    const list = await request(app).get(api());
    expect(list.body.items[0].pages).toBeUndefined();
  });
});
