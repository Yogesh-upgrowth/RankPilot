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

  it('resumes a run interrupted by a restart from its first step, and refuses unknown ids', async () => {
    const steps = STEP_NAMES.map((name) => ({ name, label: STEP_LABELS[name], status: 'pending', detail: null, startedAt: null, finishedAt: null }));
    const body = { siteUrl: 'sc-domain:127.0.0.1', days: 90, top: 5, useAi: false, autoApprove: true, minImpressions: 15 };
    const stuck = await AutopilotRun.create({ status: 'running', stage: 'sync_gsc', request: body, steps });
    expect(await recoverInterruptedRuns()).toBeGreaterThanOrEqual(1);
    expect((await get(String(stuck._id))).stage).toBe('interrupted');
    const done = await resume(String(stuck._id));
    expect(done.status).toBe('completed');
    expect(done.steps.every((s: any) => s.status === 'done')).toBe(true);
    await request(app).post(api(`/${'a'.repeat(24)}/resume`)).expect(404);
    await request(app).post(api('/nope/resume')).expect(400);
  }, 240_000);
});
