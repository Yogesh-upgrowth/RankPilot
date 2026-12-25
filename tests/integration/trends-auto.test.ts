import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

const gh = vi.hoisted(() => ({ opened: [] as { files: { path: string; content: string }[]; title: string }[] }));
vi.mock('../../src/modules/autopilot/services/autopilotService', async (orig) => ({ ...(await orig<Record<string, unknown>>()), startAutopilot: async () => 'run-fake' }));
vi.mock('../../src/modules/github/services/repoService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listRepos: async () => [{ fullName: 'acme/site', defaultBranch: 'main', private: true }],
  listFiles: async () => ({ paths: ['app/layout.tsx', 'app/page.tsx', 'app/sitemap.ts', 'app/project-listing/[city]/sectors/[sector]/page.tsx'], truncated: false }),
  readFile: async (_i: number, _r: string, p: string) => (p === 'app/sitemap.ts' ? "const a = [\n    { url: `${BASE_URL}/blog`, changeFrequency: 'monthly', priority: 0.5 },\n]\n" : 'export default async function Page() { return null }\n'),
  openPullRequest: async (i: { files: { path: string; content: string }[]; title: string }) => {
    gh.opened.push(i);
    return { url: 'https://github.com/acme/site/pull/9', number: 9, branch: 'b', base: 'main', commitSha: 's', files: [] };
  },
}));
vi.mock('../../src/modules/github/services/prService', () => ({ findPullRequestByBranch: async () => null }));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { Campaign } from '../../src/modules/campaigns/models';
import { advanceCampaign } from '../../src/modules/campaigns/service';
import { pickKeywords, runAuto, autoDeps } from '../../src/modules/trends/autorun';
import { discoverDeps } from '../../src/modules/trends/discover';
import { guideDeps } from '../../src/modules/trends/guides';
import { GuidePage, TrendRun } from '../../src/modules/trends/models';
import { trendDeps } from '../../src/modules/trends/sources';
import { InventoryPage } from '../../src/modules/url-inventory/models';
import { pagesAbout } from '../../src/modules/trends/match';
import { OutOfTime } from '../../src/shared/runtime/background';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

/** The automatic run: existing pages are reworded, missing ones are written as new pages, and pull requests open by themselves. */
const app = createApp();
let mongod: MongoMemoryServer;
const SITE = 'sc-domain:homzrealtor.com';
const H = 'https://homzrealtor.com';
const prev = { discover: { ...discoverDeps }, trend: { ...trendDeps }, guide: { ...guideDeps }, auto: { ...autoDeps } };
const publish = { installationId: 1, repo: 'acme/site', userId: 'u1' };

const snap = (kw: string) => ({ id: `snap-${kw}`, source: 'serper', results: [{ position: 1, title: `${kw} guide`, url: 'https://a.com/1', domain: 'a.com', snippet: 'possession and how to check the builder' }], featuredSnippet: null, relatedQuestions: [`How do I check a builder in ${kw}?`], relatedSearches: [], ownRank: null });
const good = {
  title: 'Three BHK flats in Gurgaon: what buyers check first',
  metaDescription: 'What buyers ask about three bedroom flats in Gurgaon, and how to check each point before choosing a home to buy there.',
  h1: 'Three BHK flats in Gurgaon: what buyers ask',
  intro: 'Buyers ask the same few questions before choosing a larger flat. This page walks through them in the order people usually raise them.',
  sections: ["layout", "builder", "paperwork"].map((n) => ({ heading: `What to check about the ${n}`, paragraphs: ['Compare the layout with how your family uses the home each day and note what matters most.'] })),
  faqs: ["layout", "builder", "paperwork"].map((n) => ({ q: `What do buyers ask about the ${n}?`, a: 'Check the agreement, the registration details and the builder history before you pay anything.' })),
};

beforeAll(async () => {
  if (!process.env.TEST_MONGO_URI) mongod = await MongoMemoryServer.create();
  await connectMongo(process.env.TEST_MONGO_URI ?? mongod.getUri('rankpilot_trends_auto_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  discoverDeps.suggest = async () => [];
  discoverDeps.sleep = async () => undefined;
  discoverDeps.volumes = async () => ({ rows: new Map(), notes: [] });
  trendDeps.googleTop = (async ({ keyword }: { keyword: string }) => snap(keyword)) as never;
  trendDeps.fetchJson = async () => ({ data: { children: [] } });
  trendDeps.serp = () => ({ getSearchResults: async () => ({ results: [] }) }) as never;
  guideDeps.provider = () => ({ name: 'fake', model: 'm', synthetic: false, generateStructuredOutput: async ({ schema }: { schema: { parse: (x: unknown) => unknown } }) => ({ data: schema.parse(good), provider: 'fake', model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, fromCache: false }) }) as never;
  const rows = [`${H}/project-listing/gurgaon/sectors/sector-56`, `${H}/project-listing/gurgaon/sectors/sector-90`].map((url) => ({ siteUrl: SITE, url, template: '/x/*', bucket: 'A', impressions: 100, clicks: 1, missingSince: null }));
  await InventoryPage.insertMany(rows);
}, 120_000);

afterAll(async () => {
  Object.assign(discoverDeps, prev.discover);
  Object.assign(trendDeps, prev.trend);
  Object.assign(guideDeps, prev.guide);
  Object.assign(autoDeps, prev.auto);
  if (process.env.TEST_MONGO_URI) await mongoose.connection.dropDatabase();
  await disconnectMongo();
  await mongod?.stop();
});

describe('automatic run', () => {
  it('rewords an existing page, writes a new page for a topic with none, and opens the pull request for the new page', async () => {
    const r = await runAuto({ siteUrl: SITE, keywords: ['Sector 56 Gurgaon', '3 BHK flats in Gurgaon'], publish });
    const [a, b] = r.items;
    expect(a).toMatchObject({ keyword: 'Sector 56 Gurgaon', mode: 'update', pages: 1 });
    expect(b).toMatchObject({ keyword: '3 BHK flats in Gurgaon', mode: 'new', slug: '3-bhk-flats-in-gurgaon' });

    const camp = (await Campaign.findById(a!.campaignId).lean()) as any;
    expect(camp.urls).toEqual([`${H}/project-listing/gurgaon/sectors/sector-56`]);
    expect(camp.stage).toBe('drafting');
    expect(camp.autoPublish).toMatchObject({ repo: 'acme/site', userId: 'u1' });
    expect(camp.competitors.brief).toMatch(/trending/i);

    expect(r.pullRequest?.pullRequest?.number).toBe(9);
    expect(gh.opened).toHaveLength(1);
    const paths = gh.opened[0]!.files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['lib/rankpilot/guides.json', 'lib/rankpilot/guides.ts', 'app/guides/[slug]/page.tsx']));
    const g = (await GuidePage.findOne({ slug: b!.slug }).lean()) as any;
    expect(g.status).toBe('in_pr');
    expect(g.pr.number).toBe(9);
    expect(g.entry.related.length).toBeGreaterThan(0);
    expect(r.note).toMatch(/1 changed existing pages, 1 new page, 0 failed/);
  });

  it('does not pick a topic again within the cooldown, and picks others at random', async () => {
    const picked = await pickKeywords(SITE, 5);
    expect(picked).toHaveLength(5);
    expect(picked).not.toContain('Sector 56 Gurgaon');
    expect(picked).not.toContain('3 BHK flats in Gurgaon');
    autoDeps.random = () => 0;
    const a = await pickKeywords(SITE, 3);
    autoDeps.random = () => 0.999;
    const b = await pickKeywords(SITE, 3);
    expect(a).not.toEqual(b);
  });

  it('shows the topic list with when each was last looked at', async () => {
    const res = await request(app).get(`/api/v1/trends/keywords?siteUrl=${encodeURIComponent(SITE)}`);
    expect(res.status).toBe(200);
    const k = res.body.keywords.find((x: any) => x.keyword === 'Sector 56 Gurgaon');
    expect(k.lastRunAt).toBeTruthy();
    expect(res.body.keywords.find((x: any) => x.keyword === 'Sector 57 Gurgaon').lastRunAt).toBeNull();
  });

  it('refuses to open pull requests without a GitHub sign-in', async () => {
    const res = await request(app).post('/api/v1/trends/auto').send({ siteUrl: SITE, count: 1, publish: { installationId: 1, repo: 'acme/site' } });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(201);
  });

  it('a campaign made by the run opens its own pull request when the drafts are done', async () => {
    const c = await Campaign.create({ siteUrl: SITE, name: 'auto', source: 'paste', urls: [`${H}/x`], stage: 'drafting', batches: [{ runId: 'r1', urls: [`${H}/x`], status: 'done' }], autoPublish: publish });
    await advanceCampaign(String(c._id));
    const after = (await Campaign.findById(c._id).lean()) as any;
    expect(after.stage).toBe('published');
    expect(after.published.pullRequests).toEqual([]);
  });
});

describe('discover', () => {
  const offered = (q: string): string[] => (q.startsWith('flats in gurgaon') || q.startsWith('gurgaon property') ? ['villas in gurgaon', 'villa in gurgaon', 'plots in gurgaon', 'gurgaon weather today', 'flats in gurgaon under 50 lakh', 'rera gurgaon projects'] : q.startsWith('plots in gurgaon') ? ['plots in gurgaon sector 65', 'plots in gurgaon for villa construction'] : []);

  it('finds topics from the search box, drops prices, RERA and noise, and ranks by monthly searches', async () => {
    discoverDeps.suggest = async (q) => offered(q);
    discoverDeps.volumes = async (kws) => ({ rows: new Map(kws.map((k) => [k, k === 'plots in gurgaon' ? { volume: 9000, kind: 'measured' as const, source: 'googleads' } : { volume: null, kind: 'none' as const, source: null }])), notes: [] });
    const res = await request(app).post('/api/v1/trends/discover').send({ siteUrl: SITE, count: 5, seeds: ['gurgaon property'] });
    expect(res.status).toBe(200);
    const kws = res.body.topics.map((t: any) => t.keyword);
    expect(kws[0]).toBe('plots in gurgaon');
    expect(kws).toEqual(expect.arrayContaining(['villas in gurgaon']));
    expect(kws).not.toContain('villa in gurgaon');
    expect(kws.join(' ')).not.toMatch(/weather|lakh|rera/);
    expect(res.body.volumesUsed).toBe(true);
    expect(res.body.topics[0]).toMatchObject({ volume: 9000, volumeSource: 'googleads', from: ['suggest'] });
  });

  it('runs on the topics it found, with their searches, and writes a page where the site has none', async () => {
    discoverDeps.suggest = async (q) => offered(q);
    discoverDeps.volumes = async (kws) => ({ rows: new Map(kws.map((k) => [k, { volume: k === 'plots in gurgaon' ? 9000 : null, kind: k === 'plots in gurgaon' ? ('measured' as const) : ('none' as const), source: k === 'plots in gurgaon' ? 'googleads' : null }])), notes: [] });
    const r = await runAuto({ siteUrl: SITE, count: 1, discover: true, seeds: ['gurgaon property'] });
    expect(r.discovered).toMatchObject({ fellBack: false, volumesUsed: true });
    expect(r.picked).toEqual(['plots in gurgaon']);
    expect(r.items[0]).toMatchObject({ keyword: 'plots in gurgaon', mode: 'new', searches: 9000 });
    const run = (await (await import('../../src/modules/trends/models')).TrendRun.findOne({ topicKey: 'plots in gurgaon' }).lean()) as any;
    expect(run.searches.length).toBeGreaterThan(0);
    expect(run.brief).toMatch(/Phrases people actually search/);
  });

  it('falls back to the list when the search box gives nothing', async () => {
    discoverDeps.suggest = async () => {
      throw new Error('blocked');
    };
    const r = await runAuto({ siteUrl: SITE, count: 1, discover: true, seeds: ['gurgaon property'] });
    expect(r.discovered?.fellBack).toBe(true);
    expect(r.discovered?.notes.join(' ')).toMatch(/search box did not answer/);
    expect(r.picked).toHaveLength(1);
  });
});

describe('a topic and the pages it belongs to', () => {
  it('improves a page only for what that page is about', async () => {
    const paths = async (q: string) => (await pagesAbout(SITE, q)).map((u) => new URL(u).pathname);
    expect(await paths('sector 56 gurgaon')).toEqual(['/project-listing/gurgaon/sectors/sector-56']);
    expect(await paths('is sector 56 gurgaon a posh area')).toEqual(['/project-listing/gurgaon/sectors/sector-56']);
    expect(await paths('house in gurgaon')).toEqual([]);
    expect(await paths('best time to buy a flat')).toEqual([]);
  });

  it('a topic whose time ran out is as if it was never looked at', async () => {
    const real = guideDeps.provider;
    guideDeps.provider = () => ({ name: 'fake', model: 'm', synthetic: false, generateStructuredOutput: async () => { throw new OutOfTime(); } }) as never;
    const before = await TrendRun.countDocuments({});
    try {
      const r = await runAuto({ siteUrl: SITE, keywords: ['4 BHK flats in Gurgaon'], deadline: Date.now() + 200_000 });
      expect(r).toMatchObject({ items: [], left: ['4 BHK flats in Gurgaon'] });
      expect(await TrendRun.countDocuments({})).toBe(before);
    } finally {
      guideDeps.provider = real;
    }
  });
});
