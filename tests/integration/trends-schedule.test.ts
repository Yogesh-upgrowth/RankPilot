import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

const gh = vi.hoisted(() => ({ opened: [] as { title: string }[], prState: 'open' as 'open' | 'closed' }));
vi.mock('../../src/modules/autopilot/services/autopilotService', async (orig) => ({ ...(await orig<Record<string, unknown>>()), startAutopilot: async () => 'run-fake' }));
vi.mock('../../src/modules/github/services/repoService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listRepos: async () => [{ fullName: 'acme/site', defaultBranch: 'main', private: true }],
  listFiles: async () => ({ paths: ['app/layout.tsx', 'app/page.tsx', 'app/sitemap.ts', 'app/project-listing/[city]/sectors/[sector]/page.tsx'], truncated: false }),
  readFile: async (_i: number, _r: string, p: string) => (p === 'app/sitemap.ts' ? "const a = [\n    { url: `${BASE_URL}/blog`, changeFrequency: 'monthly', priority: 0.5 },\n]\n" : 'export default async function Page() { return null }\n'),
  openPullRequest: async (i: { title: string }) => {
    gh.opened.push(i);
    return { url: 'https://github.com/acme/site/pull/9', number: 9, branch: 'b', base: 'main', commitSha: 's', files: [] };
  },
}));
vi.mock('../../src/modules/github/services/prService', () => ({ findPullRequestByBranch: async () => null, getPullRequest: async () => ({ state: gh.prState }) }));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { Campaign } from '../../src/modules/campaigns/models';
import { discoverDeps } from '../../src/modules/trends/discover';
import { guideDeps } from '../../src/modules/trends/guides';
import { TrendRun } from '../../src/modules/trends/models';
import { MAX_WAIT_DAYS, enqueueScheduledRun, getState, pickFromUploads, pileUp, runScheduled, saveSchedule, setEnabled } from '../../src/modules/trends/scheduled';
import { trendDeps } from '../../src/modules/trends/sources';
import { enqueuePeriodic } from '../../src/shared/jobs/queue';
import { importKeywordExport } from '../../src/modules/seo-research/services/keywordVolumes';
import { InventoryPage } from '../../src/modules/url-inventory/models';
import { SystemState } from '../../src/modules/system/models';
import { SeoChange } from '../../src/modules/results/models';
import { MAX_PAGES_PER_PR } from '../../src/modules/github/services/rollingService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

/** The 4-hourly automatic run: keywords come from the uploaded Keyword Planner export, then the usual loop and a pull request. */
let mongod: MongoMemoryServer;
const SITE = 'sc-domain:homzrealtor.com';
const H = 'https://homzrealtor.com';
const prev = { discover: { ...discoverDeps }, trend: { ...trendDeps }, guide: { ...guideDeps } };
const snap = (kw: string) => ({ id: `snap-${kw}`, source: 'serper', results: [{ position: 1, title: `${kw} guide`, url: 'https://a.com/1', domain: 'a.com', snippet: 'possession and how to check the builder' }], featuredSnippet: null, relatedQuestions: [`How do I check a builder in ${kw}?`], relatedSearches: [], ownRank: null });
const good = {
  title: 'Three BHK flats in Gurgaon: what buyers check first',
  metaDescription: 'What buyers ask about three bedroom flats in Gurgaon, and how to check each point before choosing a home to buy there.',
  h1: 'Three BHK flats in Gurgaon: what buyers ask',
  intro: 'Buyers ask the same few questions before choosing a larger flat. This page walks through them in the order people usually raise them.',
  sections: ['layout', 'builder', 'paperwork'].map((n) => ({ heading: `What to check about the ${n}`, paragraphs: ['Compare the layout with how your family uses the home each day and note what matters most.'] })),
  faqs: ['layout', 'builder', 'paperwork'].map((n) => ({ q: `What do buyers ask about the ${n}?`, a: 'Check the agreement, the registration details and the builder history before you pay anything.' })),
};
const CSV = [
  'Keyword Stats 2025-01-01',
  'Gurgaon',
  'Keyword,Avg. monthly searches',
  'flats in gurgaon,9000',
  'sector 56 gurgaon,5000',
  'flat in gurgaon,4900',
  'gurgaon weather today,20000',
  'flats under 50 lakhs in gurgaon,8000',
  'villas in gurgaon,2000',
  'plots in sohna gurgaon,1000',
  'best pizza,90000',
].join('\n');

beforeAll(async () => {
  if (!process.env.TEST_MONGO_URI) mongod = await MongoMemoryServer.create();
  await connectMongo(process.env.TEST_MONGO_URI ?? mongod.getUri('rankpilot_trends_schedule_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  discoverDeps.suggest = async () => [];
  discoverDeps.sleep = async () => undefined;
  discoverDeps.volumes = async () => ({ rows: new Map(), notes: [] });
  trendDeps.googleTop = (async ({ keyword }: { keyword: string }) => snap(keyword)) as never;
  trendDeps.fetchJson = async () => ({ data: { children: [] } });
  trendDeps.serp = () => ({ getSearchResults: async () => ({ results: [] }) }) as never;
  guideDeps.provider = () => ({ name: 'fake', model: 'm', synthetic: false, generateStructuredOutput: async ({ schema }: { schema: { parse: (x: unknown) => unknown } }) => ({ data: schema.parse(good), provider: 'fake', model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, fromCache: false }) }) as never;
  await InventoryPage.insertMany([`${H}/project-listing/gurgaon/sectors/sector-56`].map((url) => ({ siteUrl: SITE, url, template: '/x/*', bucket: 'A', impressions: 100, clicks: 1, missingSince: null })));
  await importKeywordExport({ csv: CSV });
}, 120_000);

afterAll(async () => {
  Object.assign(discoverDeps, prev.discover);
  Object.assign(trendDeps, prev.trend);
  Object.assign(guideDeps, prev.guide);
  if (process.env.TEST_MONGO_URI) await mongoose.connection.dropDatabase();
  await disconnectMongo();
  await mongod?.stop();
});

const target = { siteUrl: SITE, installationId: 1, repo: 'acme/site', userId: 'u1' };

describe('automatic schedule', () => {
  it('picks the strongest uploaded keywords that are about Gurgaon real estate, without prices, noise or near-duplicates', async () => {
    const got = await pickFromUploads(SITE, 4);
    expect(got.map((k) => k.keyword)).toEqual(['flats in gurgaon', 'sector 56 gurgaon', 'villas in gurgaon', 'plots in sohna gurgaon']);
    expect(got[0]!.volume).toBe(9000);
  });

  it('does nothing while it is off, and adds one job per period only when on', async () => {
    expect(await runScheduled()).toMatchObject({ status: 'skipped', note: 'The schedule is off.' });
    await expect(setEnabled(true)).rejects.toThrow(/Save the site/);
    await saveSchedule({ ...target, count: 2 });
    expect((await getState()).schedule).toMatchObject({ enabled: false, count: 2, everyHours: 4, maxOpenPrs: 5 });
    expect(await enqueueScheduledRun(enqueuePeriodic)).toBe(0);
    await setEnabled(true);
    const t = Date.UTC(2026, 11, 20, 8, 0, 0);
    expect(await enqueueScheduledRun(enqueuePeriodic, t)).toBe(1);
    expect(await enqueueScheduledRun(enqueuePeriodic, t + 3 * 3_600_000)).toBe(0);
    expect(await enqueueScheduledRun(enqueuePeriodic, t + 4 * 3_600_000)).toBe(1);
  });

  it('a run takes the top keywords, starts a campaign or a new guide for each, and opens the pull requests by itself', async () => {
    const out = await runScheduled();
    expect(out.status).toBe('ran');
    expect(out.keywords).toEqual(['flats in gurgaon (9,000/month)', 'sector 56 gurgaon (5,000/month)']);
    const camps = (await Campaign.find({ 'autoPublish.repo': 'acme/site' }).lean()) as any[];
    expect(camps).toHaveLength(1);
    expect(camps[0].autoPublish).toMatchObject({ userId: 'u1', installationId: 1 });
    expect(gh.opened.length).toBe(1);
    const state = await getState();
    expect(state.last).toMatchObject({ status: 'ran' });
    expect(state.guidePrs).toEqual([expect.objectContaining({ number: 9 })]);
    // the next run moves on to the next keywords (the first two are in the cooldown now)
    expect((await pickFromUploads(SITE, 2)).map((k) => k.keyword)).toEqual(['villas in gurgaon', 'plots in sohna gurgaon']);
    expect(await TrendRun.countDocuments({ siteUrl: SITE })).toBe(2);
  });

  it('skips the run while too many of its pull requests are still open, and continues once they are closed', async () => {
    await saveSchedule({ ...target, maxOpenPrs: 2 });
    gh.prState = 'open';
    const blocked = await runScheduled();
    expect(blocked.status).toBe('skipped');
    expect(blocked.note).toMatch(/still open or being made \(limit 2\)/);
    expect(await TrendRun.countDocuments({ siteUrl: SITE })).toBe(2);
    // merged or closed pull requests no longer count; the campaign that is still drafting does
    gh.prState = 'closed';
    await Campaign.updateMany({}, { $set: { stage: 'published' } });
    const ok = await runScheduled();
    expect(ok.status).toBe('ran');
    expect(ok.keywords.length).toBe(2);
  });

  it('proposes nothing new while a full pull request waits, or an old one nobody answered', async () => {
    const waiting = (path: string, daysAgo: number, number: number) => ({ siteUrl: SITE, host: 'homzrealtor.com', installationId: 1, repo: 'acme/site', base: 'main', pageUrl: `${H}${path}`, path, pr: { number, url: `https://github.com/acme/site/pull/${number}`, branch: 'b' }, status: 'in_pr', openedAt: new Date(Date.now() - daysAgo * 86_400_000) });
    await SeoChange.deleteMany({});
    expect(await pileUp(SITE)).toBeNull();
    await SeoChange.insertMany(Array.from({ length: MAX_PAGES_PER_PR - 1 }, (_, i) => waiting(`/p/${i}`, 1, 31)));
    expect(await pileUp(SITE)).toBeNull();
    await SeoChange.create(waiting('/p/last', 1, 32));
    expect(await runScheduled({ force: true })).toMatchObject({ status: 'skipped', note: '100 changed pages already wait in pull requests #31, #32. Merge or close some, then it continues.' });
    // one single change nobody answered for two weeks stops it too
    await SeoChange.deleteMany({});
    await SeoChange.create(waiting('/p/1', MAX_WAIT_DAYS, 31));
    expect(await runScheduled({ force: true })).toMatchObject({ status: 'skipped', note: expect.stringMatching(/A change in pull request #31 has waited 14 days for an answer/) });
    // answered: it goes on
    await SeoChange.updateMany({}, { $set: { status: 'closed', closedAt: new Date() } });
    expect(await pileUp(SITE)).toBeNull();
  });

  it('stops in time: a topic that no longer fits keeps its turn for the next run', async () => {
    await TrendRun.deleteMany({});
    await Campaign.deleteMany({});
    const first = await runScheduled({ force: true, deadline: Date.now() + 60_000 });
    expect(first).toMatchObject({ status: 'ran', keywords: ['flats in gurgaon (9,000/month)'], note: expect.stringMatching(/^1 topic: .*No time was left for 1 more; the next run takes it\.$/) });
    expect((await pickFromUploads(SITE, 1))[0]!.keyword).toBe('sector 56 gurgaon');
  });

  it('says so when the upload has no keyword left, and a forced run works while switched off', async () => {
    await TrendRun.deleteMany({});
    await Campaign.deleteMany({});
    await SystemState.updateOne({ key: 'trends.auto' }, { $set: { 'value.guidePrs': [] } });
    await setEnabled(false);
    expect(await runScheduled()).toMatchObject({ status: 'skipped', note: 'The schedule is off.' });
    expect((await runScheduled({ force: true })).status).toBe('ran');
    await TrendRun.insertMany(['flats in gurgaon', 'sector 56 gurgaon', 'villas in gurgaon', 'plots in sohna gurgaon'].map((k) => ({ siteUrl: SITE, topic: k, topicKey: k, kind: 'sector', createdAt: new Date() })), { ordered: false }).catch(() => undefined);
    await Campaign.updateMany({}, { $set: { stage: 'published' } });
    const none = await runScheduled({ force: true });
    expect(none.status).toBe('skipped');
    expect(none.note).toMatch(/No uploaded Keyword Planner keyword is left/);
  });

  it('the API shows the settings with the keywords the next run would take, and the switch and Run now work over HTTP', async () => {
    const app = createApp();
    await TrendRun.deleteMany({});
    await Campaign.deleteMany({});
    await SystemState.updateOne({ key: 'trends.auto' }, { $set: { 'value.guidePrs': [] } });
    const g = await request(app).get('/api/v1/trends/schedule').expect(200);
    expect(g.body.schedule).toMatchObject({ repo: 'acme/site', enabled: false });
    expect(g.body.next.map((k: { keyword: string }) => k.keyword)).toEqual(['flats in gurgaon', 'sector 56 gurgaon']);
    await request(app).post('/api/v1/trends/schedule/enable').send({ enabled: 'yes' }).expect(400);
    const on = await request(app).post('/api/v1/trends/schedule/enable').send({ enabled: true }).expect(200);
    expect(on.body.enabled).toBe(true);
    const run = await request(app).post('/api/v1/trends/schedule/run').send({}).expect(202);
    expect(run.body.status).toBe('ran');
    const after = await request(app).get('/api/v1/trends/schedule').expect(200);
    expect(after.body.last.status).toBe('ran');
    expect(after.body.next.map((k: { keyword: string }) => k.keyword)).toEqual(['villas in gurgaon', 'plots in sohna gurgaon']);
    // saving needs a GitHub sign-in
    const put = await request(app).put('/api/v1/trends/schedule').send({ siteUrl: SITE, installationId: 1, repo: 'acme/site' });
    expect([401, 503]).toContain(put.status);
  });
});
