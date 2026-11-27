import fs from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { extractPage } from '../../src/modules/scraper/extractors';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { SearchGapScan } from '../../src/modules/search-gaps/models';
import { searchGapsRouter } from '../../src/modules/search-gaps/routes';
import { gapDeps, recoverInterruptedScans, searchGapsIdle } from '../../src/modules/search-gaps/services/searchGapService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { FetchError } from '../../src/shared/errors';
import { errorHandler } from '../../src/shared/middleware';

const app = express().use(express.json()).use('/api/v1/search-gaps', searchGapsRouter).use(errorHandler);
const api = (p = '') => `/api/v1/search-gaps${p}`;
let mongod: MongoMemoryServer;
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks, refresh: config.research.google.refreshToken };
const realScrape = gapDeps.scrape;
const BASE = 'http://127.0.0.1:9';

const body = (h1: string, desc: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${h1}</title><meta name="description" content="${desc}"></head><body><main><h1>${h1}</h1>` +
  '<p>The neighbourhood has good schools, wide parks, regular metro access and many local shops for families who plan a move here this year.</p>' +
  '<p>The Pin code 122016 covers the whole sector and is used by every post office, courier and delivery service that serves the area today.</p>' +
  '<p>Residents say the roads are quiet, the water supply is steady and the community hall hosts events on most weekends throughout the year.</p></main></body></html>';
const LONG_DESC = 'A short guide to the neighbourhood with schools, parks, metro access and local shops for families planning a move.';
const pagesHtml: Record<string, string> = {
  '/gap-page': body('Sector Guide', LONG_DESC),
  '/ok-page': body('Ok Guide', `${LONG_DESC} Pin code 122016 is shared by the whole sector.`),
  '/flaky': body('Flaky Guide', LONG_DESC),
  '/dead': body('Dead Guide', LONG_DESC),
};
const calls = new Map<string, number>();
const GSC: { url: string; clicks: number; impressions: number; position: number }[] = [
  { url: `${BASE}/ok-page`, clicks: 3, impressions: 300, position: 4 },
  { url: `${BASE}/gap-page`, clicks: 2, impressions: 900, position: 3.2 },
  { url: `${BASE}/flaky`, clicks: 1, impressions: 200, position: 5 },
  { url: `${BASE}/dead`, clicks: 1, impressions: 150, position: 5 },
  { url: 'https://nonexistent-host.invalid/gone', clicks: 0, impressions: 100, position: 6 },
  { url: `${BASE}/tiny`, clicks: 0, impressions: 5, position: 2 },
];

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async query(_t: string, _s: string, b: { dimensions: string[] }): Promise<GscRow[]> {
    if (b.dimensions.length === 2) return GSC.flatMap((r) => ['pin code zone', 'zone pin code', 'pin code list'].map((q) => ({ keys: [r.url, q], clicks: 0, impressions: Math.round(r.impressions / 3), ctr: 0.005, position: r.position })));
    return GSC.map((r) => ({ keys: [r.url], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: r.position }));
  }
}

const scan = async (extra: Record<string, unknown> = {}) => {
  const res = await request(app).post(api()).send({ siteUrl: 'sc-domain:127.0.0.1', ...extra }).expect(202);
  await searchGapsIdle();
  return (await request(app).get(api(`/${res.body.id}`)).expect(200)).body;
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_gaps_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(9);
  config.auth.rateLimitMax = 0;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  Object.assign(gapDeps, { pauseMs: 0, retryDelayMs: 10 });
  gapDeps.scrape = async (url: string) => {
    const path = new URL(url).pathname;
    calls.set(path, (calls.get(path) ?? 0) + 1);
    if (path === '/dead') throw new FetchError('timed out', true, 'timeout');
    if (path === '/flaky' && calls.get(path) === 1) throw new FetchError('timed out', true, 'timeout');
    const html = pagesHtml[path];
    if (!html) throw new FetchError('HTTP 404', false, 'network');
    return { page: extractPage({ html, requestedUrl: url, finalUrl: url, statusCode: 200, contentType: 'text/html', xRobotsTag: null, redirectChain: [] }) } as any;
  };
});
afterAll(async () => {
  gapDeps.scrape = realScrape;
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  config.research.google.refreshToken = prev.refresh;
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  config.auth.apiKeys = [];
});

describe('search gap scan', () => {
  let main: any;

  it('scans every page over the impressions floor, orders by impressions, and finds the description gap with a proposal', async () => {
    main = await scan();
    expect(main.status).toBe('completed');
    expect(main.error).toBeNull();
    expect(main.snapshotId).toBeTruthy();
    expect(main.pages.map((p: any) => p.url.replace(BASE, ''))).toEqual(['/gap-page', '/ok-page', '/flaky', '/dead', 'https://nonexistent-host.invalid/gone']); // /tiny is under 15 impressions
    expect(main.progress).toEqual({ done: 5, total: 5 });
    const gap = main.pages[0];
    expect(gap.status).toBe('gap');
    expect(gap.gaps[0]).toMatchObject({ kind: 'description', term: 'pin code' });
    expect(gap.gaps[0].proposed).toMatch(/Pin code 122016/);
    expect(gap.gaps[0].basis).toMatch(/word for word/);
    expect(gap.impressions).toBe(900);
    expect(main.pages[1].gaps.some((g: any) => g.kind === 'description')).toBe(false); // its description already says it (title or answer-block gaps may still be listed)
  });

  it('retries a timed-out page once later in the same run, and marks one that keeps timing out unreachable with its error', () => {
    expect(calls.get('/flaky')).toBe(2);
    expect(main.pages.find((p: any) => p.url.endsWith('/flaky')).status).toBe('gap');
    expect(calls.get('/dead')).toBe(2);
    const dead = main.pages.find((p: any) => p.url.endsWith('/dead'));
    expect(dead.status).toBe('unreachable');
    expect(dead.error).toMatch(/did not answer|timed out/);
    expect(dead.gaps).toEqual([]);
  });

  it('lists an address that cannot be fetched as unreachable; summary counts add up', () => {
    const bad = main.pages.find((p: any) => p.url.includes('nonexistent-host'));
    expect(bad.status).toBe('unreachable');
    expect(bad.error).toBeTruthy();
    expect(main.summary).toEqual({ scanned: 3, gaps: main.pages.filter((p: any) => p.status === 'gap').length, unreachable: 2 });
  });

  it('respects maxPages and minImpressions', async () => {
    const r = await scan({ maxPages: 2, minImpressions: 250 });
    expect(r.pages.map((p: any) => p.url.replace(BASE, ''))).toEqual(['/gap-page', '/ok-page']);
    expect(r.summary.scanned).toBe(2);
  });

  it('validates input, needs the API key, 404s an unknown scan, and marks interrupted scans failed on restart', async () => {
    await request(app).post(api()).send({ siteUrl: '' }).expect(400);
    await request(app).post(api()).send({ siteUrl: 'sc-domain:a.com', days: 91 }).expect(400);
    await request(app).post(api()).send({ siteUrl: 'sc-domain:a.com', maxPages: 101 }).expect(400);
    await request(app).get(api('/nope')).expect(400);
    await request(app).get(api(`/${'a'.repeat(24)}`)).expect(404);
    config.auth.apiKeys = ['k1'];
    await request(app).post(api()).send({ siteUrl: 'sc-domain:a.com' }).expect(401);
    config.auth.apiKeys = [];
    const stuck = await SearchGapScan.create({ status: 'running', request: {} });
    expect(await recoverInterruptedScans()).toBeGreaterThanOrEqual(1);
    const after = await request(app).get(api(`/${stuck._id}`)).expect(200);
    expect(after.body.status).toBe('failed');
    expect(after.body.error.code).toBe('INTERRUPTED');
  });
});
