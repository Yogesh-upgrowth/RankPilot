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
import { autopilotDeps, autopilotIdle, continueAutopilot, recoverInterruptedRuns } from '../../src/modules/autopilot/services/autopilotService';
import { PageDraftDoc } from '../../src/modules/page-draft-generator/models';
import { ImprovementPlan } from '../../src/modules/seo-improvement-strategist/models';
import { backgroundIdle, runtimeTest } from '../../src/shared/runtime/background';
import { continuationDeps } from '../../src/shared/runtime/continuation';
import { STEP_LABELS, STEP_NAMES } from '../../src/modules/autopilot/types';
import { reauditDeps } from '../../src/modules/draft-reauditor/services/reauditService';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { scannerDeps } from '../../src/modules/seo-auditor/scanner/pageScanner';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { FetchError } from '../../src/shared/errors';
import { errorHandler } from '../../src/shared/middleware';
import { startTestSite, type TestSite } from '../test-sites/server';

const app = express().use(express.json()).use('/api/v1/autopilot', autopilotRouter).use(errorHandler);
const api = (p = '') => `/api/v1/autopilot${p}`;
let mongod: MongoMemoryServer;
let site: TestSite;
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks, refresh: config.research.google.refreshToken };
const realReaudit = reauditDeps.scrape;
const realScan = scannerDeps.scrape;
const realStart = autopilotDeps.startSiteAudit;
const realSend = continuationDeps.send;
let rows: { url: string; clicks: number; impressions: number; position: number }[] = [];
let failSync = false;
let siteAuditStarts = 0;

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

const start = async (body: Record<string, unknown> = {}) => {
  const res = await request(app).post(api()).send({ siteUrl: 'sc-domain:127.0.0.1', ...body }).expect(202);
  await autopilotIdle();
  return res.body.id as string;
};
const get = async (id: string) => (await request(app).get(api(`/${id}`)).expect(200)).body;
const resume = async (id: string) => {
  const res = await request(app).post(api(`/${id}/resume`)).expect(202);
  expect(res.body.id).toBe(id);
  await autopilotIdle();
  return get(id);
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_resume_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  (config.audit as any).linkCheckEnabled = false;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  Object.assign(autopilotDeps, { pollMs: 50, auditRetryPauseMs: 10, reauditRetryPauseMs: 10 });
  autopilotDeps.startSiteAudit = (async (...a: Parameters<typeof realStart>) => {
    siteAuditStarts++;
    return realStart(...a);
  }) as typeof realStart;
  rows = [
    { url: `${site.baseUrl}/no-meta-description`, clicks: 2, impressions: 900, position: 3.2 },
    { url: `${site.baseUrl}/standard`, clicks: 1, impressions: 400, position: 4.1 },
  ];
});
afterAll(async () => {
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  config.research.google.refreshToken = prev.refresh;
  autopilotDeps.startSiteAudit = realStart;
  scannerDeps.scrape = realScan;
  reauditDeps.scrape = realReaudit;
  await site.close();
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  config.auth.apiKeys = [];
  failSync = false;
  scannerDeps.scrape = realScan;
  reauditDeps.scrape = realReaudit;
});

describe('autopilot resume', () => {
  it('continues a failed run under the same id: the failed step and the skipped ones run, nothing else', async () => {
    failSync = true;
    const id = await start();
    const failed = await get(id);
    expect(failed.status).toBe('failed');
    expect(failed.steps[0].status).toBe('failed');
    failSync = false;
    const done = await resume(id);
    expect(done.status).toBe('completed');
    expect(done.error).toBeNull();
    expect(done.steps.every((s: any) => s.status === 'done')).toBe(true);
    expect(done.snapshotId && done.siteAuditId && done.planId && done.draftId && done.reauditId).toBeTruthy();
    // a completed run with every step done cannot be resumed
    await request(app).post(api(`/${id}/resume`)).expect(409);
  }, 240_000);

  it('records a clear detail when the site does not answer at re-audit (run still completed), and resume redoes only that step with the stored ids', async () => {
    let tries = 0;
    reauditDeps.scrape = async () => {
      tries++;
      throw new FetchError('timeout', true, 'timeout');
    };
    siteAuditStarts = 0;
    const id = await start();
    const first = await get(id);
    expect(first.status).toBe('completed');
    const re = first.steps.find((s: any) => s.name === 'reaudit');
    expect(re.status).toBe('failed');
    expect(re.detail).toMatch(/The site did not answer; run resume later/);
    expect(tries).toBeGreaterThanOrEqual(2); // retried once after the pause
    expect(first.steps.filter((s: any) => s.name !== 'reaudit').every((s: any) => s.status === 'done')).toBe(true);
    const startsBefore = siteAuditStarts;

    reauditDeps.scrape = realReaudit;
    const after = await resume(id);
    expect(after.status).toBe('completed');
    expect(after.steps.every((s: any) => s.status === 'done')).toBe(true);
    expect(after.reauditId).toBeTruthy();
    for (const k of ['snapshotId', 'siteAuditId', 'planId', 'draftId']) expect(after[k]).toBe(first[k]);
    expect(after.weakPages).toEqual(first.weakPages);
    expect(after.summary.approvedRecommendationIds).toEqual(first.summary.approvedRecommendationIds);
    expect(siteAuditStarts).toBe(startsBefore); // the audit step was not repeated
  }, 240_000);

  it('retries pages that timed out in the audit step once, and says so in the step detail', async () => {
    let failed = false;
    scannerDeps.scrape = async (url, opts) => {
      if (!failed && url.endsWith('/standard')) {
        failed = true;
        throw new FetchError('slow', true, 'timeout');
      }
      return realScan(url, opts);
    };
    const id = await start();
    const r = await get(id);
    expect(r.status).toBe('completed');
    const audit = r.steps.find((s: any) => s.name === 'audit_pages');
    expect(audit.detail).toMatch(/retried once/);
    expect(r.summary.auditRetry.timedOut).toHaveLength(1);
    expect(r.summary.auditRetry.recovered).toHaveLength(1);
  }, 240_000);

  it('continues a run whose worker stopped (expired lease) by itself, from its first step, and refuses unknown ids', async () => {
    const steps = STEP_NAMES.map((name) => ({ name, label: STEP_LABELS[name], status: 'pending', detail: null, startedAt: null, finishedAt: null }));
    const body = { siteUrl: 'sc-domain:127.0.0.1', days: 90, top: 5, useAi: false, autoApprove: true, minImpressions: 15 };
    const stuck = await AutopilotRun.create({ status: 'running', stage: 'sync_gsc', request: body, steps, lease: { owner: 'frozen-invocation', until: new Date(Date.now() - 1000) } });
    expect(await recoverInterruptedRuns([String(stuck._id)])).toBe(1);
    await autopilotIdle();
    const done = await get(String(stuck._id));
    expect(done.status).toBe('completed');
    expect(done.steps.every((s: any) => s.status === 'done')).toBe(true);
    expect(done.continuations).toBe(1);
    expect(done.summary.notes.join(' ')).toMatch(/Continued at .* in a fresh invocation/);
    await request(app).post(api(`/${'a'.repeat(24)}/resume`)).expect(404);
    await request(app).post(api('/nope/resume')).expect(400);
  }, 240_000);

  it('a reader of a run nobody is working on carries it on (no cron needed)', async () => {
    const steps = STEP_NAMES.map((name) => ({ name, label: STEP_LABELS[name], status: 'pending', detail: null, startedAt: null, finishedAt: null }));
    const body = { siteUrl: 'sc-domain:127.0.0.1', days: 90, top: 2, useAi: false, autoApprove: false, minImpressions: 15 };
    const stuck = await AutopilotRun.create({ status: 'queued', stage: 'queued', request: body, steps, lease: null });
    expect((await get(String(stuck._id))).status).toBe('queued');
    await backgroundIdle();
    await autopilotIdle();
    const after = await get(String(stuck._id));
    expect(after.status).toBe('completed');
    expect(after.stage).toBe('awaiting_approval');
  }, 240_000);

  it('hands off before the invocation deadline and finishes in a fresh invocation, repeating nothing', async () => {
    // first invocation: 100 s left, enough for the quick steps but not for drafting (150 s reserve); later ones: unlimited
    let invocation = 0;
    runtimeTest.deadline = () => (invocation++ === 0 ? Date.now() + 100_000 : Number.POSITIVE_INFINITY);
    const sent: string[] = [];
    continuationDeps.send = async (kind, id) => {
      sent.push(`${kind}:${id}`);
      return continueAutopilot(id); // what POST /internal/continue does, in-process
    };
    siteAuditStarts = 0;
    try {
      const id = await start();
      await autopilotIdle();
      const r = await get(id);
      expect(r.status).toBe('completed');
      expect(r.steps.every((s: any) => s.status === 'done')).toBe(true);
      expect(sent).toEqual([`autopilot:${id}`]);
      expect(r.continuations).toBe(1);
      expect(siteAuditStarts).toBe(1); // the audit step ran once, before the hand-off
      // one plan and one draft: the fresh invocation reused what the first one made
      expect(await ImprovementPlan.countDocuments({ siteAuditId: r.siteAuditId })).toBe(1);
      expect(await PageDraftDoc.countDocuments({ planId: r.planId })).toBe(1);
      expect((await AutopilotRun.findById(id).lean())!.lease).toBeNull();
    } finally {
      runtimeTest.deadline = null;
      continuationDeps.send = realSend;
    }
  }, 240_000);

  it('does not claim a run that a live worker holds, so it is never run twice at once', async () => {
    const id = await start({ autoApprove: false, top: 2 });
    const before = await get(id);
    await AutopilotRun.updateOne({ _id: id }, { $set: { status: 'running', lease: { owner: 'live-worker', until: new Date(Date.now() + 60_000) } } });
    expect(await continueAutopilot(id)).toBe(false);
    expect(await recoverInterruptedRuns([id])).toBe(0);
    await request(app).post(api(`/${id}/resume`)).expect(409);
    await autopilotIdle();
    expect((await get(id)).steps).toEqual(before.steps);
    await AutopilotRun.updateOne({ _id: id }, { $set: { status: 'completed', lease: null } });
  }, 240_000);
});
