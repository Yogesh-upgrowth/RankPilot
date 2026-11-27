import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import type { LLMProvider } from '../../src/modules/content-generation/providers/interfaces';
import { draftAiRuntime } from '../../src/modules/page-draft-generator/ai/draftAi';
import { PageDraftDoc } from '../../src/modules/page-draft-generator/models';
import { GoogleSeoAudit } from '../../src/modules/seo-auditor/models';
import { ImprovementPlan } from '../../src/modules/seo-improvement-strategist/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { doc, prose, reportFor } from '../strategist-helpers';

const app = createApp();
const plans = (p = '') => `/api/v1/seo-improvement-plans${p}`;
const drafts = (p = '') => `/api/v1/page-drafts${p}`;
let mongod: MongoMemoryServer;

const seed = async (html: string, url: string) => {
  const report = reportFor(html, url);
  const d = await GoogleSeoAudit.create({ status: 'completed', input: { url }, submittedUrl: url, finalUrl: url, pageTitle: report.overview.pageTitle, overallSeoScore: report.overview.overallSeoScore, report });
  return String(d._id);
};
const page = doc({ title: null, description: null, h1: 'Verified flats in Sector 56', body: `<h2>Registration process</h2><p>${prose(3)}</p><h2>Overview</h2><p>Short.</p>` });

const newPlan = async () => {
  const auditId = await seed(page, 'https://example.test/s56');
  const res = await request(app).post(plans()).send({ auditId }).expect(201);
  return { auditId, planId: res.body.id as string, recs: res.body.report.recommendations as any[] };
};
const approve = (planId: string, recId: string) => request(app).patch(plans(`/${planId}/recommendations/${recId}`)).send({ status: 'approved' }).expect(200);

const fakeAi = (respond: (prompt: string) => unknown): LLMProvider => ({
  name: 'fake',
  model: 'fake-1',
  synthetic: false,
  generateText: async () => { throw new Error('unused'); },
  generateStructuredOutput: async (req) => ({ data: req.schema.parse(respond(req.prompt)) as never, provider: 'fake', model: 'fake-1', usage: { inputTokens: 10, outputTokens: 5 }, attempts: 1, fromCache: false }),
});

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_drafts_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
});
afterAll(async () => {
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  config.auth.apiKeys = [];
  draftAiRuntime.provider = undefined;
});

describe('page drafts API', () => {
  it('drafts only approved recommendations, traces each change, and leaves the plan and audit as they were', async () => {
    const { auditId, planId, recs } = await newPlan();
    await request(app).post(drafts()).send({ planId }).expect(409); // nothing approved yet
    const title = recs.find((r) => r.affectedComponent === '<title>');
    const pending = recs.find((r) => r.affectedComponent === '<meta name="description">');
    await approve(planId, title.id);

    const auditBefore = JSON.stringify(await GoogleSeoAudit.findById(auditId).lean());
    const res = await request(app).post(drafts()).send({ planId }).expect(201);
    const rep = res.body.report;
    expect(rep.coverage.approved).toBe(1);
    expect(rep.coverage.changes).toBe(1);
    const c = rep.pages[0].changes[0];
    expect(c).toMatchObject({ id: 'CHG-001', recommendationId: title.id, type: 'replace_title', origin: 'deterministic', status: 'proposed', pageUrl: 'https://example.test/s56' });
    expect(c.after).toBe(title.guidance.proposedValue);
    expect(rep.pages[0].preview).toContain(c.after);
    expect(rep.ai.requested).toBe(false);
    // the unapproved recommendation was not drafted
    expect(JSON.stringify(rep)).not.toContain(pending.id + '"');
    expect(JSON.stringify(await GoogleSeoAudit.findById(auditId).lean())).toBe(auditBefore);
    const planDoc = await ImprovementPlan.findById(planId).lean();
    expect((planDoc!.report as any).recommendations.find((r: any) => r.id === title.id).status).toBe('approved'); // not "implemented"
  });

  it('refuses non-approved or unknown recommendation ids', async () => {
    const { planId, recs } = await newPlan();
    await approve(planId, recs[0].id);
    await request(app).post(drafts()).send({ planId, recommendationIds: [recs[1].id] }).expect(400);
    await request(app).post(drafts()).send({ planId, recommendationIds: ['REC-998'] }).expect(404);
    await request(app).post(drafts()).send({ planId: 'nope' }).expect(400);
    await request(app).post(drafts()).send({ planId: '0123456789abcdef01234567' }).expect(404);
  });

  it('with AI requested but only the mock provider configured, writes nothing and says why', async () => {
    const { planId, recs } = await newPlan();
    const content = recs.find((r) => r.category === 'content_addition');
    await approve(planId, content.id);
    const res = await request(app).post(drafts()).send({ planId, useAi: true }).expect(201);
    expect(res.body.report.coverage.changes).toBe(0);
    expect(res.body.report.ai).toMatchObject({ requested: true, synthetic: true });
    expect(res.body.report.notDrafted[0].reason).toMatch(/mock/);
  });

  it('writes an AI section only when it is grounded, and labels it', async () => {
    const { planId, recs } = await newPlan();
    const content = recs.find((r) => r.category === 'content_addition');
    await approve(planId, content.id);
    draftAiRuntime.provider = fakeAi((prompt) => {
      const id = /"recommendationId":"(REC-\d+)"/.exec(prompt)![1];
      return { changes: [{ recommendationId: id, type: 'insert_section', target: 'Overview', after: 'This part explains what to expect. [ADD: your fee schedule]', basis: 'Short.', placeholders: ['[ADD: your fee schedule]'], confidence: 0.95 }], notes: [] };
    });
    const res = await request(app).post(drafts()).send({ planId, useAi: true }).expect(201);
    const c = res.body.report.pages[0].changes[0];
    expect(c).toMatchObject({ type: 'insert_section', origin: 'ai', confidence: 0.7, recommendationId: content.id });
    expect(res.body.report.ai).toMatchObject({ ran: true, accepted: 1, provider: 'fake' });
    expect(res.body.report.pages[0].preview).toMatch(/AI draft, review before use/);

    draftAiRuntime.provider = fakeAi((prompt) => ({ changes: [{ recommendationId: /"recommendationId":"(REC-\d+)"/.exec(prompt)![1], type: 'insert_section', target: 'Overview', after: 'Visit https://spam.example for 99% off.', basis: 'Short.', placeholders: [], confidence: 0.9 }], notes: [] }));
    const bad = await request(app).post(drafts()).send({ planId, useAi: true }).expect(201);
    expect(bad.body.report.coverage.changes).toBe(0);
    expect(bad.body.report.notDrafted[0].reason).toMatch(/refused/);
  });

  it('records accept and reject per change, rebuilds the preview, exports Markdown and lists history', async () => {
    const { planId, recs } = await newPlan();
    await approve(planId, recs.find((r) => r.affectedComponent === '<title>').id);
    const d = (await request(app).post(drafts()).send({ planId }).expect(201)).body;
    const after = d.report.pages[0].changes[0].after;
    const rej = await request(app).patch(drafts(`/${d.id}/changes/CHG-001`)).send({ status: 'rejected', note: 'not our tone' }).expect(200);
    const ch = rej.body.report.pages[0].changes[0];
    expect(ch.status).toBe('rejected');
    expect(ch.review.note).toBe('not our tone');
    expect(rej.body.report.pages[0].preview).not.toContain(`→ ${after}`);
    await request(app).patch(drafts(`/${d.id}/changes/CHG-099`)).send({ status: 'accepted' }).expect(404);
    await request(app).patch(drafts(`/${d.id}/changes/CHG-001`)).send({ status: 'implemented' }).expect(400);
    const md = await request(app).get(drafts(`/${d.id}/report?format=markdown`)).expect(200);
    expect(md.text).toMatch(/Proposals only: nothing on the website was changed/);
    expect(md.text).toContain('CHG-001');
    await request(app).post(drafts()).send({ planId }).expect(201); // history: a second draft is added, not overwritten
    const list = await request(app).get(drafts(`?planId=${planId}`)).expect(200);
    expect(list.body.total).toBe(2);
    expect(list.body.items[0].report).toBeUndefined();
    expect(await PageDraftDoc.countDocuments({ planId })).toBe(2);
  });

  it('requires the API key when keys are configured and reports the provider without secrets', async () => {
    config.auth.apiKeys = ['k1'];
    await request(app).get(drafts('/providers')).expect(401);
    const ok = await request(app).get(drafts('/providers')).set('x-api-key', 'k1').expect(200);
    expect(JSON.stringify(ok.body)).not.toMatch(/apiKey|GROQ_API_KEY=/);
    expect(ok.body.ai.synthetic).toBe(true);
  });
});
