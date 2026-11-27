import fs from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { DraftReaudit } from '../../src/modules/draft-reauditor/models';
import { handoffRouter } from '../../src/modules/handoff/routes';
import { PageDraftDoc } from '../../src/modules/page-draft-generator/models';
import { ImprovementPlan } from '../../src/modules/seo-improvement-strategist/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { errorHandler, notFoundHandler } from '../../src/shared/middleware';

const app = express();
app.use(express.json());
app.use('/api/v1/handoff', handoffRouter);
app.use(notFoundHandler);
app.use(errorHandler);
const api = (p = '') => `/api/v1/handoff${p}`;
let mongod: MongoMemoryServer;
const PAGE = 'https://example.com/page';

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_handoff_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
});
afterAll(async () => { await disconnectMongo(); await mongod?.stop(); });
afterEach(() => { config.auth.apiKeys = []; });

const ch = (o: Record<string, unknown>) => ({ pageUrl: PAGE, target: null, before: null, placement: null, origin: 'deterministic', basis: 'x', placeholders: [], confidence: 0.8, status: 'accepted', ...o });

async function seed() {
  const plan = await ImprovementPlan.create({ mode: 'page', auditId: 'a'.repeat(24), url: PAGE, engineVersion: 't', report: { recommendations: [{ id: 'REC-001' }, { id: 'REC-002' }] } });
  const draft = await PageDraftDoc.create({ planId: String(plan._id), url: PAGE, engineVersion: 't', report: { pages: [{ pageUrl: PAGE, title: null, preview: '', changes: [
    ch({ id: 'CHG-001', recommendationId: 'REC-001', type: 'replace_title', before: 'Old', after: 'New <b>title</b>' }),
    ch({ id: 'CHG-002', recommendationId: 'REC-001', type: 'replace_meta_description', after: 'A description' }),
    ch({ id: 'CHG-003', recommendationId: 'REC-002', type: 'replace_h1', after: 'Heading' }),
    ch({ id: 'CHG-004', recommendationId: 'REC-009', type: 'developer_task', after: 'Fix redirect' }),
  ] }], notDrafted: [] } });
  const re = await DraftReaudit.create({ draftId: String(draft._id), planId: String(plan._id), url: PAGE, engineVersion: 't', status: 'completed', report: { pages: [{
    pageUrl: PAGE, status: 'completed', before: { seo: 40, aio: 30 }, after: { seo: 55, aio: 30 },
    applied: [{ changeId: 'CHG-001', recommendationId: 'REC-001', type: 'replace_title', applied: true }, { changeId: 'CHG-002', recommendationId: 'REC-001', type: 'replace_meta_description', applied: true }, { changeId: 'CHG-003', recommendationId: 'REC-002', type: 'replace_h1', applied: true }],
    verdicts: [{ recommendationId: 'REC-001', title: 'Fix title', outcome: 'improved', explanation: 'Rule passed' }, { recommendationId: 'REC-002', title: 'Fix H1', outcome: 'no_change', explanation: '' }],
    stillNeedsWork: [{ kind: 'failing_rule', text: 'Alt text missing' }],
  }] } });
  return { reauditId: String(re._id), planId: String(plan._id), draftId: String(draft._id) };
}

describe('handoff', () => {
  it('builds a pack from a re-audit and leaves plan, draft and re-audit untouched', async () => {
    const s = await seed();
    const snap = async () => JSON.stringify([await ImprovementPlan.findById(s.planId).lean(), await PageDraftDoc.findById(s.draftId).lean(), await DraftReaudit.findById(s.reauditId).lean()]);
    const before = await snap();
    const res = await request(app).post(api()).send({ reauditId: s.reauditId });
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(201);
    const page = res.body.report.pages[0];
    expect(page.changes.map((c: any) => c.changeId)).toEqual(['CHG-001', 'CHG-002', 'CHG-003']);
    expect(page.changes[0]).toMatchObject({ type: 'replace_title', before: 'Old', verdict: { status: 'verified' }, html: '<title>New &lt;b&gt;title&lt;/b&gt;</title>', decision: 'pending' });
    expect(page.changes[2].verdict.status).toBe('unverified');
    expect(page.needsAPerson.map((n: any) => n.changeId)).toEqual(['CHG-004']);
    expect(page.stillNeedsWork[0].text).toBe('Alt text missing');
    expect(await snap()).toBe(before);
  });

  it('keeps only verified changes with onlyVerified', async () => {
    const s = await seed();
    const res = await request(app).post(api()).send({ reauditId: s.reauditId, onlyVerified: true });
    expect(res.body.report.pages[0].changes.map((c: any) => c.changeId)).toEqual(['CHG-001', 'CHG-002']);
  });

  it('records decisions and sets userMarkedPublished only when all changes of a recommendation are published', async () => {
    const s = await seed();
    const id = (await request(app).post(api()).send({ reauditId: s.reauditId })).body.id;
    const one = await request(app).patch(api(`/${id}/changes/CHG-001`)).send({ decision: 'published', note: 'live' });
    expect(one.status).toBe(200);
    expect(one.body.report.pages[0].recommendations[0].userMarkedPublished).toBe(false);
    const two = await request(app).patch(api(`/${id}/changes/CHG-002`)).send({ decision: 'published' });
    const rec = two.body.report.pages[0].recommendations.find((r: any) => r.recommendationId === 'REC-001');
    expect(rec.userMarkedPublished).toBe(true);
    expect(two.body.report.pages[0].changes[0]).toMatchObject({ decision: 'published', note: 'live' });
    expect(two.body.counts.published).toBe(2);
    expect((await request(app).get(api(`/${id}`))).body.report.pages[0].changes[1].decision).toBe('published');
    expect((await request(app).patch(api(`/${id}/changes/CHG-404`)).send({ decision: 'ready' })).status).toBe(404);
    expect((await request(app).patch(api(`/${id}/changes/CHG-001`)).send({ decision: 'live' })).status).toBe(400);
  });

  it('serves json, markdown and a self-contained escaped html report, and lists without the body', async () => {
    const s = await seed();
    const id = (await request(app).post(api()).send({ reauditId: s.reauditId })).body.id;
    const md = await request(app).get(api(`/${id}/report`)).query({ format: 'markdown' });
    expect(md.headers['content-type']).toMatch(/markdown/);
    expect(md.text).toContain('Needs a person');
    const html = await request(app).get(api(`/${id}/report`)).query({ format: 'html' });
    expect(html.headers['content-type']).toMatch(/html/);
    expect(html.text).toContain('<!doctype html>');
    expect(html.text).not.toMatch(/<script|src=|href=/);
    expect(html.text).not.toContain('New <b>title</b>');
    expect((await request(app).get(api(`/${id}/report`))).body.schemaVersion).toBe('1.0');
    const list = await request(app).get(api()).query({ reauditId: s.reauditId });
    expect(list.body.total).toBeGreaterThanOrEqual(1);
    expect(list.body.items[0].report).toBeUndefined();
  });

  it('returns 404, 400 and 401 where expected', async () => {
    expect((await request(app).post(api()).send({ reauditId: 'b'.repeat(24) })).status).toBe(404);
    expect((await request(app).post(api()).send({ reauditId: 'nope' })).status).toBe(400);
    expect((await request(app).get(api(`/${'c'.repeat(24)}`))).status).toBe(404);
    expect((await request(app).get(api('/zzz'))).status).toBe(400);
    config.auth.apiKeys = ['k'];
    expect((await request(app).get(api())).status).toBe(401);
    expect((await request(app).get(api()).set('x-api-key', 'k')).status).toBe(200);
  });
});
