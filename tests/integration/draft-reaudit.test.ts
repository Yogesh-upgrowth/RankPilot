import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { reauditDeps } from '../../src/modules/draft-reauditor/services/reauditService';
import { PageDraftDoc } from '../../src/modules/page-draft-generator/models';
import { setChangeStatus, setChangeStatuses } from '../../src/modules/page-draft-generator/services/draftService';
import { OutOfTime, withDeadline } from '../../src/shared/runtime/background';
import { createReaudit } from '../../src/modules/draft-reauditor/services/reauditService';
import { ImprovementPlan } from '../../src/modules/seo-improvement-strategist/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { startTestSite, type TestSite } from '../test-sites/server';

const app = createApp();
const api = (p = '') => `/api/v1/draft-audits${p}`;
let mongod: MongoMemoryServer;
let site: TestSite;
const realScrape = reauditDeps.scrape;
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks };
const DESC = 'Search engine optimization basics: how crawlers read a page, why titles and descriptions matter, and how to fix common technical problems.';

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_reaudit_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  (config.audit as any).linkCheckEnabled = false;
});
afterAll(async () => {
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  await site.close();
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  config.auth.apiKeys = [];
  reauditDeps.scrape = realScrape;
});

const change = (o: Record<string, unknown>) => ({ pageUrl: '', target: null, before: null, placement: null, origin: 'deterministic', basis: 'x', placeholders: [], confidence: 0.8, status: 'accepted', ...o });

async function seed(changes: (pageUrl: string) => Record<string, unknown>[]) {
  const pageUrl = `${site.baseUrl}/no-meta-description`;
  const plan = await ImprovementPlan.create({
    mode: 'page', auditId: 'a'.repeat(24), url: pageUrl, engineVersion: 't',
    report: {
      recommendations: [
        { id: 'REC-001', title: 'Add a meta description', pageUrl, evidence: { sourceRuleIds: ['ONP-005'] } },
        { id: 'REC-002', title: 'Fix the redirect rule', pageUrl, evidence: { sourceRuleIds: [] } },
        { id: 'REC-003', title: 'Rename a heading', pageUrl, evidence: { sourceRuleIds: [] } },
      ],
    },
  });
  const draft = await PageDraftDoc.create({
    planId: String(plan._id), url: pageUrl, engineVersion: 't',
    report: { pages: [{ pageUrl, title: null, preview: '', changes: changes(pageUrl).map((c) => change({ ...c, pageUrl })) }], notDrafted: [{ recommendationId: 'REC-009', pageUrl, title: 'Alt text', reason: 'Needs a person' }] },
  });
  return { planId: String(plan._id), draftId: String(draft._id), pageUrl };
}

const GOOD = (url: string) => [
  { id: 'CHG-001', recommendationId: 'REC-001', type: 'replace_meta_description', after: DESC },
  { id: 'CHG-002', recommendationId: 'REC-002', type: 'developer_task', after: 'Fix it in the server config' },
  { id: 'CHG-003', recommendationId: 'REC-003', type: 'rename_heading', before: 'Heading That Is Not There', after: 'Better heading' },
  { id: 'CHG-004', recommendationId: 'REC-001', type: 'replace_title', before: 'x', after: `Title ${url.length}`, status: 'proposed' },
];

describe('POST /draft-audits', () => {
  it('re-audits the accepted changes from the page itself and judges each recommendation by the audit rules', async () => {
    const { draftId, planId } = await seed(GOOD);
    const planBefore = JSON.stringify(await ImprovementPlan.findById(planId).lean());
    const draftBefore = JSON.stringify(await PageDraftDoc.findById(draftId).lean());
    const res = await request(app).post(api()).send({ draftId });
    expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(201);
    const page = res.body.report.pages[0];
    expect(page.status).toBe('completed');
    // the meta description rule failed before (no description) and passes now
    expect(page.improved.map((r: any) => r.ruleId)).toContain('ONP-005');
    expect(page.regressed).toEqual([]);
    expect(page.before.seo).not.toBeNull();
    expect(page.after.seo).toBeGreaterThanOrEqual(page.before.seo);
    const v = (id: string) => page.verdicts.find((x: any) => x.recommendationId === id);
    expect(v('REC-001')).toMatchObject({ outcome: 'improved', changeIds: ['CHG-001'] });
    expect(v('REC-002').outcome).toBe('not_applied');
    expect(v('REC-003').outcome).toBe('not_applied');
    expect(v('REC-003').explanation).toMatch(/not found/);
    // proposed changes are left out by default
    expect(page.applied.map((a: any) => a.changeId)).toEqual(['CHG-001', 'CHG-002', 'CHG-003']);
    // what still needs work includes the unapplied changes, the undrafted item and the unmeasured editorial checks
    const kinds = page.stillNeedsWork.map((i: any) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(['change_not_applied', 'not_drafted', 'not_measured']));
    expect(res.body.report.summary).toMatchObject({ changesApplied: 1, changesNotApplied: 2 });
    // nothing upstream was touched, and recommendation statuses were not moved
    expect(JSON.stringify(await ImprovementPlan.findById(planId).lean())).toBe(planBefore);
    expect(JSON.stringify(await PageDraftDoc.findById(draftId).lean())).toBe(draftBefore);
  }, 60_000);

  it('includes proposed changes only when asked', async () => {
    const { draftId } = await seed(GOOD);
    const res = await request(app).post(api()).send({ draftId, include: 'accepted_and_proposed' });
    expect(res.status).toBe(201);
    expect(res.body.report.pages[0].applied.map((a: any) => a.changeId)).toContain('CHG-004');
  }, 60_000);

  it('refuses when no change is accepted (409), for an unknown draft (404) and a malformed id (400)', async () => {
    const { draftId } = await seed(() => [{ id: 'CHG-001', recommendationId: 'REC-001', type: 'replace_title', after: 'T', status: 'proposed' }]);
    expect((await request(app).post(api()).send({ draftId })).status).toBe(409);
    expect((await request(app).post(api()).send({ draftId: 'b'.repeat(24) })).status).toBe(404);
    expect((await request(app).post(api()).send({ draftId: 'nope' })).status).toBe(400);
  });

  it('reports a page that cannot be fetched as failed instead of failing the whole request', async () => {
    const { draftId } = await seed(GOOD);
    reauditDeps.scrape = async () => { throw new Error('boom'); };
    const res = await request(app).post(api()).send({ draftId });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('failed');
    expect(res.body.report.pages[0]).toMatchObject({ status: 'failed' });
    expect(res.body.report.pages[0].error).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('boom');
  });

  it('stores history, serves JSON and Markdown reports, and requires the API key when one is set', async () => {
    const { draftId } = await seed(GOOD);
    const created = await request(app).post(api()).send({ draftId });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect((await request(app).get(api(`/${id}`))).body.report.pages[0].pageUrl).toContain('/no-meta-description');
    const list = await request(app).get(api()).query({ draftId });
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].report).toBeUndefined();
    const md = await request(app).get(api(`/${id}/report`)).query({ format: 'markdown' });
    expect(md.status).toBe(200);
    expect(md.headers['content-type']).toMatch(/markdown/);
    expect(md.text).toContain('Still needs work');
    config.auth.apiKeys = ['k'];
    expect((await request(app).get(api(`/${id}`))).status).toBe(401);
    expect((await request(app).get(api(`/${id}`)).set('x-api-key', 'k')).status).toBe(200);
  }, 60_000);
});

describe('deciding many changes at once', () => {
  it('accepts all it may in one write, leaves the one with unconfirmed figures as it was, and says why', async () => {
    const { draftId } = await seed(() => [
      { id: 'CHG-001', recommendationId: 'REC-001', type: 'replace_meta_description', after: DESC, status: 'proposed' },
      { id: 'CHG-002', recommendationId: 'REC-002', type: 'replace_title', after: 'SEO basics', status: 'proposed', unconfirmedFacts: [{ kind: 'price', value: '₹49 lakh', detail: 'It states “₹49 lakh”.' }] },
      { id: 'CHG-003', recommendationId: 'REC-003', type: 'rename_heading', before: 'x', after: 'Better heading', status: 'proposed' },
    ]);
    const writes = vi.spyOn(PageDraftDoc, 'updateOne');
    const refused = await setChangeStatuses(draftId, ['CHG-001', 'CHG-002', 'CHG-003'].map((changeId) => ({ changeId, status: 'accepted' as const, note: 'ok' })));
    expect(writes).toHaveBeenCalledTimes(1);
    writes.mockRestore();
    expect([...refused].map(([id, e]) => [id, e.code])).toEqual([['CHG-002', 'FACTS_NOT_CONFIRMED']]);
    const now = async () => ((await PageDraftDoc.findById(draftId).lean()) as any).report.pages[0].changes.map((c: any) => c.status);
    expect(await now()).toEqual(['accepted', 'proposed', 'accepted']);
    // one by one it still answers with the reason, and a person can confirm the figures
    await expect(setChangeStatus(draftId, 'CHG-002', 'accepted', undefined)).rejects.toMatchObject({ code: 'FACTS_NOT_CONFIRMED' });
    await setChangeStatus(draftId, 'CHG-002', 'accepted', 'checked', true);
    expect(await now()).toEqual(['accepted', 'accepted', 'accepted']);
    await expect(setChangeStatuses(draftId, [{ changeId: 'CHG-999', status: 'accepted' }])).rejects.toThrow(/CHG-999 not found/);
  });
});

describe('a re-audit that runs out of time', () => {
  it('keeps the pages that are done: the next invocation only reads the others', async () => {
    const { draftId, pageUrl } = await seed(GOOD);
    const second = `${site.baseUrl}/standard`;
    await PageDraftDoc.updateOne({ _id: draftId }, { $push: { 'report.pages': { pageUrl: second, title: null, preview: '', changes: [change({ id: 'CHG-009', recommendationId: 'REC-001', type: 'replace_meta_description', after: DESC, pageUrl: second })] } } });
    const read: string[] = [];
    reauditDeps.scrape = async (u: string) => {
      read.push(new URL(u).pathname);
      await new Promise((r) => setTimeout(r, 2500));
      return realScrape(u);
    };
    const body = { draftId, include: 'accepted' as const, aiAssist: false };
    await expect(withDeadline(Date.now() + 27_000, () => createReaudit(body))).rejects.toBeInstanceOf(OutOfTime);
    expect(read).toEqual([new URL(pageUrl).pathname]);
    const doc = await withDeadline(Date.now() + 120_000, () => createReaudit(body));
    expect(read).toEqual([new URL(pageUrl).pathname, '/standard']);
    expect((doc.report as any).pages.map((p: any) => p.status)).toEqual(['completed', 'completed']);
  }, 60_000);
});
