import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

/**
 * A person approves text with a price before the loop may publish it: the change waits in the inbox, approving needs an
 * explicit confirmation, and the approved words go out in their own cycle (pull request, preview check, guarded merge,
 * impact tracking). GitHub and the preview are fakes at the service boundary; MongoDB and the loop are real.
 */
const DATA = 'lib/rankpilot/overrides.json';
const gh = vi.hoisted(() => ({ prs: new Map<number, any>(), next: 101, merged: [] as number[], publishCalls: [] as any[], preview: 'passed' as 'passed' | 'failed' }));

vi.mock('../../src/modules/github/services/repoService', async (orig) => ({ ...(await orig<any>()), listRepos: async () => [{ fullName: 'acme/site', defaultBranch: 'main', private: true }] }));
vi.mock('../../src/modules/github/services/publishService', async (orig) => ({
  ...(await orig<any>()),
  publishHandoff: async (i: any) => {
    gh.publishCalls.push(i);
    const { getHandoff } = await import('../../src/modules/handoff/services/handoffService');
    const { pathKey } = await import('../../src/modules/github/editor/overrides');
    const pack = (await getHandoff(i.handoffId)).report as any;
    const pages = pack.pages.map((p: any) => ({ p, changes: p.changes.filter((c: any) => (!i.onlyChangeIds || i.onlyChangeIds.includes(c.changeId)) && !(i.excludeChangeIds ?? []).includes(c.changeId) && c.decision !== 'published') })).filter((x: any) => x.changes.length);
    if (!pages.length) {
      const { AppError } = await import('../../src/shared/errors');
      throw new AppError(409, 'NOTHING_TO_PUBLISH', 'none');
    }
    const number = gh.next++;
    gh.prs.set(number, { number, url: `https://github.com/acme/site/pull/${number}`, state: 'open', merged: false, mergedAt: null, mergeCommitSha: null, headSha: `sha-${number}`, headRef: i.branch, baseRef: 'main', mergeable: true, mergeableState: 'clean', files: [DATA] });
    const after: Record<string, any> = {};
    for (const x of pages) after[pathKey(x.p.pageUrl)] = Object.fromEntries(x.changes.map((c: any) => [c.type === 'replace_title' ? 'titleAbsolute' : 'description', c.after]));
    return {
      dryRun: false, repo: 'acme/site', base: 'main', canOpen: true, reason: null,
      pages: pages.map((x: any) => ({ pageUrl: x.p.pageUrl, matchedFile: 'app/page.tsx', results: x.changes.map((c: any) => ({ changeId: c.changeId, status: 'applied', file: DATA, type: c.type })), hunks: [], needsAPerson: [] })),
      counts: { pages: pages.length, changes: 1, applied: 1, notApplied: 0 }, files: [DATA], ai: null,
      pullRequest: { url: `https://github.com/acme/site/pull/${number}`, number, branch: i.branch, base: 'main', commitSha: `sha-${number}`, files: [DATA] },
      overrides: { path: DATA, before: Object.fromEntries(Object.keys(after).map((k) => [k, null])), after }, titleSuffix: null, note: '',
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
  getCommitChecks: async () => ({ statuses: [{ context: 'Vercel', state: 'success' }], checkRuns: [], statusesForbidden: false, checksForbidden: false }),
  mergePullRequest: async (_i: number, _r: string, n: number) => {
    Object.assign(gh.prs.get(n), { merged: true, state: 'closed', mergedAt: new Date().toISOString(), mergeCommitSha: `m-${n}` });
    gh.merged.push(n);
    return { merged: true, sha: `m-${n}`, message: 'merged' };
  },
}));
vi.mock('../../src/modules/github/services/previewService', async (orig) => ({
  ...(await orig<any>()),
  findPreview: async () => ({ state: 'ready', url: 'https://site-git-x.vercel.app', environment: 'Preview' }),
  verifyPreview: async () => (gh.preview === 'passed' ? { status: 'passed', url: 'https://site-git-x.vercel.app', pages: [], note: 'All changed pages show the new title.' } : { status: 'failed', url: 'https://site-git-x.vercel.app', pages: [], note: '1 of 1 page did not show the change: /x: The title is "Old".' }),
}));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { Approval } from '../../src/modules/approvals/models';
import { holdSensitiveChanges } from '../../src/modules/approvals/services/approvalService';
import { HandoffDoc } from '../../src/modules/handoff/models';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { SeoLoop, SeoLoopCycle } from '../../src/modules/seo-loop/models';
import { loopDeps } from '../../src/modules/seo-loop/services/loopService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { backgroundIdle } from '../../src/shared/runtime/background';

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async query(): Promise<GscRow[]> {
    return [{ keys: ['https://www.homzrealtor.com/buy-property/gurgaon/sector-65'], clicks: 10, impressions: 500, ctr: 0.02, position: 6 }];
  }
}

const app = createApp();
let mongod: MongoMemoryServer;
const SITE = 'sc-domain:approvals.test';
const PAGE = 'https://www.homzrealtor.com/buy-property/gurgaon/sector-65';
const prev = { refresh: config.research.google.refreshToken };

const change = (changeId: string, type: string, before: string, after: string) => ({ changeId, recommendationId: 'REC-001', type, before, after, target: null, placement: null, verdict: { outcome: 'improved', status: 'verified', explanation: 'ok', doNotPublish: false }, instructions: '', html: null, decision: 'pending', note: null, decidedAt: null, origin: 'ai', basis: 'page text' });

async function handoff(changes: any[]) {
  const pack = { schemaVersion: '1.0', engineVersion: '1.0.0', reaudit: { id: 'r', draftId: 'd', planId: 'p', url: PAGE }, onlyVerified: false, pages: [{ pageUrl: PAGE, scores: { before: null, after: null }, recommendations: [], changes, needsAPerson: [], stillNeedsWork: [] }], summary: {}, notes: [] };
  return String((await HandoffDoc.create({ reauditId: 'r', draftId: 'd', planId: 'p', url: PAGE, engineVersion: '1.0.0', report: pack })).id);
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_approvals_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  Object.assign(loopDeps, { checkPollMs: 10, pollsPerInvocation: 2 });
});
afterAll(async () => {
  await backgroundIdle();
  config.research.google.refreshToken = prev.refresh;
  await disconnectMongo();
  await mongod?.stop();
});

describe('approval inbox', () => {
  let loopId = '';
  let handoffId = '';

  it('holds a title with a price for a person, and lets the plain description through', async () => {
    loopId = String((await SeoLoop.create({ siteUrl: SITE, enabled: false, github: { installationId: 1, repo: 'acme/site', base: 'main' }, autoMerge: true })).id);
    handoffId = await handoff([change('CHG-001', 'replace_title', 'Flats in Sector 65 | HomzRealtor', 'Flats in Sector 65 from ₹1.2 Cr | HomzRealtor'), change('CHG-002', 'replace_meta_description', 'Old.', 'Browse the verified listings in Sector 65, Gurgaon, with photos and asking prices.')]);
    const hold = await holdSensitiveChanges(handoffId, { loopId, cycleId: null, siteUrl: SITE, types: ['replace_title', 'replace_meta_description'] });
    expect(hold).toEqual({ held: ['CHG-001'], approved: [] });
    // asking again does not reopen or duplicate it
    expect(await holdSensitiveChanges(handoffId, { loopId, cycleId: null, siteUrl: SITE, types: ['replace_title'] })).toEqual({ held: ['CHG-001'], approved: [] });
    const r = await request(app).get('/api/v1/approvals').expect(200);
    expect(r.body.pending).toBe(1);
    const a = r.body.approvals[0];
    expect(a).toMatchObject({ status: 'pending', changeId: 'CHG-001', origin: 'ai', marked: 'Flats in Sector 65 from [[price: ₹1.2 Cr]] | HomzRealtor' });
    expect(a.reasons.join(' ')).toMatch(/price/);
    expect(a.grounding[0]).toMatchObject({ status: 'not_found' });
  });

  it('refuses an approval without the confirmation, then publishes the approved words in their own cycle', async () => {
    const a = (await request(app).get('/api/v1/approvals').expect(200)).body.approvals[0];
    await request(app).post(`/api/v1/approvals/${a.id}/decision`).send({ decision: 'approved' }).expect(422);
    await request(app).post(`/api/v1/approvals/${a.id}/decision`).send({ decision: 'approved', confirmChecked: true, note: 'Checked the listing feed' }).expect(200);
    await request(app).post(`/api/v1/approvals/${a.id}/decision`).send({ decision: 'rejected' }).expect(409);
    const c = (await SeoLoopCycle.findOne({ loopId, kind: 'approved' }).lean())!;
    expect(c).toMatchObject({ stage: 'publish', handoffId, changeIds: ['CHG-001'] });
    const r = await request(app).post(`/api/v1/loops/cycles/${c._id}/advance`).send({}).expect(200);
    const cy = r.body.cycle;
    expect(cy.kind).toBe('approved');
    expect(gh.publishCalls.at(-1)).toMatchObject({ onlyChangeIds: ['CHG-001'] });
    expect(gh.merged).toHaveLength(1);
    expect(cy.stage).toBe('measure');
    expect(cy.preview).toMatchObject({ status: 'passed' });
    expect(cy.applied.map((x: any) => x.changeId)).toEqual(['CHG-001']);
    expect((await Approval.findOne({ changeId: 'CHG-001' }).lean())!.publishCycleId).toBe(String(c._id));
  });

  it('does not merge when the preview does not show the change', async () => {
    gh.preview = 'failed';
    const h2 = await handoff([change('CHG-009', 'replace_title', 'Plots | HomzRealtor', 'Plots 2 km from Dwarka Expressway | HomzRealtor')]);
    await holdSensitiveChanges(h2, { loopId, cycleId: null, siteUrl: SITE, types: ['replace_title'] });
    const a = (await request(app).get('/api/v1/approvals').expect(200)).body.approvals.find((x: any) => x.changeId === 'CHG-009');
    expect(a.claims.map((x: any) => x.kind)).toEqual(['distance']);
    await request(app).post(`/api/v1/approvals/${a.id}/decision`).send({ decision: 'approved', confirmChecked: true }).expect(200);
    const c = (await SeoLoopCycle.findOne({ loopId, kind: 'approved', handoffId: h2 }).lean())!;
    const cy = (await request(app).post(`/api/v1/loops/cycles/${c._id}/advance`).send({}).expect(200)).body.cycle;
    expect(cy.stage).toBe('merge');
    expect(gh.merged).toHaveLength(1); // still only the first one
    expect(cy.preview).toMatchObject({ status: 'failed' });
    expect(cy.log.at(-1).text).toMatch(/preview does not show the change/);
  });

  it('marks a rejected change skipped in its change pack', async () => {
    const h3 = await handoff([change('CHG-020', 'replace_meta_description', 'Old.', 'Assured returns of 8% a year on these flats.')]);
    await holdSensitiveChanges(h3, { loopId, cycleId: null, siteUrl: SITE, types: ['replace_meta_description'] });
    const a = (await request(app).get('/api/v1/approvals').expect(200)).body.approvals.find((x: any) => x.changeId === 'CHG-020');
    expect(a.claims.map((x: any) => x.kind)).toEqual(['returns']);
    await request(app).post(`/api/v1/approvals/${a.id}/decision`).send({ decision: 'rejected', note: 'No returns claims on this site' }).expect(200);
    const pack = (await HandoffDoc.findById(h3).lean())!.report as any;
    expect(pack.pages[0].changes[0]).toMatchObject({ decision: 'skipped' });
    expect(await SeoLoopCycle.countDocuments({ handoffId: h3 })).toBe(0);
  });
});
