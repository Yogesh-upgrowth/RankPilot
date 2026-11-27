import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { GoogleSeoAudit, GoogleSeoSiteAudit } from '../../src/modules/seo-auditor/models';
import { ImprovementPlan } from '../../src/modules/seo-improvement-strategist/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { doc, prose, reportFor } from '../strategist-helpers';

const app = createApp();
const api = (p = '') => `/api/v1/seo-improvement-plans${p}`;
let mongod: MongoMemoryServer;

const seed = async (html: string, url: string, status = 'completed') => {
  const report = reportFor(html, url);
  const d = await GoogleSeoAudit.create({ status, input: { url }, submittedUrl: url, finalUrl: url, pageTitle: report.overview.pageTitle, overallSeoScore: report.overview.overallSeoScore, report: status === 'completed' ? report : null });
  return String(d._id);
};
const weak = doc({ title: null, description: null, h1: 'Verified flats in Sector 56', body: `<h2>Overview</h2><p>Our team compares listings and explains registration. ${prose(6)}</p>` });

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_strategist_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
});
afterAll(async () => {
  await disconnectMongo();
  await mongod?.stop();
});
afterEach(() => {
  config.auth.apiKeys = [];
});

describe('POST /seo-improvement-plans', () => {
  it('builds a plan from a stored page audit, stores it and leaves the audit untouched', async () => {
    const auditId = await seed(weak, 'https://example.test/s56');
    const before = JSON.stringify(await GoogleSeoAudit.findById(auditId).lean());
    const res = await request(app).post(api()).send({ auditId });
    expect(res.status).toBe(201);
    expect(res.body.reused).toBe(false);
    expect(res.body.report.recommendations.length).toBeGreaterThan(0);
    expect(res.body.report.recommendations.every((r: any) => r.status === 'pending')).toBe(true);
    expect(res.body.report.ai.requested).toBe(false);
    expect(JSON.stringify(await GoogleSeoAudit.findById(auditId).lean())).toBe(before); // the audit was only read
    const stored = await ImprovementPlan.findById(res.body.id).lean();
    expect(stored?.auditId).toBe(auditId);
    expect(stored?.engineVersion).toBeTruthy();
  });

  it('returns the existing plan for the same audit unless regenerate is set, and keeps history', async () => {
    const auditId = await seed(weak, 'https://example.test/again');
    const first = await request(app).post(api()).send({ auditId });
    const again = await request(app).post(api()).send({ auditId });
    expect(again.status).toBe(200);
    expect(again.body.reused).toBe(true);
    expect(again.body.id).toBe(first.body.id);
    const regen = await request(app).post(api()).send({ auditId, regenerate: true });
    expect(regen.status).toBe(201);
    expect(regen.body.id).not.toBe(first.body.id);
    const history = await request(app).get(api(`/audit/${auditId}`));
    expect(history.body.items).toHaveLength(2);
  });

  it('rejects bad input and unfinished or unknown audits', async () => {
    expect((await request(app).post(api()).send({})).status).toBe(400);
    expect((await request(app).post(api()).send({ auditId: 'a'.repeat(24), siteAuditId: 'b'.repeat(24) })).status).toBe(400);
    expect((await request(app).post(api()).send({ auditId: 'not-an-id' })).status).toBe(400);
    expect((await request(app).post(api()).send({ auditId: 'c'.repeat(24) })).status).toBe(404);
    const running = await seed(weak, 'https://example.test/running', 'running');
    const r = await request(app).post(api()).send({ auditId: running });
    expect(r.status).toBe(409);
    expect(r.body.error?.code ?? r.body.code).toBe('AUDIT_NOT_READY');
  });

  it('requires the API key when keys are configured', async () => {
    config.auth.apiKeys = ['secret-key'];
    expect((await request(app).get(api())).status).toBe(401);
    expect((await request(app).get(api()).set('x-api-key', 'secret-key')).status).toBe(200);
  });

  it('plans a whole site audit, with site-wide items listing their pages', async () => {
    const pages = await Promise.all([1, 2, 3, 4].map((i) => seed(doc({ title: 'Our services | Brand', description: null, h1: `Service ${i}`, body: `<p>${prose(12, 'service ' + i)}</p>` }), `https://example.test/svc${i}`)));
    const site = await GoogleSeoSiteAudit.create({ status: 'completed', input: {}, startUrl: 'https://example.test/svc1', mode: 'list', pagesRequested: 4, pages: pages.map((id, i) => ({ auditId: id, url: `https://example.test/svc${i + 1}` })), summary: { crossPage: [{ id: 'duplicate_title', severity: 'medium', value: 'Our services | Brand', urls: pages.map((_, i) => `https://example.test/svc${i + 1}`), explanation: 'x', source: { id: 's', title: 't', url: 'https://developers.google.com/', section: 's' } }], opportunities: [], repeatedIssues: [] } });
    const res = await request(app).post(api()).send({ siteAuditId: String(site._id) });
    expect(res.status).toBe(201);
    expect(res.body.mode).toBe('site');
    const siteRecs = res.body.report.recommendations.filter((r: any) => r.scope === 'site');
    expect(siteRecs.length).toBeGreaterThan(0);
    expect(siteRecs.every((r: any) => r.affectedUrls.length >= 2)).toBe(true);
    expect(res.body.report.pages).toHaveLength(4);
  });
});

describe('reading and reviewing a plan', () => {
  it('filters recommendations, lists plans, and renders Markdown with the A to K sections', async () => {
    const auditId = await seed(weak, 'https://example.test/filter');
    const created = await request(app).post(api()).send({ auditId });
    const id = created.body.id;
    const meta = await request(app).get(api(`/${id}`)).query({ category: 'metadata_improvement' });
    expect(meta.status).toBe(200);
    expect(meta.body.report.recommendations.every((r: any) => r.category === 'metadata_improvement')).toBe(true);
    expect(meta.body.report.filtered.total).toBe(created.body.report.recommendations.length);
    expect((await request(app).get(api(`/${id}`)).query({ priority: 'bogus' })).status).toBe(400);
    const list = await request(app).get(api()).query({ url: 'https://example.test/filter' });
    expect(list.body.items[0].id).toBe(id);
    expect(list.body.items[0].report).toBeUndefined();
    const md = await request(app).get(api(`/${id}/report`)).query({ format: 'markdown' });
    expect(md.status).toBe(200);
    expect(md.headers['content-type']).toMatch(/markdown/);
    for (const h of ['## A. Overview', '## B. Page diagnosis', '## E. Metadata improvement plan', '## J. Implementation roadmap', '## K. Verification']) expect(md.text).toContain(h);
  });

  it('approves and rejects a recommendation, refuses implemented/verified, and 404s unknown ones', async () => {
    const auditId = await seed(weak, 'https://example.test/review');
    const created = await request(app).post(api()).send({ auditId });
    const rec = created.body.report.recommendations[0];
    const ok = await request(app).patch(api(`/${created.body.id}/recommendations/${rec.id}`)).send({ status: 'approved', note: 'Go ahead' });
    expect(ok.status).toBe(200);
    expect(ok.body.recommendation.status).toBe('approved');
    expect(ok.body.recommendation.review.note).toBe('Go ahead');
    expect(ok.body.recommendation.title).toBe(rec.title); // only the decision changes
    const approved = await request(app).get(api(`/${created.body.id}`)).query({ status: 'approved' });
    expect(approved.body.report.recommendations.map((r: any) => r.id)).toEqual([rec.id]);
    expect((await request(app).patch(api(`/${created.body.id}/recommendations/${rec.id}`)).send({ status: 'implemented' })).status).toBe(400);
    expect((await request(app).patch(api(`/${created.body.id}/recommendations/REC-999`)).send({ status: 'rejected' })).status).toBe(404);
  });

  it('exposes the provider status without secrets', async () => {
    const res = await request(app).get(api('/providers'));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/apiKey|sk-/i);
    expect(res.body.research.configured).toBe(false);
  });
});
