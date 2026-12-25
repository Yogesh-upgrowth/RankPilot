import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

/**
 * The closed loop end to end, with GitHub replaced by an in-memory fake at the service boundary (pull requests, checks,
 * merges). Everything else is real: MongoDB, a local website, autopilot, the change pack and impact tracking.
 */
const DATA = 'src/lib/rankpilot/pages/';
const FILE = `${DATA}changed-page.json`;
const gh = vi.hoisted(() => ({
  prs: new Map<number, any>(),
  checks: { statuses: [{ context: 'Vercel', state: 'success' }], checkRuns: [] as any[], statusesForbidden: false, checksForbidden: false },
  next: 41,
  merged: [] as number[],
  publishCalls: [] as any[],
  revertCalls: [] as any[],
}));

vi.mock('../../src/modules/github/services/repoService', async (orig) => ({ ...(await orig<any>()), listRepos: async () => [{ fullName: 'acme/site', defaultBranch: 'main', private: true }] }));

vi.mock('../../src/modules/github/services/publishService', async (orig) => ({
  ...(await orig<any>()),
  publishHandoff: async (i: any) => {
    gh.publishCalls.push(i);
    const { getHandoff } = await import('../../src/modules/handoff/services/handoffService');
    const { pathKey } = await import('../../src/modules/github/editor/overrides');
    const pack = (await getHandoff(i.handoffId)).report as any;
    const page = pack.pages.find((p: any) => p.changes.length);
    if (!page) {
      const { AppError } = await import('../../src/shared/errors');
      throw new AppError(409, 'NOTHING_TO_PUBLISH', 'none');
    }
    const number = gh.next++;
    gh.prs.set(number, { number, url: `https://github.com/acme/site/pull/${number}`, state: 'open', merged: false, mergedAt: null, mergeCommitSha: null, headSha: `sha-${number}`, headRef: i.branch, baseRef: 'main', mergeable: true, mergeableState: 'clean', files: [FILE] });
    const change = page.changes[0];
    const key = pathKey(page.pageUrl);
    return {
      dryRun: false, repo: 'acme/site', base: 'main', canOpen: true, reason: null,
      pages: [{ pageUrl: page.pageUrl, matchedFile: 'src/app/[slug]/page.tsx', results: [{ changeId: change.changeId, status: 'applied', file: 'src/app/[slug]/page.tsx', type: 'replace_title' }], hunks: [], needsAPerson: [] }],
      counts: { pages: 1, changes: 1, applied: 1, notApplied: 0 }, files: [FILE], ai: null,
      pullRequest: { url: `https://github.com/acme/site/pull/${number}`, number, branch: i.branch, base: 'main', commitSha: `sha-${number}`, files: [FILE] },
      overrides: { path: DATA, before: { [key]: null }, after: { [key]: { title: 'A better title' } } },
      note: '',
    };
  },
}));

vi.mock('../../src/modules/github/services/prService', async (orig) => ({
  ...(await orig<any>()),
  findPullRequestByBranch: async (_i: number, _r: string, branch: string) => {
    const pr = [...gh.prs.values()].find((p) => p.headRef === branch);
    return pr ? { number: pr.number, url: pr.url } : null;
  },
  getPullRequest: async (_i: number, _r: string, n: number) => ({ ...gh.prs.get(n) }),
  getCommitChecks: async () => gh.checks,
  mergePullRequest: async (_i: number, _r: string, n: number, sha: string) => {
    const pr = gh.prs.get(n);
    if (pr.headSha !== sha) return { merged: false, sha: null, message: 'head moved' };
    Object.assign(pr, { merged: true, state: 'closed', mergedAt: new Date().toISOString(), mergeCommitSha: `m-${n}` });
    gh.merged.push(n);
    return { merged: true, sha: `m-${n}`, message: 'merged' };
  },
  revertOverrides: async (i: any) => {
    gh.revertCalls.push(i);
    const number = gh.next++;
    gh.prs.set(number, { number, url: `https://github.com/acme/site/pull/${number}`, state: 'open', merged: false, mergedAt: null, mergeCommitSha: null, headSha: `sha-${number}`, headRef: i.branch, baseRef: i.base, mergeable: true, mergeableState: 'clean', files: [FILE] });
    return { reverted: Object.keys(i.restore), skipped: [], pullRequest: { url: `https://github.com/acme/site/pull/${number}`, number, branch: i.branch, base: i.base, commitSha: `sha-${number}`, files: [FILE] } };
  },
}));

// the preview deployment of every pull request shows the change (preview failures are covered in approvals.test.ts)
vi.mock('../../src/modules/github/services/previewService', async (orig) => ({
  ...(await orig<any>()),
  findPreview: async () => ({ state: 'ready', url: 'https://site-git-x.vercel.app', environment: 'Preview' }),
  verifyPreview: async () => ({ status: 'passed', url: 'https://site-git-x.vercel.app', pages: [], note: 'All changed pages show the new title and description on the preview.' }),
}));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { autopilotIdle } from '../../src/modules/autopilot/services/autopilotService';
import { HandoffDoc } from '../../src/modules/handoff/models';
import { ImpactDoc } from '../../src/modules/impact-tracker/models';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { SeoLoopCycle } from '../../src/modules/seo-loop/models';
import { loopDeps } from '../../src/modules/seo-loop/services/loopService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { backgroundIdle } from '../../src/shared/runtime/background';
import { startTestSite, type TestSite } from '../test-sites/server';

const app = createApp();
let mongod: MongoMemoryServer;
let site: TestSite;
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks, refresh: config.research.google.refreshToken, cron: config.auth.cronSecret };
let afterWindowWorse = false;
const today = new Date().toISOString().slice(0, 10);

/** Clicks fall in any window that starts today or later (the "after" window) once afterWindowWorse is set. */
class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async query(_t: string, _s: string, b: { startDate: string; dimensions: string[] }): Promise<GscRow[]> {
    const worse = afterWindowWorse && b.startDate >= today;
    const rows = [
      { url: `${site.baseUrl}/no-meta-description`, clicks: worse ? 5 : 40, impressions: 900, position: 3.2 },
      { url: `${site.baseUrl}/standard`, clicks: worse ? 2 : 12, impressions: 400, position: 4.1 },
    ];
    if (b.dimensions.length === 2) return rows.map((r) => ({ keys: [r.url, 'flats in gurgaon'], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: r.position }));
    return rows.map((r) => ({ keys: [r.url], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: r.position }));
  }
}

/** Waits until every background job (autopilot runs, audits, loop steps) has finished. */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await backgroundIdle();
    await autopilotIdle();
  }
};
const loopsBody = async () => (await request(app).get('/api/v1/loops').expect(200)).body.loops as any[];

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_loop_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  (config.audit as any).linkCheckEnabled = false;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  Object.assign(loopDeps, { checkPollMs: 10, pollsPerInvocation: 3 });
});
afterAll(async () => {
  await settle();
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  config.research.google.refreshToken = prev.refresh;
  config.auth.cronSecret = prev.cron;
  await site.close();
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  afterWindowWorse = false;
});

describe('closed loop', () => {
  let cycleId = '';

  it('runs a cycle by itself: autopilot, change pack, one pull request, guarded auto-merge, impact tracking from the merge', async () => {
    const saved = await request(app).put('/api/v1/loops').send({ siteUrl: 'sc-domain:loop-one.test', github: { installationId: 1, repo: 'acme/site' }, autoMerge: true, autoRevert: true, autopilot: { top: 2 } }).expect(200);
    expect(saved.body).toMatchObject({ enabled: true, cadenceDays: 7, github: { repo: 'acme/site', base: 'main' }, autoMerge: true });
    await settle(); // saving a new loop starts its first cycle
    const [loop] = await loopsBody();
    const c = loop.cycles[0];
    cycleId = c.id;
    expect(c.error).toBeNull();
    expect(c.status).toBe('active');
    expect(c.stage).toBe('measure');
    expect(gh.publishCalls).toHaveLength(1);
    expect(gh.publishCalls[0]).toMatchObject({ types: ['replace_title', 'replace_meta_description'], dryRun: false, repo: 'acme/site' });
    expect(gh.publishCalls[0].branch).toMatch(/^rankpilot\/seo-loop-[a-f\d]{8}$/);
    // every change and page of the pack was checked before publishing; a change that failed a check was left out
    const checks = (await request(app).get(`/api/v1/checks?handoffId=${c.handoffId}&limit=200`).expect(200)).body;
    const changeChecks = checks.items.filter((x: any) => x.subjectType === 'change');
    expect(new Set(changeChecks.map((x: any) => x.context.changeId)).size).toBeGreaterThan(0);
    expect(checks.items.some((x: any) => x.subjectType === 'page' && x.checkId === 'page.real_content' && x.status === 'pass')).toBe(true);
    const failedTitles = new Set(changeChecks.filter((x: any) => x.status === 'fail' && ['replace_title', 'replace_meta_description'].includes(x.context.type)).map((x: any) => x.context.changeId));
    expect(gh.publishCalls[0].excludeChangeIds).toEqual(expect.arrayContaining([...failedTitles]));
    expect(gh.merged).toEqual([c.pullRequest.number]);
    expect(c.pullRequest.mergedAt).toBeTruthy();
    expect(c.impactId && c.measureAfter).toBeTruthy();
    expect(c.stages.map((s: any) => s.state)).toEqual(['done', 'done', 'done', 'done', 'done', 'current', 'pending']);
    // the merged change is recorded as published in the change pack, and tracking started from the merge date
    const pack = (await HandoffDoc.findById(c.handoffId).lean())!.report as any;
    const published = pack.pages.flatMap((p: any) => p.changes).filter((x: any) => x.decision === 'published');
    expect(published.map((x: any) => x.changeId)).toEqual(c.applied.map((a: any) => a.changeId));
    expect((await ImpactDoc.findById(c.impactId).lean())!.publishedAt).toBe(today);
    // the next cycle is a week away
    expect(new Date(loop.nextRunAt).getTime() - Date.now()).toBeGreaterThan(6 * 86_400_000);
  }, 240_000);

  it('measures in Search Console 4 weeks later and reverts the page that got worse, through the same guarded merge', async () => {
    await settle(); // no background catch-up may hold the cycle while it is nudged below
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const c = await SeoLoopCycle.findById(cycleId).lean();
    await ImpactDoc.updateOne({ _id: c!.impactId }, { $set: { measureAfter: yesterday } });
    await SeoLoopCycle.updateOne({ _id: cycleId }, { $set: { measureAfter: yesterday, nextCheckAt: new Date(0) } });
    afterWindowWorse = true;
    const r = await request(app).post(`/api/v1/loops/cycles/${cycleId}/advance`).send({}).expect(200);
    const cy = r.body.cycle;
    expect(cy.status).toBe('completed');
    expect(cy.verdicts.map((v: any) => v.verdict)).toEqual(['worse']);
    expect(cy.outcome).toMatch(/Reverted the change on 1 page/);
    expect(gh.revertCalls).toHaveLength(1);
    const [key] = Object.keys(gh.revertCalls[0].restore);
    expect(gh.revertCalls[0].restore[key!]).toBeNull(); // the page had no override before: the entry is removed
    expect(gh.revertCalls[0].expected[key!]).toEqual({ title: 'A better title' });
    expect(gh.merged).toHaveLength(2);
    expect(cy.revert.pullRequest.number).toBe(gh.merged[1]);
  }, 120_000);

  it('without auto-merge, waits for a person, refuses a second cycle meanwhile, and carries on once merged', async () => {
    const saved = await request(app).put('/api/v1/loops').send({ siteUrl: 'sc-domain:loop-two.test', github: { installationId: 1, repo: 'acme/site' }, autoMerge: false, autopilot: { top: 2 } }).expect(200);
    await settle();
    const loop = (await loopsBody()).find((l) => l.id === saved.body.id);
    const c = loop.cycles[0];
    expect(c.stage).toBe('merge');
    expect(c.log.map((x: any) => x.text).join(' ')).toMatch(/Waiting for a person to review and merge/);
    expect(new Date(c.nextCheckAt).getTime() - Date.now()).toBeGreaterThan(20 * 3_600_000);
    const busy = await request(app).post(`/api/v1/loops/${loop.id}/run`).send({}).expect(409);
    expect(busy.body.error.code).toBe('LOOP_BUSY');
    // a person merges the pull request on GitHub
    Object.assign(gh.prs.get(c.pullRequest.number), { merged: true, state: 'closed', mergedAt: new Date().toISOString() });
    const after = (await request(app).post(`/api/v1/loops/cycles/${c.id}/advance`).send({}).expect(200)).body.cycle;
    expect(after.stage).toBe('measure');
    expect(after.impactId).toBeTruthy();
    expect(gh.merged).not.toContain(c.pullRequest.number); // RankPilot did not merge it itself
  }, 240_000);

  it('stops following a closed pull request and records its changes as skipped', async () => {
    const saved = await request(app).put('/api/v1/loops').send({ siteUrl: 'sc-domain:loop-three.test', github: { installationId: 1, repo: 'acme/site' }, autoMerge: false, autopilot: { top: 2 } }).expect(200);
    await settle();
    const c = (await loopsBody()).find((l) => l.id === saved.body.id).cycles[0];
    Object.assign(gh.prs.get(c.pullRequest.number), { state: 'closed' });
    const after = (await request(app).post(`/api/v1/loops/cycles/${c.id}/advance`).send({}).expect(200)).body.cycle;
    expect(after.status).toBe('completed');
    expect(after.outcome).toMatch(/closed without merging/);
    const pack = (await HandoffDoc.findById(c.handoffId).lean())!.report as any;
    expect(pack.pages.flatMap((p: any) => p.changes).filter((x: any) => x.decision === 'skipped').length).toBeGreaterThan(0);
  }, 240_000);

  it('runs housekeeping from the cron endpoint with the CRON_SECRET, and refuses anyone else once access is locked', async () => {
    const keys = config.auth.apiKeys;
    config.auth.cronSecret = 'cron-secret';
    config.auth.apiKeys = ['admin-key']; // locked, as in production (on a developer machine with nothing set, the API is open)
    try {
      await request(app).get('/api/v1/cron/tick').set('authorization', 'Bearer wrong').expect(401);
      await request(app).get('/api/v1/cron/tick').expect(401);
      const r = await request(app).get('/api/v1/cron/tick').set('authorization', 'Bearer cron-secret').expect(200);
      expect(r.body).toMatchObject({ source: 'cron', errors: [] });
      expect(r.body.recovered).toEqual(expect.objectContaining({ audits: expect.any(Number), runs: expect.any(Number) }));
      // an admin may run a tick by hand
      expect((await request(app).post('/api/v1/cron/tick').set('x-api-key', 'admin-key')).body.source).toBe('manual');
    } finally {
      config.auth.apiKeys = keys;
    }
  }, 120_000);
});
