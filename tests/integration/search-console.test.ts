import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

// no real audit (network) is started from this test
vi.mock('../../src/modules/seo-auditor/services/siteAuditService', async (orig) => ({
  ...((await orig()) as object),
  startSiteAudit: vi.fn(async (req: { urls?: string[] }) => ({ _id: new mongoose.Types.ObjectId(), urls: req.urls })),
}));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { GscConnection } from '../../src/modules/search-console/models';
import { startSiteAudit } from '../../src/modules/seo-auditor/services/siteAuditService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

const app = createApp();
const api = (p = '') => `/api/v1/gsc${p}`;
let mongod: MongoMemoryServer;

class FakeClient extends GoogleSearchConsoleClient {
  queries: string[] = [];
  override authUrl(state: string) { return `https://accounts.example/auth?state=${state}`; }
  override async exchangeCode(code: string) { return code === 'good' ? { refreshToken: 'REFRESH-SECRET', accessToken: 'at' } : { refreshToken: null, accessToken: 'at' }; }
  override async accessToken(rt: string) { if (rt !== 'REFRESH-SECRET') throw new Error('wrong token'); return 'at'; }
  override async listSites() { return [{ siteUrl: 'sc-domain:a.com', permissionLevel: 'siteOwner' }]; }
  override async query(_t: string, _s: string, b: { dimensions: string[]; startDate: string }): Promise<GscRow[]> {
    this.queries.push(b.dimensions.join('+'));
    const row = (keys: string[], clicks: number, impressions: number, ctr: number, position: number): GscRow => ({ keys, clicks, impressions, ctr, position });
    if (b.dimensions.length === 2) return [row(['https://a.com/flats', 'flats in gurgaon'], 5, 900, 0.005, 3), row(['https://a.com/flats', 'buy flats'], 2, 400, 0.005, 3)];
    // sync asks for the current period first and the previous period second
    this.pageCalls++;
    return this.pageCalls % 2 === 1 ? [row(['https://a.com/flats'], 6, 1300, 0.0046, 3), row(['https://a.com/tiny'], 1, 5, 0.2, 4)] : [row(['https://a.com/flats'], 30, 1000, 0.03, 3)];
  }
  pageCalls = 0;
}

let fake: FakeClient;
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_gsc_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  Object.assign(config.research.google, { clientId: 'cid', clientSecret: 'csecret', redirectUri: 'http://localhost:3000/api/v1/gsc/callback', refreshToken: undefined });
  fake = new FakeClient();
  gscRuntime.client = fake;
});
afterAll(async () => {
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => { config.auth.apiKeys = []; });

describe('Search Console API', () => {
  it('is not connected at first, and says what is missing when not configured', async () => {
    const s = await request(app).get(api('/status')).expect(200);
    expect(s.body).toMatchObject({ configured: true, connected: false, readOnly: true });
    await request(app).get(api('/properties')).expect(409);
  });

  it('connects through the one-time state, stores the token encrypted, and rejects a bad or reused state', async () => {
    const c = await request(app).post(api('/connect')).expect(200);
    const state = new URL(c.body.url).searchParams.get('state')!;
    const cb = await request(app).get(api(`/callback?state=${state}&code=good`)).expect(302);
    expect(cb.headers.location).toBe('/analyze/?gsc=connected');
    const stored = await GscConnection.findOne({ key: 'default' }).lean();
    expect(String(stored!.refreshTokenEnc)).not.toContain('REFRESH-SECRET');
    const s = await request(app).get(api('/status')).expect(200);
    expect(s.body).toMatchObject({ connected: true, source: 'database' });
    expect(JSON.stringify(s.body)).not.toContain('REFRESH-SECRET');
    // reuse of the same state, and a made-up state
    expect((await request(app).get(api(`/callback?state=${state}&code=good`))).headers.location).toContain('reason=GSC_BAD_STATE');
    expect((await request(app).get(api('/callback?state=nope&code=good'))).headers.location).toContain('reason=GSC_BAD_STATE');
    expect((await request(app).get(api('/callback?error=access_denied'))).headers.location).toBe('/analyze/?gsc=denied');
  });

  it('lists properties, syncs a snapshot and ranks opportunities with the numbers behind them', async () => {
    const p = await request(app).get(api('/properties')).expect(200);
    expect(p.body.sites[0].siteUrl).toBe('sc-domain:a.com');
    const sync = await request(app).post(api('/sync')).send({ siteUrl: 'sc-domain:a.com', days: 28 }).expect(201);
    expect(sync.body.totals).toMatchObject({ pages: 2, clicks: 7 });
    const o = await request(app).get(api(`/opportunities?snapshotId=${sync.body.id}`)).expect(200);
    expect(o.body.opportunities).toHaveLength(1); // /tiny is under the impressions floor
    const top = o.body.opportunities[0];
    expect(top.url).toBe('https://a.com/flats');
    expect(top.kinds).toEqual(expect.arrayContaining(['low_ctr', 'declining']));
    expect(top.topQueries[0].query).toBe('flats in gurgaon');
    expect(o.body.notes.join(' ')).toMatch(/do not forecast/);
    const snap = await request(app).get(api(`/snapshots/${sync.body.id}`)).expect(200);
    expect(snap.body.pages).toHaveLength(2);
    (globalThis as any).__snap = sync.body.id;
  });

  it('starts an audit of the top opportunity pages, and refuses when none qualify', async () => {
    const id = (globalThis as any).__snap as string;
    const r = await request(app).post(api('/improve')).send({ snapshotId: id, top: 5 }).expect(202);
    expect(r.body.urls).toEqual(['https://a.com/flats']);
    expect(startSiteAudit).toHaveBeenCalledWith({ urls: ['https://a.com/flats'] }, 'anonymous');
    await request(app).post(api('/improve')).send({ snapshotId: id, top: 5, minImpressions: 99999 }).expect(400);
  });

  it('validates input, requires the API key (except the Google callback) and can disconnect', async () => {
    await request(app).post(api('/sync')).send({ siteUrl: '' }).expect(400);
    await request(app).post(api('/sync')).send({ siteUrl: 'sc-domain:a.com', days: 0 }).expect(400);
    await request(app).post(api('/sync')).send({ siteUrl: 'sc-domain:a.com', days: 91 }).expect(400);
    await request(app).get(api('/opportunities')).expect(400);
    config.auth.apiKeys = ['k1'];
    await request(app).get(api('/status')).expect(401);
    await request(app).post(api('/connect')).expect(401);
    await request(app).get(api('/callback?error=access_denied')).expect(302); // no key needed: Google sends the browser here
    await request(app).get(api('/status')).set('x-api-key', 'k1').expect(200);
    config.auth.apiKeys = [];
    expect((await request(app).delete(api('/connection')).expect(200)).body.removed).toBe(true);
    expect((await request(app).get(api('/status'))).body.connected).toBe(false);
  });
});
