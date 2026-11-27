import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import type { LLMProvider, LLMStructuredRequest } from '../../src/modules/content-generation/providers/interfaces';
import { reauditDeps } from '../../src/modules/draft-reauditor/services/reauditService';
import { PageDraftDoc } from '../../src/modules/page-draft-generator/models';
import { auditAiRuntime } from '../../src/modules/seo-auditor/ai/aiAssist';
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
  await connectMongo(mongod.getUri('rankpilot_reaudit_ai_test'));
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
  auditAiRuntime.provider = undefined;
  reauditDeps.scrape = realScrape;
});

function fakeProvider(respond: (req: LLMStructuredRequest<unknown>) => unknown, opts: { synthetic?: boolean; fail?: boolean } = {}): LLMProvider & { calls: number } {
  const p = {
    calls: 0,
    name: opts.synthetic ? 'mock' : 'fake-live',
    model: 'fake-1',
    synthetic: !!opts.synthetic,
    async generateText(): Promise<never> { throw new Error('unused'); },
    async generateStructuredOutput<T>(req: LLMStructuredRequest<T>) {
      p.calls++;
      if (opts.fail) throw new Error('provider unavailable');
      const data = req.schema.parse(respond(req as LLMStructuredRequest<unknown>));
      return { data, provider: p.name, model: 'fake-1', usage: { inputTokens: 1000, outputTokens: 200 }, attempts: 1, fromCache: false };
    },
  };
  return p as LLMProvider & { calls: number };
}
const passAll = (req: LLMStructuredRequest<unknown>) => ({ results: (((req.context as any).ruleIds as string[]) ?? []).map((id) => ({ ruleId: id, status: 'passed', reason: 'Reads fine.', evidence: [], recommendation: null, confidence: 0.8 })), notes: [] });

async function seed() {
  const pageUrl = `${site.baseUrl}/no-meta-description`;
  const plan = await ImprovementPlan.create({ mode: 'page', auditId: 'a'.repeat(24), url: pageUrl, engineVersion: 't', report: { recommendations: [{ id: 'REC-001', title: 'Add a meta description', pageUrl, evidence: { sourceRuleIds: ['ONP-005'] } }] } });
  const draft = await PageDraftDoc.create({
    planId: String(plan._id), url: pageUrl, engineVersion: 't',
    report: { pages: [{ pageUrl, title: null, preview: '', changes: [{ id: 'CHG-001', recommendationId: 'REC-001', type: 'replace_meta_description', after: DESC, pageUrl, target: null, before: null, placement: null, origin: 'deterministic', basis: 'x', placeholders: [], confidence: 0.8, status: 'accepted' }] }], notDrafted: [] },
  });
  return String(draft._id);
}

describe('POST /draft-audits with aiAssist', () => {
  it('leaves behaviour unchanged when aiAssist is false', async () => {
    const p = fakeProvider(passAll);
    auditAiRuntime.provider = p;
    const res = await request(app).post(api()).send({ draftId: await seed() });
    expect(res.status).toBe(201);
    const page = res.body.report.pages[0];
    expect(p.calls).toBe(0);
    expect(page.ai).toBeUndefined();
    expect(page.editorial).toBeUndefined();
    expect(page.stillNeedsWork.map((i: any) => i.kind)).toContain('not_measured');
  }, 60_000);

  it('runs the editorial rules on both copies, fills editorial, reports tokens and drops not_measured', async () => {
    const p = fakeProvider(passAll);
    auditAiRuntime.provider = p;
    const res = await request(app).post(api()).send({ draftId: await seed(), aiAssist: true });
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(201);
    const page = res.body.report.pages[0];
    expect(p.calls).toBe(2);
    expect(page.ai).toMatchObject({ requested: true, ran: true, provider: 'fake-live', model: 'fake-1', inputTokens: 2000, outputTokens: 400 });
    expect(Array.isArray(page.editorial)).toBe(true);
    // the rule-based improvement is still counted; model-judged rules never appear in improved/regressed
    expect(page.improved.map((r: any) => r.ruleId)).toContain('ONP-005');
    expect([...page.improved, ...page.regressed].some((r: any) => /^(CQ-007|CQ-008|CQ-009|CQ-010|SI-004)$/.test(r.ruleId))).toBe(false);
    expect(page.stillNeedsWork.map((i: any) => i.kind)).not.toContain('not_measured');
    const md = await request(app).get(api(`/${res.body.id}/report`)).query({ format: 'markdown' });
    expect(md.text).toContain('second opinion');
  }, 60_000);

  it('falls back with a note when the provider is synthetic', async () => {
    auditAiRuntime.provider = fakeProvider(passAll, { synthetic: true });
    const res = await request(app).post(api()).send({ draftId: await seed(), aiAssist: true });
    expect(res.status).toBe(201);
    const page = res.body.report.pages[0];
    expect(page.status).toBe('completed');
    expect(page.ai.ran).toBe(false);
    expect(page.ai.note).toMatch(/synthetic/);
    expect(page.editorial).toEqual([]);
    expect(page.stillNeedsWork.map((i: any) => i.kind)).toContain('not_measured');
  }, 60_000);

  it('does not fail the page when the provider errors', async () => {
    auditAiRuntime.provider = fakeProvider(passAll, { fail: true });
    const res = await request(app).post(api()).send({ draftId: await seed(), aiAssist: true });
    expect(res.status).toBe(201);
    const page = res.body.report.pages[0];
    expect(page.status).toBe('completed');
    expect(page.ai).toMatchObject({ requested: true, ran: false });
    expect(page.ai.note).toBeTruthy();
    expect(page.improved.map((r: any) => r.ruleId)).toContain('ONP-005');
  }, 60_000);
});
