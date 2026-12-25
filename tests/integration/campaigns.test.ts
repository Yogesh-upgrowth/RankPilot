import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

/**
 * A campaign end to end: groups and pages from the inventory, Google's top 10 (a fake results service) and the pages
 * behind it (a real local website), drafts made by autopilot and checked, then publishing (GitHub replaced by a fake at
 * the service boundary). MongoDB, audits, plans, drafts, re-audits, change packs and checks are real.
 */
const gh = vi.hoisted(() => ({ calls: [] as any[], next: 7 }));
vi.mock('../../src/modules/github/services/publishService', async (orig) => ({
  ...(await orig<any>()),
  publishHandoff: async (i: any) => {
    gh.calls.push(i);
    const { getHandoff } = await import('../../src/modules/handoff/services/handoffService');
    const pack = (await getHandoff(i.handoffId)).report as any;
    const pages = pack.pages
      .map((p: any) => ({ pageUrl: p.pageUrl, results: p.changes.filter((c: any) => i.types.includes(c.type) && !(i.excludeChangeIds ?? []).includes(c.changeId)).map((c: any) => ({ changeId: c.changeId, status: 'applied', file: 'x', type: c.type })), hunks: [], needsAPerson: [], matchedFile: 'x' }))
      .filter((p: any) => p.results.length);
    if (!pages.length) {
      const { AppError } = await import('../../src/shared/errors');
      throw new AppError(409, 'NOTHING_TO_PUBLISH', 'none');
    }
    const number = gh.next++;
    return { dryRun: false, repo: i.repo, base: 'main', canOpen: true, reason: null, pages, counts: {}, files: [], ai: null, pullRequest: { url: `https://github.com/acme/site/pull/${number}`, number, branch: i.branch, base: 'main', commitSha: 's', files: [] }, overrides: null, titleSuffix: null, note: '' };
  },
}));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { autopilotIdle } from '../../src/modules/autopilot/services/autopilotService';
import { Campaign } from '../../src/modules/campaigns/models';
import { notifyDeps } from '../../src/modules/campaigns/notify';
import { campaignDeps, publishCampaign } from '../../src/modules/campaigns/service';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { HandoffDoc } from '../../src/modules/handoff/models';
import { ImpactDoc } from '../../src/modules/impact-tracker/models';
import { InventoryPage } from '../../src/modules/url-inventory/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { backgroundIdle } from '../../src/shared/runtime/background';
import { startTestSite, type TestSite } from '../test-sites/server';

const app = createApp();
let mongod: MongoMemoryServer;
let site: TestSite;
const SITE = 'sc-domain:camp.test';
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks, refresh: config.research.google.refreshToken, serp: campaignDeps.serp, indexNow: config.discovery.indexNowKey };
const searches: string[] = [];

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async query(_t: string, _s: string, b: { dimensions: string[] }): Promise<GscRow[]> {
    const rows = [
      { url: `${site.baseUrl}/no-meta-description`, clicks: 6, impressions: 900, position: 11.4 },
      { url: `${site.baseUrl}/standard`, clicks: 30, impressions: 400, position: 4.1 },
    ];
    if (b.dimensions.length === 2) return rows.map((r) => ({ keys: [r.url, 'flats in gurgaon'], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: r.position }));
    return rows.map((r) => ({ keys: [r.url], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: r.position }));
  }
}

const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await backgroundIdle();
    await autopilotIdle();
  }
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_campaign_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  (config.audit as any).linkCheckEnabled = false;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  // Google's top 10: two other sites first, then us; the result pages are real pages of the local website
  campaignDeps.serp = () => ({
    name: 'serper',
    cacheable: false,
    costPerRequestUsd: null,
    getSearchResults: async (r: any) => {
      searches.push(r.keyword);
      return {
        keyword: r.keyword, searchEngine: 'google', country: 'IN', language: 'en', location: null, featuredSnippet: null, relatedQuestions: [], relatedSearches: [],
        results: [
          { position: 1, title: 'Standard', url: `${site.baseUrl}/standard`, domain: 'rival-one.test', snippet: null, type: 'organic' },
          { position: 2, title: 'Data', url: `${site.baseUrl}/jsonld`, domain: 'rival-two.test', snippet: null, type: 'organic' },
          { position: 3, title: 'More', url: `${site.baseUrl}/different-ids-classes`, domain: 'www.rival-one.test', snippet: null, type: 'organic' },
          { position: 6, title: 'Us', url: `${site.baseUrl}/no-meta-description`, domain: 'camp.test', snippet: null, type: 'organic' },
        ],
      } as any;
    },
  });
  notifyDeps.grantedScope = async () => 'https://www.googleapis.com/auth/webmasters.readonly';
  config.discovery.indexNowKey = undefined;
  // the inventory: three pages of one URL group, one not yet checked
  await InventoryPage.create([
    { siteUrl: SITE, url: `${site.baseUrl}/no-meta-description`, template: '/*', bucket: 'A', impressions: 900, reason: 'Indexed and shown in search.', action: 'Improve the title.' },
    { siteUrl: SITE, url: `${site.baseUrl}/standard`, template: '/*', bucket: 'A', impressions: 400, reason: 'Indexed and shown in search.', action: 'Improve the title.' },
    { siteUrl: SITE, url: `${site.baseUrl}/mini`, template: '/*', bucket: 'unknown', reason: '', action: '' },
  ]);
  await request(app).post('/api/v1/gsc/sync').send({ siteUrl: SITE, days: 28 }).expect(201);
});
afterAll(async () => {
  await settle();
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  config.research.google.refreshToken = prev.refresh;
  campaignDeps.serp = prev.serp;
  config.discovery.indexNowKey = prev.indexNow;
  await site.close();
  await disconnectMongo();
  await mongod?.stop();
});

describe('campaigns', () => {
  let id = '';

  it('step 1: shows URL groups with what Google has, and their pages best chance first', async () => {
    const cats = (await request(app).get(`/api/v1/campaigns/categories?siteUrl=${encodeURIComponent(SITE)}`).expect(200)).body;
    expect(cats.groups).toEqual([expect.objectContaining({ template: '/*', label: 'Home and top-level pages', total: 3, inGoogle: 2, notInGoogle: 0, unchecked: 1 })]);
    const c = (await request(app).post('/api/v1/campaigns/candidates').send({ siteUrl: SITE, source: 'template', template: '/*' }).expect(200)).body;
    expect(c.total).toBe(3);
    expect(c.counts).toEqual({ in: 2, out: 0, unchecked: 1 });
    // page 2 (position 11.4) first, then the page on page 1, then the page Google shows nothing for
    expect(c.rows.map((r: any) => r.path)).toEqual(['/no-meta-description', '/standard', '/mini']);
    expect(c.rows[0]).toMatchObject({ name: 'No Meta Description', status: 'in', position: 11.4, clicks: 6, impressions: 900 });
    expect(c.rows[2]).toMatchObject({ status: 'unchecked', position: null, clicks: null });
    const p2 = (await request(app).post('/api/v1/campaigns/candidates').send({ siteUrl: SITE, source: 'template', template: '/*', filter: 'p2' }).expect(200)).body;
    expect(p2.rows.map((r: any) => r.path)).toEqual(['/no-meta-description']);
    const gsc = (await request(app).post('/api/v1/campaigns/candidates').send({ siteUrl: SITE, source: 'gsc' }).expect(200)).body;
    expect(gsc.rows.map((r: any) => r.path)).toEqual(['/no-meta-description']);
  });

  it('creates a campaign from a group, leaving out what was unticked', async () => {
    const r = await request(app).post('/api/v1/campaigns').send({ siteUrl: SITE, source: 'template', template: '/*', allExcept: [`${site.baseUrl}/mini`], useAi: false }).expect(201);
    id = r.body.id;
    expect(r.body).toMatchObject({ name: 'Home and top-level pages', pages: 2, stage: 'competitors', step: 2, useAi: false });
    expect(r.body.fixes).toMatchObject({ replace_title: true, developer_task: false });
    const list = (await request(app).get('/api/v1/campaigns').expect(200)).body.campaigns;
    expect(list).toEqual([expect.objectContaining({ id, pages: 2, line: 'Step 2 of 5: check who ranks #1' })]);
  });

  it('step 2: checks Google’s top 10 for each page’s main search and compares the best pages with ours', async () => {
    const r = (await request(app).post(`/api/v1/campaigns/${id}/competitors`).expect(200)).body;
    const comp = r.competitors;
    expect(searches).toEqual(['flats in gurgaon', 'flats in gurgaon']);
    expect(comp.searches[0]).toMatchObject({ page: `${site.baseUrl}/no-meta-description`, query: 'flats in gurgaon', queryFrom: 'search_console', ourPosition: 11.4, ourPositionFrom: 'search_console' });
    expect(comp.share[0]).toMatchObject({ domain: 'rival-one.test', top3: 2, top10: 2, ours: false });
    expect(comp.share.find((s: any) => s.domain === 'camp.test')).toMatchObject({ top3: 0, top10: 2, ours: true });
    // our page and two competitor pages (rival-one's second result is the same site) were read
    expect(comp.read.filter((x: any) => x.ok)).toHaveLength(3);
    expect(comp.example.us).toMatchObject({ url: `${site.baseUrl}/no-meta-description` });
    const table = comp.ideas.find((i: any) => i.id === 'table');
    expect(table).toMatchObject({ changeType: 'add_table', us: 'no' });
    expect(table.have.find((h: any) => h.url.endsWith('/standard')).has).toBe('yes');
    expect(comp.gap).toMatchObject({ total: 0 });
  });

  it('step 3: switches kinds of change and ideas on and off', async () => {
    const r = (await request(app).patch(`/api/v1/campaigns/${id}`).send({ fixes: { rewrite_text: false, bogus: true }, ideas: { table: false }, stage: 'fixes' }).expect(200)).body;
    expect(r.fixes.rewrite_text).toBe(false);
    expect(r.fixes.bogus).toBeUndefined();
    expect(r.competitors.ideas.find((i: any) => i.id === 'table').on).toBe(false);
    expect(r.stage).toBe('fixes');
  });

  it('step 4: drafts the chosen pages in batches, checks them, and waits for the review', async () => {
    const started = (await request(app).post(`/api/v1/campaigns/${id}/drafts`).expect(200)).body;
    expect(started.stage).toBe('drafting');
    expect(started.batches).toHaveLength(1);
    await settle();
    const c = (await request(app).get(`/api/v1/campaigns/${id}`).expect(200)).body;
    expect(c.stage).toBe('review');
    expect(c.batches[0]).toMatchObject({ pages: 2, status: 'done' });
    expect(c.batches[0].handoffId).toMatch(/^[a-f\d]{24}$/);
    // the run worked on exactly the chosen pages and accepted only the switched-on kinds
    const doc = await Campaign.findById(id).lean();
    const { AutopilotRun } = await import('../../src/modules/autopilot/models');
    const run: any = await AutopilotRun.findById((doc as any).batches[0].runId).lean();
    expect(run.request.urls).toEqual([`${site.baseUrl}/no-meta-description`, `${site.baseUrl}/standard`]);
    expect(run.request.changeTypes).not.toContain('rewrite_text');
    const review = (await request(app).get(`/api/v1/campaigns/${id}/review`).expect(200)).body;
    expect(review.counts.pages).toBeGreaterThan(0);
    expect(review.pages.flatMap((p: any) => p.changes).every((x: any) => ['ready', 'waits', 'held', 'off', 'worse'].includes(x.status))).toBe(true);
    // pages and changes can no longer be edited
    await request(app).patch(`/api/v1/campaigns/${id}`).send({ fixes: { replace_title: false } }).expect(409);
  });

  it('home: Search Console totals against the period before, what Google has, and the campaigns', async () => {
    const h = (await request(app).get(`/api/v1/campaigns/home?siteUrl=${encodeURIComponent(SITE)}`).expect(200)).body;
    expect(h.kpis).toMatchObject({ clicks: 36, impressions: 1300, pages: 2 });
    expect(h.coverage).toMatchObject({ total: 3, inGoogle: 2, notInGoogle: 0, unchecked: 1 });
    expect(h.campaigns).toEqual([expect.objectContaining({ id, line: 'Step 4 of 5: check drafts' })]);
    expect(typeof h.approvalsPending).toBe('number');
  });

  it('step 5: publishing needs a GitHub sign-in', async () => {
    const r = await request(app).post(`/api/v1/campaigns/${id}/publish`).send({ installationId: 1, repo: 'acme/site' });
    expect([401, 503]).toContain(r.status); // 503 here: no GitHub app is set up in the tests
    expect(gh.calls).toHaveLength(0);
  });

  it('step 5: adds the changes to the site’s open pull request, and leaves everything else for after the merge', async () => {
    const r = await publishCampaign(id, { installationId: 1, repo: 'acme/site', userId: 'u1', readBy: 'alice', submit: { indexnow: false } });
    expect(gh.calls).toHaveLength(1);
    expect(gh.calls[0].branch).toBeUndefined(); // no branch of its own: it joins the one open pull request
    expect(gh.calls[0]).toMatchObject({ readBy: 'alice', source: { kind: 'campaign', id, skip: ['indexnow'] } });
    expect(gh.calls[0].types).not.toContain('rewrite_text');
    expect(r.stage).toBe('published');
    const steps = Object.fromEntries((r.published as any).steps.map((s: any) => [s.id, s]));
    expect(steps.github.status).toBe('done');
    // nothing is live yet, so nobody is told and nothing is measured before the merge
    for (const s of ['sitemap', 'inspect', 'track']) expect(steps[s].status).toBe('waiting');
    expect(steps.indexnow).toMatchObject({ status: 'skipped', detail: 'Switched off.' });
    expect(await ImpactDoc.countDocuments({})).toBe(0);
    const pack = (await HandoffDoc.findById(gh.calls[0].handoffId).lean())!.report as any;
    const mine = pack.pages.flatMap((p: any) => p.changes).filter((x: any) => x.note);
    expect(mine.length).toBeGreaterThan(0);
    for (const x of mine) expect(x).toMatchObject({ decision: 'ready', note: expect.stringMatching(/^In pull request #7, waiting for a person to merge it/) });
    // publishing again does not open a second pull request for the same batch
    await publishCampaign(id, { installationId: 1, repo: 'acme/site', userId: 'u1' });
    expect(gh.calls).toHaveLength(1);
  });
});
