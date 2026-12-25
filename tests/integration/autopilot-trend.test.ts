import fs from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { autopilotRouter } from '../../src/modules/autopilot/routes';
import { autopilotDeps, autopilotIdle } from '../../src/modules/autopilot/services/autopilotService';
import { draftAiRuntime } from '../../src/modules/page-draft-generator/ai/draftAi';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow } from '../../src/modules/search-console/client/googleClient';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { errorHandler } from '../../src/shared/middleware';
import { startTestSite, type TestSite } from '../test-sites/server';
import type { LLMProvider } from '../../src/modules/content-generation/providers/interfaces';

/** A trend must produce changes on a page the audit would leave alone: the whole loop, with a fake language model. */
const app = express().use(express.json()).use('/api/v1/autopilot', autopilotRouter).use(errorHandler);
let mongod: MongoMemoryServer;
let site: TestSite;
const prev = { allowPrivateNetworks: config.security.allowPrivateNetworks, refresh: config.research.google.refreshToken };
const prompts: string[] = [];
/** what the fake writer writes about: the page's own subject, or another one */
let about = { title: '', description: '', section: '' };
const OWN = { title: 'On-page SEO fundamentals: a practical checklist', description: 'On-page SEO fundamentals step by step: a checklist for the structure, the content, the images and the measurement.', section: 'What belongs on an on-page SEO checklist? This part answers it from what the page says.' };
const OTHER = { title: 'Sector 56 Gurgaon metro and market guide', description: 'Sector 56 Gurgaon: how to reach the metro, the market and what living there is like.', section: 'Is Sector 56 Gurgaon a posh area? This part answers it from what the page says.' };

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async query(): Promise<GscRow[]> {
    throw new Error('Search Console is not connected');
  }
}

const fakeAi = (): LLMProvider => ({
  name: 'fake',
  model: 'fake-1',
  synthetic: false,
  generateText: async () => { throw new Error('unused'); },
  generateStructuredOutput: async (req) => {
    prompts.push(req.prompt);
    const items = JSON.parse(/Approved recommendations \(JSON\):\n(\[.*\])\n/.exec(req.prompt)![1]!) as { recommendationId: string; allowedTypes: string[]; existingSection: string | null }[];
    // the real writer is told to quote the page; the guard refuses a change whose basis is not on the page
    const quote = /Main page text:\n[^\n]*\n([^\n]{20,80})/.exec(req.prompt)?.[1]?.trim() ?? 'x'.repeat(10);
    const heading = /\n#{1,6} ([^\n]+)/.exec(req.prompt)?.[1]?.trim() ?? 'Overview';
    const changes = items.flatMap((i) => {
      const type = i.allowedTypes[0];
      if (type === 'replace_title') return [{ recommendationId: i.recommendationId, type, target: '<title>', after: about.title, basis: quote, placeholders: [], confidence: 0.8 }];
      if (type === 'replace_meta_description') return [{ recommendationId: i.recommendationId, type, target: '<meta name="description">', after: about.description, basis: quote, placeholders: [], confidence: 0.8 }];
      if (type === 'insert_section') return [{ recommendationId: i.recommendationId, type, target: i.existingSection ?? heading, after: about.section, basis: quote, placeholders: [], confidence: 0.8 }];
      return [];
    });
    return { data: req.schema.parse({ changes, notes: [] }) as never, provider: 'fake', model: 'fake-1', usage: { inputTokens: 10, outputTokens: 5 }, attempts: 1, fromCache: false };
  },
});

const run = async (body: Record<string, unknown>) => {
  const res = await request(app).post('/api/v1/autopilot').send({ siteUrl: 'sc-domain:127.0.0.1', urls: [`${site.baseUrl}/standard`], useAi: true, autoApprove: true, minImpressions: 1, ...body }).expect(202);
  await autopilotIdle();
  return (await request(app).get(`/api/v1/autopilot/${res.body.id}`).expect(200)).body;
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_autopilot_trend_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  site = await startTestSite();
  config.security.allowPrivateNetworks = true;
  config.security.allowedPorts.push(Number(new URL(site.baseUrl).port));
  config.auth.rateLimitMax = 0;
  (config.audit as any).linkCheckEnabled = false;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  autopilotDeps.pollMs = 50;
  draftAiRuntime.provider = fakeAi();
});
afterAll(async () => {
  draftAiRuntime.provider = undefined;
  config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
  config.research.google.refreshToken = prev.refresh;
  await site.close();
  await disconnectMongo();
  await mongod?.stop();
});

describe('autopilot with a trend', () => {
  it('drafts and accepts changes worded with what people search, and puts their questions in front of the writer', async () => {
    about = OWN;
    const out = await run({ trendFocus: { topic: 'On-page SEO fundamentals', phrases: ['on page seo checklist'], questions: ['what belongs on an on page seo checklist'] } });
    expect(out.error).toBeNull();
    expect(out.status).toBe('completed');
    expect(prompts.join('\n')).toMatch(/what belongs on an on page seo checklist/);
    expect(prompts.join('\n')).toMatch(/on page seo checklist/);
    const { PageDraftDoc } = await import('../../src/modules/page-draft-generator/models');
    const d = (await PageDraftDoc.findById(out.draftId).lean()) as any;
    const made = (d.report.pages as any[]).flatMap((p) => p.changes as any[]);
    // the description of this page already says what it is about at a good length, so nobody is asked for another one
    expect(made.map((c) => [c.type, c.status]).sort()).toEqual([['insert_section', 'accepted'], ['replace_title', 'accepted']]);
    expect(made.find((c) => c.type === 'replace_title').searches).toContain('on page seo checklist');
    expect(out.summary.acceptedChangeIds.length).toBeGreaterThan(0);
  }, 240_000);

  it('never puts what people search about something else on the page: nobody is even asked to write it', async () => {
    about = OTHER;
    prompts.length = 0;
    const out = await run({ trendFocus: { topic: 'Sector 56 Gurgaon', phrases: ['sector 56 gurgaon metro'], questions: ['is sector 56 gurgaon a posh area'] } });
    expect(out.status).toBe('completed');
    expect(out.summary.acceptedChangeIds ?? []).toEqual([]);
    expect(prompts.join('\n')).not.toMatch(/sector 56/i);
    expect(out.summary.notes.join(' ')).toMatch(/1 of 1 pages keep their search title/);
  }, 240_000);

  it('drops a wording of the writer that is no better than what the page has, and says why', async () => {
    about = { ...OWN, title: 'A Practical Guide to On-Page SEO' };
    const out = await run({ trendFocus: { topic: 'On-page SEO fundamentals', phrases: ['on page seo checklist'], questions: ['what belongs on an on page seo checklist'] } });
    expect(out.status).toBe('completed');
    const { PageDraftDoc } = await import('../../src/modules/page-draft-generator/models');
    const d = (await PageDraftDoc.findById(out.draftId).lean()) as any;
    expect(d.report.pages.flatMap((p: any) => p.changes.map((c: any) => c.type))).toEqual(['insert_section']);
    expect(d.report.notDrafted.map((n: any) => n.reason)).toEqual([expect.stringMatching(/^“A Practical Guide to On-Page SEO” is no better than what the page has now\. /)]);
  }, 240_000);
});
