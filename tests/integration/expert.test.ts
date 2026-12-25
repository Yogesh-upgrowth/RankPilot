import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

const runs = vi.hoisted(() => [] as any[]);
vi.mock('../../src/modules/autopilot/services/autopilotService', async (orig) => ({ ...(await orig<Record<string, unknown>>()), startAutopilot: async (body: unknown) => `run-${runs.push(body)}` }));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { Campaign } from '../../src/modules/campaigns/models';
import { campaignDeps } from '../../src/modules/campaigns/service';
import { ExpertPage, ExpertStudy } from '../../src/modules/expert/models';
import { thinkDeps } from '../../src/modules/expert/services/think';
import { outageReport, uptimeDeps, watchSite } from '../../src/modules/expert/services/uptime';
import { expertView } from '../../src/modules/expert/services/view';
import { picks } from '../../src/modules/expert/services/act';
import { marketDeps } from '../../src/modules/expert/services/market';
import { runStudy } from '../../src/modules/expert/services/study';
import { clearInstallationTokens } from '../../src/modules/github/services/githubApi';
import { rollingDeps } from '../../src/modules/github/services/rollingService';
import { SeoChange } from '../../src/modules/results/models';
import { adoptOpen } from '../../src/modules/results/services/adopt';
import { restingPages, waitingFor } from '../../src/modules/results/services/ledger';
import { extractPage } from '../../src/modules/scraper/extractors';
import { GoogleSearchConsoleClient, gscRuntime, type QueryBody, type UrlInspection } from '../../src/modules/search-console/client/googleClient';
import { freeKeywordDeps } from '../../src/modules/seo-research/providers/freeKeywords';
import { enqueueSchedules } from '../../src/modules/system/services/schedules';
import { siteAbout } from '../../src/modules/trends/about';
import { pickKeywords, topicsToWrite } from '../../src/modules/trends/autorun';
import { buildGuidePrompt, disclosure } from '../../src/modules/trends/guides';
import { runScheduled, saveSchedule } from '../../src/modules/trends/scheduled';
import { inventoryDeps } from '../../src/modules/url-inventory/services/inventoryService';
import { InventoryPage } from '../../src/modules/url-inventory/models';
import { refreshInventory, siteInventoryDeps } from '../../src/modules/url-inventory/services/siteInventoryService';
import { hadTurn } from '../../src/modules/expert/services/act';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { Job } from '../../src/shared/jobs/queue';
import { FakeGitHub } from '../fake-github';
import { FILES, PAGES, SITE, connectFakeGitHub } from '../pr-site';

/**
 * The expert on a website that has nothing to do with real estate: it reads every page, asks Google, looks at the pages
 * that rank above it, gives every page a verdict and starts the work. Everything outside is a stand-in.
 */
const PROPERTY = 'sc-domain:acme.test';
const at = (path: string) => `${SITE}${path}`;
const filler = (n: number, about: string) => Array.from({ length: n }, (_, i) => `<p>${about} detail ${i}: hand made in Leeds from part ${i * 7} and checked by ${about} maker ${i * 3}.</p>`).join('');
const html = (h1: string, body: string, head = '') => `<html lang="en"><head><title>${h1} | Acme</title><meta property="og:site_name" content="Acme"><meta name="description" content="${h1} by Acme.">${head}</head><body><main><h1>${h1}</h1>${body}</main></body></html>`;

/** path -> what the page answers; `google` is what URL Inspection says */
const site: Record<string, { status?: number; body?: string; google?: string }> = {
  '/': { body: html('Acme lamps', filler(20, 'lamp') + '<a href="/homes/desk-lamp">Desk lamp</a>') },
  '/homes/desk-lamp': { body: html('Desk lamp', filler(20, 'desk lamp')) },
  '/homes/floor-lamp': { body: html('Floor lamp', filler(18, 'floor lamp')) },
  '/homes/wall-lamp': { body: html('Wall lamp', filler(16, 'wall lamp')) },
  '/homes/ship-lamp': { body: html('Ship lamp', filler(3, 'ship lamp')), google: 'Crawled - currently not indexed' },
  '/homes/hidden-lamp': { body: html('Hidden lamp', filler(9, 'hidden'), '<meta name="robots" content="noindex">') },
  '/homes/gone-lamp': { status: 404, body: '' },
  '/rates/bulb-watt-chart': { body: html('Bulb watt chart', `${filler(12, 'bulb')}<p>Our ship lamp takes the brightest bulb of all.</p>`) },
  '/rates/lumen-guide': { body: html('Lumen guide', filler(12, 'lumen')) },
  '/rates/lumen-help': { body: html('Lumen help', filler(11, 'lumens help')) },
  '/shops/york': { body: html('York shop', filler(10, 'york shop')) },
  '/shops/hull': { body: html('Hull shop', filler(10, 'hull shop')) },
};
const QUERIES: [string, string, number, number, number][] = [
  ['acme desk lamp', '/homes/desk-lamp', 900, 260, 1.2],
  ['wooden floor lamp', '/homes/floor-lamp', 1200, 20, 8],
  ['wall lamp with switch', '/homes/wall-lamp', 2000, 20, 5],
  ['watt chart', '/rates/bulb-watt-chart', 6000, 2, 3],
  ['how many lumens do i need for a room', '/rates/lumen-guide', 500, 5, 9],
  ['how many lumens do i need for a room', '/rates/lumen-help', 400, 1, 12],
  ['lamp repair near me', '/', 240, 0, 38],
];
class FakeGoogle extends GoogleSearchConsoleClient {
  down = false;
  override async accessToken() { return 'at'; }
  override async listSitemaps() { return [at('/sitemap.xml')]; }
  override async inspectUrl(_t: string, _s: string, url: string): Promise<UrlInspection> {
    asked.push(url);
    const g = site[new URL(url).pathname]?.google ?? 'Submitted and indexed';
    return { verdict: g.startsWith('Submitted') ? 'PASS' : 'NEUTRAL', coverageState: g, indexingState: null, robotsTxtState: null, pageFetchState: 'SUCCESSFUL', googleCanonical: null, userCanonical: null, lastCrawlTime: null } as UrlInspection;
  }
  override async query(_t: string, _s: string, b: QueryBody) {
    const r = (keys: string[], impressions: number, clicks: number, position = 0) => ({ keys, impressions, clicks, ctr: impressions ? clicks / impressions : 0, position });
    if (b.scope === 'generativeAi') return [r([at('/homes/desk-lamp')], 70, 4)];
    if (b.dimensions[0] === 'date') return Array.from({ length: 90 }, (_, i) => r([new Date(Date.parse(b.endDate) - i * 86_400_000).toISOString().slice(0, 10)], this.down && i < 9 ? 3 : 130, 4));
    if (b.dimensions[0] === 'country') return [r(['gbr'], 900, 9), r(['ind'], 10, 0)];
    if (b.dimensions[0] === 'query') return QUERIES.map(([query, p, i, c, pos]) => r([query, at(p)], i, c, pos));
    return [...new Set(QUERIES.map((x) => x[1]))].map((p) => { const own = QUERIES.filter((x) => x[1] === p); return r([at(p)], own.reduce((t, x) => t + x[2], 0), own.reduce((t, x) => t + x[3], 0), own[0]![4]); });
  }
}
const asked: string[] = [];
const google = new FakeGoogle();
const searches: { keyword: string; country: string }[] = [];
const rival = (name: string) => html(`${name} lamps compared`, `${filler(60, name)}<h2>Which lamp lasts longest?</h2><p>Ours.</p><h2>How bright should a lamp be?</h2><p>Bright.</p><h2>Is wood safe near a bulb?</h2><p>Yes.</p><h2>Care and cleaning</h2>${filler(5, 'care')}<table><tr><th>Lamp</th><th>Watt</th></tr><tr><td>A</td><td>5</td></tr><tr><td>B</td><td>7</td></tr><tr><td>C</td><td>9</td></tr></table>`);

let mongod: MongoMemoryServer;
let gh: FakeGitHub;
const real = { ...uptimeDeps };
const prev = { refresh: config.research.google.refreshToken, fetchText: inventoryDeps.fetchText, serp: campaignDeps.serp, scrape: campaignDeps.scrape, fetch: marketDeps.fetch, suggest: freeKeywordDeps.suggest, limit: config.auth.rateLimitMax };
const soon = () => Date.now() + 240_000;
const verdictOf = async (path: string) => (await ExpertPage.findOne({ siteUrl: PROPERTY, url: at(path) }).lean()) as any;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_expert_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  connectFakeGitHub();
  rollingDeps.waitMs = 20;
  config.auth.rateLimitMax = 0;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = google;
  siteInventoryDeps.pauseMs = 0;
  Object.assign(inventoryDeps, { sitemapPauseMs: 0, fetchText: async () => `<?xml version="1.0"?><urlset>${Object.keys(site).map((p) => `<url><loc>${at(p)}</loc></url>`).join('')}</urlset>` });
  marketDeps.fetch = async (url) => {
    if (url.includes('incidents.json')) return { status: 200, finalUrl: url, headers: {}, body: '[]' };
    if (url.endsWith('/robots.txt')) return { status: 200, finalUrl: url, headers: {}, body: 'User-agent: PerplexityBot\nDisallow: /\n' };
    const p = site[new URL(url).pathname]!;
    return { status: p.status ?? 200, finalUrl: url, headers: {}, body: p.body ?? '' };
  };
  campaignDeps.serp = () => ({ name: 'serper', getSearchResults: async (r: any) => {
    searches.push({ keyword: r.keyword, country: r.target.country });
    return { results: ['one', 'two', 'three'].map((n, i) => ({ position: i + 1, title: n, url: `https://${n}.test/lamps`, domain: `${n}.test`, snippet: null, type: 'organic' })) };
  } }) as never;
  campaignDeps.scrape = async (url) => extractPage({ html: url.startsWith(SITE) ? site[new URL(url).pathname]!.body! : rival(new URL(url).hostname.split('.')[0]!), requestedUrl: url, finalUrl: url, statusCode: 200, contentType: 'text/html', xRobotsTag: null, redirectChain: [] });
  freeKeywordDeps.suggest = (() => ({ suggest: async (q: string) => (q.toLowerCase().includes('hull') ? ['hull lamp shop', 'hull shop opening hours'] : q.includes('restoration') ? ['lamp restoration service leeds'] : [])  })) as never;
  clearInstallationTokens();
  gh = new FakeGitHub('acme/site', FILES);
  vi.stubGlobal('fetch', gh.fetch);
}, 120_000);
afterAll(async () => {
  config.research.google.refreshToken = prev.refresh;
  config.auth.rateLimitMax = prev.limit;
  inventoryDeps.fetchText = prev.fetchText;
  Object.assign(campaignDeps, { serp: prev.serp, scrape: prev.scrape });
  marketDeps.fetch = prev.fetch;
  freeKeywordDeps.suggest = prev.suggest;
  gscRuntime.client = new GoogleSearchConsoleClient();
  vi.unstubAllGlobals();
  gh.dispose();
  await disconnectMongo();
  await mongod?.stop();
});

describe('the expert, on any website', () => {
  it('studies the site in one go and gives every single page a verdict, a reason and a next step', async () => {
    expect(await runStudy(PROPERTY, soon())).toMatchObject({ done: true });
    const pages = (await ExpertPage.find({ siteUrl: PROPERTY }).lean()) as any[];
    expect(pages.map((p) => new URL(p.url).pathname).sort()).toEqual(Object.keys(site).sort());
    for (const p of pages) expect([p.url, p.why.length > 20, p.next.length > 10, ['rankpilot', 'you', 'developer', 'nobody'].includes(p.who)]).toEqual([p.url, true, true, true]);
    const v = Object.fromEntries(pages.map((p) => [new URL(p.url).pathname, p.verdict]));
    expect(v).toMatchObject({
      '/homes/desk-lamp': 'winning', '/homes/floor-lamp': 'improve', '/homes/wall-lamp': 'click', '/homes/ship-lamp': 'not_in_google', '/homes/hidden-lamp': 'fix', '/homes/gone-lamp': 'fix',
      '/rates/bulb-watt-chart': 'answered', '/rates/lumen-guide': 'improve', '/rates/lumen-help': 'merge', '/shops/york': 'quiet',
    });
    // nobody finds the Hull shop yet, but Google's suggestions say what people type
    expect((await verdictOf('/shops/hull'))).toMatchObject({ verdict: 'grow', focus: { query: 'hull lamp shop' } });
  });

  it('looks at the pages that rank above ours, in the country the visitors are in, and says what they have', async () => {
    expect(new Set(searches.map((s) => s.country))).toEqual(new Set(['GB']));
    expect(searches.map((s) => s.keyword)).toContain('wooden floor lamp');
    const floor = await verdictOf('/homes/floor-lamp');
    expect(floor.focus.query).toBe('wooden floor lamp');
    expect(floor.focus.add.join(' | ')).toMatch(/table.*pages above have it/i);
    expect(floor.next).toMatch(/what the winning pages have and this one does not/);
    const s = (await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any;
    expect(s.data.competitors.rivals.map((r: any) => r.domain)).toEqual(expect.arrayContaining(['one.test', 'two.test', 'three.test']));
    expect(s.data.topics.map((t: any) => t.topic)).toEqual(['lamp repair near me']);
    expect(s.data.ai).toMatchObject({ clicks: 4, impressions: 70 });
  });

  it('thinks the business through first: who pays, which searches bring them, and what else they ask, checked with Google', async () => {
    const s = (await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any;
    expect(s.data.strategy).toMatchObject({ by: 'rules', groups: expect.arrayContaining([expect.objectContaining({ words: 'watt chart', value: 0 })]) });
    let prompt = '';
    const before = thinkDeps.provider;
    thinkDeps.provider = () => ({ name: 'fake', model: 'fake-1', synthetic: false, generateText: async () => { throw new Error('unused'); }, generateStructuredOutput: async (req: any) => {
      prompt = req.prompt;
      const n = (words: string) => Number(new RegExp(`(\\d+)\\. ${words}:`).exec(req.prompt)?.[1]);
      return { data: req.schema.parse({ business: 'It makes and sells wooden lamps.', customers: 'People who furnish a home and want a lamp that lasts.', groups: [{ n: n('watt chart'), value: 0, why: 'they only want a figure' }, { n: n('wall lamp'), value: 3, why: 'about to choose a lamp' }], ideas: ['lamp restoration service', 'glass lamp museum'] }), provider: 'fake', model: 'fake-1', usage: { inputTokens: 1, outputTokens: 1 }, attempts: 1, fromCache: false };
    } }) as never;
    await runStudy(PROPERTY, soon());
    thinkDeps.provider = before;
    const t = (await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any;
    expect(t.data.strategy).toMatchObject({ by: 'ai', customers: expect.stringMatching(/furnish a home/) });
    expect(t.data.strategy.groups.find((g: any) => g.words === 'wall lamp')).toMatchObject({ value: 3, why: 'about to choose a lamp', impressions: 2000 });
    // no figure from Search Console leaves the house
    expect(prompt).toMatch(/wall lamp: wall lamp with switch/);
    expect(prompt).not.toMatch(/2,?000|1,?200|6,?000/);
    // an idea counts only once people really type it
    expect(t.data.strategy.ideas).toEqual([{ query: 'lamp restoration service', asked: true }, { query: 'glass lamp museum', asked: false }]);
    expect(t.data.topics.map((x: any) => x.topic)).toEqual(['lamp repair near me', 'lamp restoration service']);
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { 'data.strategy.ideas': [] } });
  });

  it('goes on where it stopped when the time is up, and does not ask Google for the same results twice', async () => {
    const before = searches.length;
    const first = await runStudy(PROPERTY, Date.now() + 45_000);
    expect(first.done).toBe(false);
    expect((await runStudy(PROPERTY, soon())).done).toBe(true);
    expect(searches.length).toBe(before);
  });

  it('goes on with the pages it may read when the firewall shuts others, and says which rule to change', async () => {
    const open = marketDeps.fetch;
    const tried: string[] = [];
    marketDeps.fetch = async (url) => {
      if (!url.startsWith(`${SITE}/homes/`)) return open(url);
      tried.push(url);
      return { status: 429, finalUrl: url, headers: { 'x-vercel-mitigated': 'challenge' }, body: 'Vercel Security Checkpoint' };
    };
    await ExpertPage.updateMany({ siteUrl: PROPERTY }, { $set: { readAt: null } });
    await runStudy(PROPERTY, soon());
    const s = (await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any;
    expect(s.refused).toMatchObject({ status: 429, check: true, parts: ['/homes'], all: false });
    expect(s.reads.slow).toBe(false); // it is not about speed
    expect(tried.length).toBeLessThanOrEqual(3);
    const p = (await picks(PROPERTY, 20))!;
    const kinds = (l: { url: string }[]) => [...new Set(l.map((x) => new URL(x.url).pathname.split('/')[1]))];
    expect(kinds(p.pages)).toContain('rates');
    expect(kinds(p.pages)).not.toContain('homes');
    expect(kinds(p.shut)).toEqual(['homes']);
    const need = ((await expertView(PROPERTY)) as any).needs.find((n: any) => n.id === 'firewall');
    expect(need.text).toMatch(/prove that it is no robot \(error 429\) on pages like \/homes\/.*RankPilotBot.*\d of them worth improving now.*OAI-SearchBot/);
    // Google itself comes by less and less: said before the views fall
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { 'data.crawl': { checked: 160, weeks: 4, recent: 26, before: 68, state: 'fading' }, outages: [{ from: '2026-12-12T10:00:00Z', to: '2026-12-13T09:36:00Z', status: 402 }] } });
    const crawl = ((await expertView(PROPERTY)) as any).needs.find((n: any) => n.id === 'crawl');
    expect(crawl.text).toMatch(/Of 160 pages, it last visited 26 in the past four weeks and 68 in the four weeks before.*did not answer for 24 hours/);
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { outages: [] } });
    // let in, everything is read again
    marketDeps.fetch = open;
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { 'refused.at': new Date(Date.now() - 86_400_000) } });
    await runStudy(PROPERTY, soon());
    expect(((await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any).refused).toBeNull();
    expect((await picks(PROPERTY, 20))!.shut).toEqual([]);
  });

  it('starts the work: the pages with the most to gain, each with its own needs, and links to the overlooked ones at once', async () => {
    await saveSchedule({ siteUrl: PROPERTY, installationId: 1, repo: 'acme/site', userId: 'u1', enabled: true });
    const out = await runScheduled({ deadline: Date.now() + 60_000 });
    expect(out).toMatchObject({ status: 'ran', note: expect.stringMatching(/pages are being improved, those with the most to gain first\. \d+ links to pages Google overlooks were added to pull request #101/) });
    const c = (await Campaign.findOne({ siteUrl: PROPERTY }).lean()) as any;
    const order = ((await ExpertPage.find({ siteUrl: PROPERTY, who: 'rankpilot' }).sort({ order: 1 }).lean()) as any[]).map((p) => p.url);
    expect(c.urls).toEqual(order);
    expect(c.autoPublish).toMatchObject({ repo: 'acme/site', userId: 'u1' });
    const focus = Object.fromEntries(runs[0].pageFocus.map((f: any) => [new URL(f.url).pathname, f.query]));
    expect(Object.keys(focus)).toHaveLength(runs[0].urls.length);
    expect(focus['/homes/floor-lamp'] ?? 'wooden floor lamp').toBe('wooden floor lamp');
    // the ship lamp is linked from pages Google shows; the weaker lumen page points to the stronger one
    const branch = gh.pull(101).head;
    const files = gh.changed(branch).filter((f) => f.startsWith(PAGES) && !f.includes('_readme')).map((f) => JSON.parse(gh.read(branch, f)!));
    const links = files.flatMap((f) => (f.links ?? []).map((l: any) => `${f.path} -> ${l.href}`));
    expect(links).toContain('/rates/lumen-help -> /rates/lumen-guide');
    // first from the page that talks about it without a link, although nobody clicks that page itself
    expect(links).toContain('/rates/bulb-watt-chart -> /homes/ship-lamp');
    // links alone neither block a page nor fill the pull request
    expect((await waitingFor(PROPERTY)).pages).toBe(0);
    expect((await restingPages(PROPERTY)).size).toBe(0);
    // the next turn, still before the next look at the site, does not take the same pages again
    expect(await runScheduled({ deadline: Date.now() + 60_000 })).toMatchObject({ note: expect.stringMatching(/Every page RankPilot can improve is being worked on/) });
    expect(await Campaign.countDocuments({ siteUrl: PROPERTY })).toBe(1);
    // unless RankPilot took back what it proposed there: then the page is free again
    expect(await hadTurn(PROPERTY)).toContain('/homes/floor-lamp');
    const back = await SeoChange.create({ siteUrl: PROPERTY, host: 'x', installationId: 1, repo: 'acme/site', base: 'main', pageUrl: `${c.urls[0]}`, path: '/homes/floor-lamp', pr: { number: 1, url: 'u' }, changes: [], status: 'withdrawn', openedAt: new Date(), closedAt: new Date() });
    expect(await hadTurn(PROPERTY)).not.toContain('/homes/floor-lamp');
    await SeoChange.deleteOne({ _id: back._id });
    // nor does the one after it: every page is being worked on
    await runStudy(PROPERTY, soon());
    expect((await verdictOf('/homes/floor-lamp'))).toMatchObject({ verdict: 'working', before: 'improve' });
    expect(await runScheduled({ deadline: Date.now() + 60_000 })).toMatchObject({ note: expect.stringMatching(/Every page RankPilot can improve is being worked on/) });
  });

  it('writes missing pages in a turn of their own when the time does not reach', async () => {
    await saveSchedule({ siteUrl: PROPERTY, installationId: 1, repo: 'acme/site', userId: 'u1', enabled: true });
    const topics = ((await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any).data.topics;
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { 'data.topics': [{ topic: 'reading lamp for bed', impressions: 900 }] } });
    const campaigns = await Campaign.countDocuments({});
    expect(await runScheduled({ deadline: Date.now() + 60_000 })).toMatchObject({ note: expect.stringMatching(/One new page is written next\.$/) });
    expect(await Job.findOne({ kind: 'trends.topics' }).lean()).toMatchObject({ status: 'queued' });
    // that turn only writes new pages; with too little time the topic keeps its place
    expect(await runScheduled({ topicsOnly: true, deadline: Date.now() + 60_000 })).toMatchObject({ keywords: [], note: expect.stringMatching(/No time was left for 1 more/) });
    expect(await Campaign.countDocuments({})).toBe(campaigns);
    await Job.deleteMany({ kind: 'trends.topics' });
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { 'data.topics': topics } });
  });

  it('shows it all through the API, with what only a person can do', async () => {
    const app = createApp();
    const v = (await request(app).get(`/api/v1/expert?siteUrl=${PROPERTY}`).expect(200)).body;
    expect(v.study).toMatchObject({ stage: 'done', headline: expect.stringMatching(/^All 12 pages were judged/), profile: { name: 'Acme', country: 'GB' } });
    expect(v.needs.map((n: any) => n.id)).toEqual(expect.arrayContaining(['bots', 'fixes']));
    expect(v.needs.find((n: any) => n.id === 'bots').text).toMatch(/PerplexityBot/);
    const list = (await request(app).get(`/api/v1/expert/pages?siteUrl=${PROPERTY}&verdict=fix`).expect(200)).body;
    expect(list.total).toBe(2);
    expect(list.rows[0]).toMatchObject({ who: 'developer' });
    expect((await request(app).get(`/api/v1/expert/pages?siteUrl=${PROPERTY}&search=york`).expect(200)).body.rows).toHaveLength(1);
    await request(app).get('/api/v1/expert/pages?siteUrl=x&verdict=best').expect(400);
    expect((await request(app).get('/api/v1/expert?siteUrl=sc-domain:other.test').expect(200)).body.study).toBeNull();
  });

  it('when Google stops showing the whole site: says so first, keeps wording as it is, and adds no new pages', async () => {
    await Campaign.deleteMany({});
    google.down = true;
    await runStudy(PROPERTY, soon());
    const v = (await request(createApp()).get(`/api/v1/expert?siteUrl=${PROPERTY}`).expect(200)).body;
    expect(v.study.headline).toMatch(/^Google shows the whole site almost not at all since .*: about 130 views a day before, 3 now\. That comes first/);
    expect(v.needs[0]).toMatchObject({ id: 'health', text: expect.stringMatching(/Manual actions, Security issues and Removals/) });
    const p = (await picks(PROPERTY, 20))!;
    expect(p.hold.map((h) => h.change)).toEqual(['replace_title', 'replace_meta_description']);
    expect(p.pages.map((x) => x.verdict)).not.toContain('click');
    expect(p.pages.length).toBeGreaterThan(3);
    expect(await topicsToWrite(PROPERTY, 3)).toEqual([]);
    google.down = false;
    await runStudy(PROPERTY, soon());
    expect((await topicsToWrite(PROPERTY, 3)).map((t) => t.keyword)).toEqual(['lamp repair near me']);
    // what is written about, and for whom, comes from this site and not from the one RankPilot was first made for
    expect(await pickKeywords(PROPERTY, 3)).toEqual(['lamp repair near me']);
    const about = await siteAbout(PROPERTY);
    expect(about).toMatchObject({ name: 'Acme', property: false });
    expect(['brass lamp repair', 'flats in gurgaon', 'lamp price list'].map(about.fits)).toEqual([true, false, false]);
    expect(buildGuidePrompt({ topic: 'lamp repair', kind: 'other', brief: '', tags: [], questions: [], related: [], takenSlugs: [], site: about } as never)).toMatch(/Acme: Acme lamps/);
    expect(disclosure(about.name)).toMatch(/approved by the Acme team/);
  });

  it('learns: a kind of change that did harm here is not made again', async () => {
    const change = (i: number, verdict: string) => ({ siteUrl: PROPERTY, host: 'acme.test', installationId: 1, repo: 'acme/site', base: 'main', pageUrl: at(`/old/${i}`), path: `/old/${i}`, pr: { number: 9, url: 'x', branch: 'b' }, status: 'measured', openedAt: new Date('2026-01-01'), mergedAt: new Date('2026-01-01'), liveAt: new Date('2026-01-01'), changes: [{ changeId: 'c', type: 'replace_h1', before: null, after: 'x' }], checkpoints: [{ days: 28, verdict, text: '' }] });
    await SeoChange.insertMany(['worse', 'worse', 'worse', 'worse', 'better', 'no_clear_change'].map((v, i) => change(i, v)));
    await runStudy(PROPERTY, soon());
    expect((await picks(PROPERTY, 5))!.hold).toEqual([{ change: 'replace_h1', why: 'it did worse on 4 pages of this site and better on 1' }]);
    await SeoChange.deleteMany({ 'pr.number': 9 });
  });

  it('an older pull request joins the ledger: its page is left alone until someone answers', async () => {
    const files = { [`${PAGES}homes.wall-lamp.json`]: `${JSON.stringify({ path: '/homes/wall-lamp', title: 'Wall lamp with a switch' })}\n` };
    gh.git(['update-ref', 'refs/heads/rankpilot/old-1', gh.commit(files, 'Old change', [gh.head('main')])]);
    gh.pulls.push({ number: 102, state: 'open', merged: false, merged_at: null, merge_commit_sha: null, head: 'rankpilot/old-1', base: 'main', title: 'Old change', body: '', headSha: null });
    expect(await adoptOpen({ installationId: 1, repo: 'acme/site', siteUrl: PROPERTY })).toBe(1);
    expect(await adoptOpen({ installationId: 1, repo: 'acme/site', siteUrl: PROPERTY })).toBe(0);
    expect([...(await restingPages(PROPERTY)).keys()]).toEqual(['/homes/wall-lamp']);
    await runStudy(PROPERTY, soon());
    expect(await verdictOf('/homes/wall-lamp')).toMatchObject({ verdict: 'working', who: 'you', why: expect.stringMatching(/waited in pull request #102/) });
  });

  it('a page that was just changed is looked up in Google again before all others', async () => {
    await InventoryPage.updateMany({ siteUrl: PROPERTY }, { $set: { inspectedAt: new Date() } });
    await InventoryPage.updateOne({ siteUrl: PROPERTY, url: at('/shops/york') }, { $set: { inspectedAt: null } });
    asked.length = 0;
    await refreshInventory(PROPERTY, soon());
    expect(asked).toEqual([at('/shops/york')]);
  });

  it('works without Search Console and with a firewall in the way, and says what is missing', async () => {
    config.research.google.refreshToken = undefined as never;
    const open = marketDeps.fetch;
    marketDeps.fetch = async (url) => (url.startsWith(SITE) && !url.endsWith('robots.txt') ? { status: 429, finalUrl: url, headers: {}, body: 'checkpoint' } : open(url));
    const other = `${SITE}/`;
    expect((await runStudy(other, soon())).done).toBe(true);
    const v = (await request(createApp()).get(`/api/v1/expert?siteUrl=${encodeURIComponent(other)}`).expect(200)).body;
    expect(v.study.totals).toMatchObject({ pages: 12, connected: false, read: 0 });
    expect(v.study.headline).toMatch(/Without Search Console/);
    expect(v.needs.map((n: any) => n.id)).toEqual(expect.arrayContaining(['gsc', 'firewall', 'auto']));
    marketDeps.fetch = open;
    config.research.google.refreshToken = 'rt';
  });

  it('notices within minutes that the website is away, says so before anything else, and blames no page for it', async () => {
    const open = marketDeps.fetch;
    const clock = Date.parse('2026-12-12T20:00:00Z');
    let now = clock;
    let answers: number[] = [];
    Object.assign(uptimeDeps, { now: () => now, again: async () => undefined });
    marketDeps.fetch = async (url) => (url.startsWith(SITE) && !url.endsWith('robots.txt') ? { status: answers.length > 1 ? answers.shift()! : answers[0]!, finalUrl: url, headers: {}, body: '' } : open(url));
    // one bad answer is no outage
    answers = [503, 200];
    expect(await watchSite(PROPERTY)).toEqual({ down: false, status: 200 });
    expect((await expertView(PROPERTY) as any).needs.map((n: any) => n.id)).not.toContain('away');
    answers = [402];
    await watchSite(PROPERTY);
    now = clock + 15 * 60_000;
    expect(await watchSite(PROPERTY)).toEqual({ down: true, status: 402 });
    expect(outageReport([{ from: new Date(clock), to: null, status: 402 }], now)!.text).toMatch(/Bring the website back first: it answers with error 402 since 12 December.*budget is used up/);
    // a study in that time judges no page by the error
    const before = await verdictOf('/homes/desk-lamp');
    await ExpertPage.updateMany({ siteUrl: PROPERTY }, { $set: { readAt: null } });
    await runStudy(PROPERTY, soon());
    expect(await verdictOf('/homes/desk-lamp')).toMatchObject({ verdict: before.verdict, read: { status: 200 } });
    // back again: the record stays, as advice
    marketDeps.fetch = open;
    now = clock + 23.6 * 3_600_000;
    await watchSite(PROPERTY);
    const s = (await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any;
    expect(s.outages).toEqual([{ from: new Date(clock), to: new Date(now), status: 402 }]);
    expect(outageReport(s.outages, now + 86_400_000)).toEqual({ now: null, text: expect.stringMatching(/away once, 24 hours in all, the longest from 12 December/) });
    expect(outageReport(s.outages, now + 40 * 86_400_000)).toBeNull();
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { outages: [{ from: new Date(Date.now() - 3_600_000), to: null, status: 503 }] } });
    const v = (await expertView(PROPERTY)) as any;
    expect(v.study.headline).toMatch(/^Your website is away since .* it answers with error 503\. /);
    expect(v.needs[0]).toMatchObject({ id: 'away', where: 'Your host' });
    await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { outages: [] } });
    Object.assign(uptimeDeps, real);
  });

  it('goes slower when the website says "too many", and only then gives up', async () => {
    const open = marketDeps.fetch;
    let busy = 1;
    marketDeps.fetch = async (url) => (url.startsWith(SITE) && !url.endsWith('robots.txt') && busy-- > 0 ? { status: 429, finalUrl: url, headers: { 'retry-after': '1' }, body: '' } : open(url));
    const again = async () => {
      await ExpertPage.updateMany({ siteUrl: PROPERTY }, { $set: { readAt: null } });
      await ExpertStudy.updateOne({ siteUrl: PROPERTY }, { $set: { refused: null, 'reads.n': 0 } });
      await runStudy(PROPERTY, soon());
      return (await ExpertStudy.findOne({ siteUrl: PROPERTY }).lean()) as any;
    };
    expect(await again()).toMatchObject({ refused: null, reads: { n: 12, slow: true } });
    busy = 100;
    expect((await again()).refused).toMatchObject({ status: 429 });
    expect(busy).toBeGreaterThan(90); // a few tries, not a hundred
    marketDeps.fetch = open;
    await again();
  });

  it('is on for every attached site by itself, once a day', async () => {
    await Job.deleteMany({});
    const noon = Date.UTC(2027, 0, 5, 12);
    await enqueueSchedules(noon);
    await enqueueSchedules(noon + 3_600_000);
    expect(await Job.countDocuments({ kind: 'expert.study', 'payload.siteUrl': PROPERTY })).toBe(1);
  });
});
