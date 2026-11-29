import fs from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { AutopilotRun } from '../../src/modules/autopilot/models';
import { autopilotRouter } from '../../src/modules/autopilot/routes';
import { autopilotDeps, autopilotIdle, recoverInterruptedRuns } from '../../src/modules/autopilot/services/autopilotService';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { ImprovementPlan } from '../../src/modules/seo-improvement-strategist/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { errorHandler } from '../../src/shared/middleware';
import { startTestSite, type TestSite } from '../test-sites/server';

const app = express().use(express.json()).use('/api/v1/autopilot', autopilotRouter).use(errorHandler);
const api = (p = '') => `/api/v1/autopilot${p}`;
let mongod: MongoMemoryServer;
let site: TestSite;
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks, refresh: config.research.google.refreshToken };
const BAD = 'https://nonexistent-host.invalid/gone';
let rows: { url: string; clicks: number; impressions: number; position: number }[] = [];
let failSync = false;

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async query(_t: string, _s: string, b: { dimensions: string[] }): Promise<GscRow[]> {
    if (failSync) throw new Error('Google said no');
    if (b.dimensions.length === 2) return rows.map((r) => ({ keys: [r.url, 'seo basics'], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: r.position }));
    return rows.map((r) => ({ keys: [r.url], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: r.position }));
  }
}

const run = async (body: Record<string, unknown> = {}) => {
  const res = await request(app).post(api()).send({ siteUrl: 'sc-domain:127.0.0.1', ...body }).expect(202);
  await autopilotIdle();
  return (await request(app).get(api(`/${res.body.id}`)).expect(200)).body;
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_autopilot_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  (config.audit as any).linkCheckEnabled = false;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  autopilotDeps.pollMs = 50;
  rows = [
    { url: `${site.baseUrl}/no-meta-description`, clicks: 2, impressions: 900, position: 3.2 },
    { url: `${site.baseUrl}/standard`, clicks: 1, impressions: 400, position: 4.1 },
    { url: BAD, clicks: 0, impressions: 300, position: 6 },
    { url: `${site.baseUrl}/tiny`, clicks: 0, impressions: 3, position: 2 },
  ];
});
afterAll(async () => {
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  config.research.google.refreshToken = prev.refresh;
  await site.close();
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  config.auth.apiKeys = [];
  failSync = false;
});

describe('autopilot', () => {
  let main: any;

  it('runs the whole loop on weak pages: audit, plan with Search Console numbers, approve, draft, accept, re-audit', async () => {
    main = await run({ top: 5 });
    expect(main.error).toBeNull();
    expect(main.status).toBe('completed');
    expect(main.stage).toBe('done');
    expect(main.steps.map((s: any) => s.name)).toEqual(['sync_gsc', 'rank_pages', 'audit_pages', 'plan', 'approve', 'draft', 'accept', 'reaudit']);
    expect(main.steps.every((s: any) => s.status === 'done' && s.startedAt && s.finishedAt)).toBe(true);
    expect(main.siteAuditId && main.planId && main.draftId && main.reauditId).toBeTruthy();
    expect(main.summary.approvedRecommendationIds.length).toBeGreaterThan(0);
    expect(main.summary.acceptedChangeIds.length).toBeGreaterThan(0);
    expect(main.summary.notes.join(' ')).toMatch(/Nothing was published/);
    // the run released its lease when it finished
    expect((await AutopilotRun.findById(main.id).lean())!.lease).toBeNull();
  }, 240_000);

  it('lists a page that could not be audited with score null and its error, and ranks audited pages first', () => {
    expect(main.weakPages).toHaveLength(3); // /tiny is under the impressions floor
    const bad = main.weakPages.find((w: any) => w.url === BAD);
    expect(bad.score).toBeNull();
    expect(bad.whyWeak).toMatch(/could not be audited/);
    expect(bad.rank).toBe(3);
    const good = main.weakPages.filter((w: any) => w.score !== null);
    expect(good).toHaveLength(2);
    expect(good[0].whyWeak).toMatch(/impressions and \d+ clicks at average position/);
    expect(good[0].whyWeak).toMatch(/audit scored/);
  });

  it('feeds the Search Console numbers into the plan and never marks anything implemented or verified', async () => {
    const plan = await ImprovementPlan.findById(main.planId).lean();
    expect(plan!.gscSnapshotId).toBe(main.snapshotId);
    const recs = (plan!.report as any).recommendations as any[];
    const withGsc = recs.filter((r) => r.evidence.searchConsole);
    expect(withGsc.length).toBeGreaterThan(0);
    expect(withGsc[0].priorityReason).toMatch(/This page had \d+ impressions and \d+ clicks in the last 90 days\./);
    expect(recs.every((r) => ['pending', 'approved'].includes(r.status))).toBe(true);
    expect(recs.filter((r) => r.status === 'approved').map((r) => r.id).sort()).toEqual([...main.summary.approvedRecommendationIds].sort());
  });

  it('stops at the plan with stage awaiting_approval when autoApprove is false', async () => {
    const r = await run({ autoApprove: false, top: 2 });
    expect(r.status).toBe('completed');
    expect(r.stage).toBe('awaiting_approval');
    expect(r.planId).toBeTruthy();
    expect(r.draftId).toBeNull();
    expect(r.steps.slice(0, 4).every((s: any) => s.status === 'done')).toBe(true);
    expect(r.steps.slice(4).every((s: any) => s.status === 'skipped')).toBe(true);
    const recs = ((await ImprovementPlan.findById(r.planId).lean())!.report as any).recommendations as any[];
    expect(recs.every((x) => x.status === 'pending')).toBe(true);
  }, 240_000);

  it('completes with nothing to do when no page qualifies, and fails clearly when Search Console fails', async () => {
    const none = await run({ minImpressions: 100000 });
    expect(none.status).toBe('completed');
    expect(none.weakPages).toEqual([]);
    expect(none.steps.slice(2).every((s: any) => s.status === 'skipped')).toBe(true);
    failSync = true;
    const bad = await run();
    expect(bad.status).toBe('failed');
    expect(bad.error.step).toBe('sync_gsc');
    expect(bad.steps[0].status).toBe('failed');
    expect(bad.steps.slice(1).every((s: any) => s.status === 'skipped')).toBe(true);
  });

  it('validates input, needs the API key, 404s an unknown run, and marks interrupted runs failed on restart', async () => {
    await request(app).post(api()).send({ siteUrl: '' }).expect(400);
    await request(app).post(api()).send({ siteUrl: 'sc-domain:a.com', days: 91 }).expect(400);
    await request(app).post(api()).send({ siteUrl: 'sc-domain:a.com', top: 11 }).expect(400);
    await request(app).get(api('/nope')).expect(400);
    await request(app).get(api(`/${'a'.repeat(24)}`)).expect(404);
    config.auth.apiKeys = ['k1'];
    await request(app).post(api()).send({ siteUrl: 'sc-domain:a.com' }).expect(401);
    config.auth.apiKeys = [];
    // a run whose worker stopped and that cannot be continued any more (too many hand-offs) is marked interrupted
    const stuck = await AutopilotRun.create({ status: 'running', stage: 'audit_pages', request: {}, steps: [], continuations: 99, lease: { owner: 'dead', until: new Date(Date.now() - 1000) } });
    expect(await recoverInterruptedRuns([String(stuck._id)])).toBe(1);
    const after = await request(app).get(api(`/${stuck._id}`)).expect(200);
    expect(after.body.status).toBe('failed');
    expect(after.body.stage).toBe('interrupted');
    expect(after.body.error.code).toBe('INTERRUPTED');
  });
});
