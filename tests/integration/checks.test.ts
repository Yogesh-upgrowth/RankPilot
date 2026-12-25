import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { HandoffDoc } from '../../src/modules/handoff/models';
import { GoogleSeoAudit } from '../../src/modules/seo-auditor/models';
import { ImprovementPlan } from '../../src/modules/seo-improvement-strategist/models';
import { KeywordVolume } from '../../src/modules/seo-research/models/keywordVolume';
import { verifyHandoff } from '../../src/modules/verification/service';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

/**
 * The checker against a change pack built by hand: one page read properly, one where a bot wall was read instead of
 * the page, and changes that are fine, invent a price, are off-topic, stuff keywords or repeat another page's title.
 */
const app = createApp();
let mongod: MongoMemoryServer;
let handoffId = '';
const WAKAD = 'https://homzrealtor.com/wakad';
const BANER = 'https://homzrealtor.com/baner';
const verdict = { outcome: 'improved', status: 'verified', explanation: 'The title rules improved.', doNotPublish: false };
const change = (changeId: string, type: string, before: string | null, after: string) => ({ changeId, recommendationId: 'r1', type, before, after, target: null, placement: null, verdict, instructions: '', html: null, decision: 'pending', note: null, decidedAt: null, origin: 'deterministic' });

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_checks_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  const audit = (url: string, title: string, text: string, status = 200) =>
    GoogleSeoAudit.create({ status: 'completed', input: { url }, submittedUrl: url, report: { overview: { submittedUrl: url, finalUrl: url, httpStatus: status, pageTitle: title }, extracted: { mainContent: { text, wordCount: text.split(/\s+/).length }, seo: { title, metaDescription: null }, structuredData: { jsonLd: [] } } } });
  const wakadText = Array.from({ length: 12 }, () => '2 BHK and 3 BHK flats for sale in Wakad, Pune. Prices from ₹78 lakh. Close to Hinjewadi IT park, schools and hospitals. Gated society with pool and clubhouse.').join(' ');
  const a1 = await audit(WAKAD, 'Wakad flats', wakadText);
  const a2 = await audit(BANER, 'Vercel Security Checkpoint', 'We are verifying your browser', 429);
  const plan = await ImprovementPlan.create({ mode: 'site', url: 'https://homzrealtor.com/', engineVersion: 't', report: { pages: [{ url: WAKAD, auditId: String(a1._id) }, { url: BANER, auditId: String(a2._id) }] } });
  const pack = {
    schemaVersion: '1.0', engineVersion: 't', reaudit: { id: 'x', draftId: 'x', planId: String(plan._id), url: 'https://homzrealtor.com/' }, onlyVerified: false, notes: [],
    summary: { pages: 2, changes: 5, verified: 5, unverified: 0, worse: 0, needsAPerson: 0, published: 0, skipped: 0 },
    pages: [
      { pageUrl: WAKAD, scores: { before: null, after: null }, recommendations: [], needsAPerson: [], stillNeedsWork: [], changes: [
        change('good', 'replace_title', 'Wakad flats', '2 & 3 BHK Flats for Sale in Wakad, Pune | Homz Realtor'),
        change('price', 'replace_meta_description', null, 'Buy 2 BHK flats in Wakad, Pune from ₹49 lakh, close to Hinjewadi IT park, schools and hospitals. Gated society with pool.'),
        change('offtopic', 'replace_title', 'Wakad flats', 'Beachfront Villas in Goa with Private Jetty'),
        change('stuffed', 'replace_meta_description', null, 'Flats Wakad, flats in Wakad, Wakad flats, cheap flats Wakad, best flats Wakad near Hinjewadi.'),
        change('worse', 'replace_title', '2 & 3 BHK Flats for Sale in Wakad, Pune', '2 & 3 BHK Flats for Sale in Pune'),
      ] },
      { pageUrl: BANER, scores: { before: null, after: null }, recommendations: [], needsAPerson: [], stillNeedsWork: [], changes: [
        change('dup', 'replace_title', null, '2 & 3 BHK Flats for Sale in Wakad, Pune | Homz Realtor'),
      ] },
    ],
  };
  handoffId = String((await HandoffDoc.create({ reauditId: 'r', draftId: 'd', planId: String(plan._id), url: 'https://homzrealtor.com/', engineVersion: 't', report: pack }))._id);
});
afterAll(async () => {
  await disconnectMongo();
  await mongod?.stop();
});

describe('checking a change pack', () => {
  it('blocks every change that fails a check, and every change for a page that was not read properly', async () => {
    const v = await verifyHandoff(handoffId, { siteUrl: 'https://homzrealtor.com/' });
    expect(v.blocked.sort()).toEqual(['dup', 'offtopic', 'price', 'stuffed', 'worse']);
    const why = Object.fromEntries(v.problems.map((p) => [p.changeId, p.failed]));
    expect(why.price).toEqual(['It states figures the page does not']);
    expect(why.offtopic).toContain('It is not about what the page says');
    expect(why.stuffed).toContain('Keyword stuffing');
    expect(why.worse).toEqual(['It leaves out what the page is about']);
    expect(why.dup).toEqual(expect.arrayContaining(['Page: The page did not answer normally', 'Page: A bot-protection page was read instead of the page', 'Another page has the same text']));
    expect(why.good).toBeUndefined();
  });

  it('is in the ledger, readable through the API', async () => {
    const s = (await request(app).get('/api/v1/checks/summary').expect(200)).body;
    expect(s.areas.change.fail).toBeGreaterThanOrEqual(4);
    expect(s.areas.page.fail).toBeGreaterThanOrEqual(2);
    expect(s.latestProblems.length).toBeGreaterThan(0);
    const list = (await request(app).get(`/api/v1/checks?handoffId=${handoffId}&status=fail&subjectType=change`).expect(200)).body;
    expect(list.items.find((x: any) => x.checkId === 'change.grounded')).toMatchObject({ subject: `${handoffId}:price`, context: { changeId: 'price', pageUrl: WAKAD } });
    // running it again updates the rows, it does not add more
    const before = list.total;
    await request(app).post('/api/v1/checks/handoff').send({ handoffId }).expect(200);
    expect((await request(app).get(`/api/v1/checks?handoffId=${handoffId}&status=fail&subjectType=change`).expect(200)).body.total).toBe(before);
  });

  it('checks stored keyword volumes on request', async () => {
    await KeywordVolume.create({ keyword: 'flats in wakad', country: 'IN', language: 'en', source: 'googleads', value: 2400, measuredAt: new Date() });
    await KeywordVolume.create({ keyword: 'flats in wakad', country: 'IN', language: 'en', source: 'apify', value: 22000, measuredAt: new Date() });
    const r = (await request(app).post('/api/v1/checks/keywords').send({ keywords: ['flats in wakad'] }).expect(200)).body;
    expect(r.counts.fail).toBe(1);
    const row = (await request(app).get('/api/v1/checks?subjectType=keyword_volume').expect(200)).body.items.find((x: any) => x.checkId === 'volume.cross_check');
    expect(row).toMatchObject({ subject: 'flats in wakad|IN|en', status: 'fail', title: 'Sources disagree on the volume' });
  });
});
