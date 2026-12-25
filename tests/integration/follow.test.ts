import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { Campaign } from '../../src/modules/campaigns/models';
import { notifyDeps, pingIndexNow } from '../../src/modules/campaigns/notify';
import '../../src/modules/campaigns/service';
import { GithubRepoSettings, GithubRollingPr } from '../../src/modules/github/models';
import { clearInstallationTokens } from '../../src/modules/github/services/githubApi';
import { publishGuides } from '../../src/modules/github/services/guidePublishService';
import { publishHandoff, type HandoffPublishInput } from '../../src/modules/github/services/publishService';
import { MAX_PAGES_PER_PR, rollingDeps } from '../../src/modules/github/services/rollingService';
import { HandoffDoc } from '../../src/modules/handoff/models';
import { ImpactDoc } from '../../src/modules/impact-tracker/models';
import { SeoChange } from '../../src/modules/results/models';
import { dueAt, followChanges, followDeps, windowsFor } from '../../src/modules/results/services/follow';
import { DAY, restingPages } from '../../src/modules/results/services/ledger';
import { liveDeps } from '../../src/modules/results/services/livePage';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow, type QueryBody, type UrlInspection } from '../../src/modules/search-console/client/googleClient';
import { GuidePage } from '../../src/modules/trends/models';
import '../../src/modules/trends/autorun';
import { InventoryPage } from '../../src/modules/url-inventory/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { FakeGitHub } from '../fake-github';
import { FILES, PAGES, SITE, connectFakeGitHub, pack, type Change } from '../pr-site';

/**
 * What happens to a change after its pull request is opened, without anyone asking: the merge is noticed, the live page
 * is checked, search engines are told only then, and the results are read next to pages nobody changed.
 */
const PROPERTY = 'sc-domain:acme.test';
let mongod: MongoMemoryServer;
let gh: FakeGitHub;
let clock = Date.now();
/** what the live website answers, by path */
let web: Record<string, { status?: number; title?: string; body?: string; to?: string }> = {};
/** Search Console: clicks and views per path for a period */
let google: (path: string, period: [string, string]) => { clicks: number; impressions: number } | null = () => null;
let queries: QueryBody[] = [];
/** URL Inspection: the pages asked about, and Google's last visit it reports */
let inspected: string[] = [];
let lastCrawlTime: string | null = null;
let sent: { url: string; body: any }[] = [];
const prev = { refresh: config.research.google.refreshToken, key: config.discovery.indexNowKey, notify: notifyDeps.fetch, scope: notifyDeps.grantedScope, live: liveDeps.fetch };

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async inspectUrl(_t: string, _s: string, url: string): Promise<UrlInspection> {
    inspected.push(new URL(url).pathname);
    return { verdict: 'PASS', coverageState: 'Submitted and indexed', indexingState: null, robotsTxtState: null, pageFetchState: null, googleCanonical: null, userCanonical: null, lastCrawlTime };
  }
  override async query(_t: string, _s: string, b: QueryBody): Promise<GscRow[]> {
    queries.push(b);
    return ['/homes/a', '/homes/b', ...Array.from({ length: 12 }, (_, i) => `/homes/other-${i}`), '/about'].flatMap((p) => {
      const r = google(p, [b.startDate, b.endDate]);
      return r ? [{ keys: [`${SITE}${p}`], clicks: r.clicks, impressions: r.impressions, ctr: r.clicks / r.impressions, position: 8 }] : [];
    });
  }
}
const publish = async (pages: Record<string, Change[]>, over: Partial<HandoffPublishInput> = {}) => publishHandoff({ userId: 'u', handoffId: await pack(pages), installationId: 1, repo: 'acme/site', dryRun: false, source: { kind: 'campaign', id: 'c1' }, ...over });
const row = async (path: string) => (await SeoChange.findOne({ path }).sort({ openedAt: -1 }).lean())!;
const decisions = async (id: string) => ((await HandoffDoc.findById(id).lean())!.report as any).pages.flatMap((p: any) => p.changes.map((c: any) => `${new URL(p.pageUrl).pathname} ${c.decision}`));
/** time passes, then the follow job runs */
const later = async (ms: number) => {
  clock += ms;
  return followChanges();
};
const MIN = 60_000;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_follow_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  connectFakeGitHub();
  rollingDeps.waitMs = 20;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  followDeps.now = () => clock;
  liveDeps.fetch = async (url) => {
    const p = web[new URL(url).pathname] ?? { status: 404 };
    return { status: p.status ?? 200, finalUrl: p.to ? new URL(p.to, url).toString() : url, body: `<html><head><title>${p.title ?? ''}</title></head><body>${p.body ?? ''}</body></html>` };
  };
  notifyDeps.grantedScope = async () => null;
});
afterAll(async () => {
  Object.assign(notifyDeps, { fetch: prev.notify, grantedScope: prev.scope });
  liveDeps.fetch = prev.live;
  config.research.google.refreshToken = prev.refresh;
  config.discovery.indexNowKey = prev.key;
  await disconnectMongo();
  await mongod?.stop();
});
beforeEach(async () => {
  clearInstallationTokens();
  gh = new FakeGitHub('acme/site', FILES);
  gh.now = () => new Date(clock);
  vi.stubGlobal('fetch', gh.fetch);
  clock = Date.now();
  web = {};
  google = () => null;
  queries = [];
  inspected = [];
  lastCrawlTime = null;
  sent = [];
  notifyDeps.fetch = async (url, init) => {
    sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response('{}', { status: 200 });
  };
  config.discovery.indexNowKey = 'key-1';
  await Promise.all([SeoChange, GithubRollingPr, GithubRepoSettings, HandoffDoc, ImpactDoc, InventoryPage, Campaign, GuidePage].map((m) => m.deleteMany({})));
});
afterEach(() => {
  vi.unstubAllGlobals();
  gh.dispose();
});

describe('a website whose pages are plain files', () => {
  const page = (title: string, h1: string) => `<!doctype html>\n<html>\n<head>\n  <title>${title}</title>\n</head>\n<body>\n<main>\n<h1>${h1}</h1>\n</main>\n</body>\n</html>\n`;
  it('changes the pages themselves, in one pull request, follows them to the live site and tells Bing without any setting', async () => {
    gh.dispose();
    gh = new FakeGitHub('acme/site', { 'index.html': page('Acme', 'Acme lamps'), 'lamps.html': page('Lamps | Acme', 'Lamps'), 'site.css': 'main{}' });
    gh.now = () => new Date(clock);
    vi.stubGlobal('fetch', gh.fetch);
    config.discovery.indexNowKey = undefined;
    notifyDeps.fetch = async (url, init) => {
      if (url === `${SITE}/rankpilot-indexnow.txt`) return new Response(gh.read('main', 'rankpilot-indexnow.txt'), { status: 200 });
      sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response('{}', { status: 200 });
    };
    const first = await publish({ '/lamps.html': [{ before: 'Lamps | Acme', after: 'Oak lamps | Acme' }, { type: 'insert_section', after: '## Which bulb fits?\nE27 fits all.' }], '/gone': [{ after: 'x' }] });
    expect(first).toMatchObject({ pullRequest: { number: 101 }, files: ['lamps.html', 'rankpilot-indexnow.txt'], counts: { applied: 2 } });
    const second = await publish({ '/': [{ type: 'replace_meta_description', after: 'Lamps made in York.' }] });
    expect(second).toMatchObject({ pullRequest: { number: 101 }, files: ['index.html'] });
    const pr = gh.pull(101);
    expect(gh.changed(pr.head)).toEqual(['index.html', 'lamps.html', 'rankpilot-indexnow.txt']);
    for (const words of ['Oak lamps | Acme', 'Lamps made in York.', '[Edit the page](https://github.com/acme/site/edit/', 'between two “rankpilot” comments', '`rankpilot-indexnow.txt` (added once) holds a public code']) expect(pr.body).toContain(words);
    expect(pr.body).not.toContain('lib/rankpilot');

    // a person takes the new text out again before merging; the title stays
    gh.person.edit(pr.head, { 'lamps.html': gh.read(pr.head, 'lamps.html')!.replace(/<!-- rankpilot[\s\S]*\/rankpilot -->\n/, '') });
    gh.person.merge(101);
    web['/lamps.html'] = { title: 'Oak lamps | Acme' };
    expect(await later(MIN)).toMatchObject({ merged: 1 });
    expect((await row('/lamps.html')).changes.map((c: any) => c.type)).toEqual(['replace_title']);
    expect(await later(20 * MIN)).toMatchObject({ live: 1 });
    expect(sent.map((x) => x.body)).toEqual([{ host: 'www.acme.test', key: expect.stringMatching(/^[0-9a-f]{32}$/), keyLocation: `${SITE}/rankpilot-indexnow.txt`, urlList: [`${SITE}/lamps.html`] }]);
  });
  it('says what is missing when a website shows no key yet', async () => {
    config.discovery.indexNowKey = undefined;
    notifyDeps.fetch = async () => new Response('Not found', { status: 404 });
    expect(await pingIndexNow([`${SITE}/homes/a`])).toMatchObject({ status: 'skipped', detail: expect.stringMatching(/next pull request adds one/) });
  });
});

describe('after the merge', () => {
  it('notices the merge, checks the live page, and only then tells search engines', async () => {
    const id = await pack({ '/homes/a': [{ after: 'Better homes in A | Acme' }] });
    await publish({}, { handoffId: id });
    await InventoryPage.create({ siteUrl: PROPERTY, url: `${SITE}/homes/a`, template: '/homes/*', inspected: true, inspectedAt: new Date(clock) });
    expect(await followChanges()).toMatchObject({ pullRequests: 1, merged: 0, live: 0 });
    expect((await row('/homes/a')).status).toBe('in_pr');

    gh.person.merge(101);
    web['/homes/a'] = { title: 'Homes | Acme' }; // the host is still building
    expect(await later(MIN)).toMatchObject({ merged: 1, live: 0 });
    expect(await decisions(id)).toEqual(['/homes/a published']);
    expect(await ImpactDoc.countDocuments({ handoffId: id })).toBe(1); // counted from the merge, not from the pull request
    expect(await row('/homes/a')).toMatchObject({ status: 'merged', expect: { title: 'Better homes in A | Acme' }, liveAt: null });
    expect(await later(5 * MIN)).toMatchObject({ live: 0 });
    expect((await row('/homes/a')).live).toMatchObject({ ok: false, problems: ['The title is still "Homes | Acme".'] });
    expect(sent).toEqual([]);

    web['/homes/a'] = { title: 'Better homes in A | Acme' };
    expect(await later(11 * MIN)).toMatchObject({ live: 1 });
    const r = await row('/homes/a');
    expect(r).toMatchObject({ status: 'live', liveAt: new Date(clock) });
    expect(sent).toEqual([{ url: 'https://api.indexnow.org/indexnow', body: expect.objectContaining({ urlList: [`${SITE}/homes/a`] }) }]);
    expect(r.told.steps.map((s: any) => [s.id, s.status])).toEqual([['indexnow', 'done'], ['sitemap', 'skipped'], ['inspect', 'done']]);
    expect((await InventoryPage.findOne({}).lean())!.inspectedAt).toBeNull(); // first in line for the next look at Google
    // nothing is done twice
    expect(await later(20 * MIN)).toMatchObject({ pullRequests: 0, merged: 0, live: 0 });
    expect(sent).toHaveLength(1);
  });

  it('checks added text word for word, also when bold words and links split it', async () => {
    await publish({ '/homes/a': [{ type: 'insert_section', after: 'Sector 57 has **four** schools and [a park](/homes/b).' }] });
    gh.person.merge(101);
    web['/homes/a'] = { body: '<main>Homes</main><section><p>Sector 57 has <strong>four</strong> schools and <a href="/homes/b">a park</a>.</p></section>' };
    expect(await later(6 * MIN)).toMatchObject({ merged: 1, live: 1 });
  });

  it('takes what really landed: a page a person left out rests, an edited title is the one checked', async () => {
    const id = await pack({ '/homes/a': [{ after: 'A | Acme' }], '/homes/b': [{ after: 'B | Acme' }] });
    await publish({}, { handoffId: id });
    const p = gh.pull(101);
    gh.person.edit(p.head, { [`${PAGES}homes.a.json`]: null, [`${PAGES}homes.b.json`]: '{ "path": "/homes/b", "title": "B in better words" }\n' });
    gh.person.merge(101);
    web['/homes/b'] = { title: 'B in better words | Acme' };
    expect(await later(6 * MIN)).toMatchObject({ merged: 1, live: 1 });
    expect(await row('/homes/a')).toMatchObject({ status: 'left_out' });
    expect(await row('/homes/b')).toMatchObject({ status: 'live', changes: [expect.objectContaining({ after: 'B in better words | Acme' })] });
    expect((await decisions(id)).sort()).toEqual(['/homes/a skipped', '/homes/b published']);
    expect([...(await restingPages(PROPERTY)).keys()].sort()).toEqual(['/homes/a', '/homes/b']);
  });

  it('does not say that a change is missing when the site never let it look', async () => {
    await publish({ '/homes/a': [{ after: 'A | Acme' }] });
    gh.person.merge(101);
    web['/homes/a'] = { status: 429 };
    await later(6 * MIN);
    expect(await row('/homes/a')).toMatchObject({ status: 'merged' });
    for (let i = 0; i < 8; i++) await later(2 * DAY);
    expect(await row('/homes/a')).toMatchObject({ status: expect.stringMatching(/^(live|measured)$/), note: expect.stringMatching(/refused to show the page to RankPilot \(429\). The change was merged \d+ days ago, so it is counted as live/) });
  });

  it('says so when a page never shows the change', async () => {
    await publish({ '/homes/a': [{ after: 'A | Acme' }] });
    gh.person.merge(101);
    web['/homes/a'] = { title: 'Homes | Acme' };
    await later(6 * MIN);
    for (let i = 0; i < 8; i++) await later(2 * DAY);
    expect(await row('/homes/a')).toMatchObject({ status: 'not_live', note: expect.stringMatching(/does not show the change \d+ days after the merge. The title is still "Homes \| Acme"/) });
    expect(sent).toEqual([]);
  });

  it('a page that now redirects or is gone is not called live', async () => {
    await publish({ '/homes/a': [{ type: 'insert_link', after: 'See [B](/homes/b).' }], '/homes/b': [{ type: 'insert_link', after: 'See [A](/homes/a).' }] });
    gh.person.merge(101);
    web['/homes/a'] = { to: '/' };
    expect(await later(6 * MIN)).toMatchObject({ live: 0 });
    expect((await row('/homes/a')).live.problems).toEqual(['The page sends visitors to /.']);
    expect((await row('/homes/b')).live.problems).toEqual(['The page answers 404.']);
  });

  it('when the website turns RankPilot away, the finished deployment of that commit counts', async () => {
    await publish({ '/homes/a': [{ after: 'A | Acme' }] });
    gh.person.merge(101);
    web['/homes/a'] = { status: 429 };
    expect(await later(6 * MIN)).toMatchObject({ live: 0 });
    gh.production.set(gh.pull(101).merge_commit_sha!, 'success');
    expect(await later(11 * MIN)).toMatchObject({ live: 1 });
    expect(await row('/homes/a')).toMatchObject({ status: 'live', note: expect.stringMatching(/refused to show the page to RankPilot \(429\).*counted as live/) });
  });
});

describe('after a pull request is closed', () => {
  it('the pages rest and the pack knows it', async () => {
    const id = await pack({ '/homes/a': [{ after: 'A | Acme' }] });
    await publish({}, { handoffId: id });
    gh.person.close(101);
    expect(await later(MIN)).toMatchObject({ closed: 1 });
    expect(await row('/homes/a')).toMatchObject({ status: 'closed' });
    expect(await decisions(id)).toEqual(['/homes/a skipped']);
    expect((await publish({ '/homes/a': [{ after: 'Again | Acme' }] })).reason).toMatch(/declined its last change/);
    clock = Date.now();
  });
});

describe('while it waits', () => {
  it('clears a conflict by itself, and notes pages a person took out', async () => {
    await publish({ '/homes/a': [{ after: 'A | Acme' }], '/rates/x': [{ after: 'X | Acme' }] });
    const p = gh.pull(101);
    gh.person.edit(p.head, { [`${PAGES}rates.x.json`]: null });
    gh.person.edit('main', { 'app/homes/[slug]/page.tsx': FILES['app/homes/[slug]/page.tsx'].replace('return <main>Homes</main>;\n}', 'return <main>Better homes</main>;\n}\n\nexport const revalidate = 60;') });
    expect(gh.mergeable(p)).toBe(false);
    expect(await later(MIN)).toMatchObject({ repaired: 1 });
    expect(gh.mergeable(p)).toBe(true);
    expect(await row('/rates/x')).toMatchObject({ status: 'left_out' });
    expect((await GithubRollingPr.findOne({}).lean())!.state).toMatchObject({ note: expect.stringMatching(/Brought up to date with main/) });
  });

  it('adds the batches that were waiting for room as soon as the pull request is merged', async () => {
    await publish(Object.fromEntries(Array.from({ length: MAX_PAGES_PER_PR }, (_, i) => [`/homes/unit-${i}`, [{ after: `Unit ${i} | Acme` }]])));
    const id = await pack({ '/homes/late': [{ after: 'Late | Acme' }] });
    await Campaign.create({ siteUrl: PROPERTY, name: 'Waiting', source: 'paste', urls: [`${SITE}/homes/late`], stage: 'published', batches: [{ handoffId: id, waiting: true }], publishWith: { installationId: 1, repo: 'acme/site', userId: 'u', readBy: 'alice' } });
    gh.person.merge(101);
    await later(MIN);
    expect(gh.pulls).toHaveLength(2);
    expect(gh.pull(102).body).toContain('/homes/late');
    expect((await Campaign.findOne({}).lean())!.batches[0]).toMatchObject({ waiting: false, publishedPr: { number: 102 } });
    expect(await row('/homes/late')).toMatchObject({ status: 'in_pr', readBy: 'alice' });
  });

  it('goes on with the rest when GitHub fails, and never throws', async () => {
    await publish({ '/homes/a': [{ after: 'A | Acme' }] });
    gh.before = (method, at) => (at.endsWith('/pulls/101') ? new Response('{"message":"down"}', { status: 500 }) : undefined);
    const out = await later(MIN);
    expect(out.notes.join(' ')).toMatch(/Pull request #101 on acme\/site could not be read/);
    expect((await row('/homes/a')).status).toBe('in_pr');
  });
});

describe('Google and the results', () => {
  const goLive = async (pages: Record<string, Change[]>) => {
    await publish(pages);
    gh.person.merge(101);
    for (const p of Object.keys(pages)) web[p] = { title: `${p.slice(-1).toUpperCase()} | Acme` };
    await later(6 * MIN);
    return new Date((await row(Object.keys(pages)[0]!)).liveAt);
  };

  it('asks Google twice a day whether it has read the new version, and stops once it has', async () => {
    lastCrawlTime = '2026-01-01T00:00:00Z'; // before the change
    const live = await goLive({ '/homes/a': [{ after: 'A | Acme' }] });
    expect(inspected).toEqual(['/homes/a']);
    await later(3600_000);
    expect(inspected).toHaveLength(1); // asked an hour ago
    const visit = new Date(live.getTime() + 3 * 3600_000);
    lastCrawlTime = visit.toISOString();
    expect(await later(12 * 3600_000)).toMatchObject({ readByGoogle: 1 });
    expect(await row('/homes/a')).toMatchObject({ crawledAt: visit, google: { state: 'Submitted and indexed' } });
    await later(DAY);
    expect(inspected).toHaveLength(2);
  });

  it('does not ask again what the daily inventory already found out', async () => {
    const visit = new Date(clock + 6 * MIN + 30_000);
    await InventoryPage.create({ siteUrl: PROPERTY, url: `${SITE}/homes/a`, template: '/homes/*', inspected: true, lastCrawlTime: visit.toISOString() });
    await goLive({ '/homes/a': [{ after: 'A | Acme' }] });
    expect(inspected).toEqual([]);
    expect((await row('/homes/a')).crawledAt).toEqual(visit);
  });

  it('reads the results after 7, 14 and 28 days next to pages nobody changed', async () => {
    const live = await goLive({ '/homes/a': [{ after: 'A | Acme' }], '/homes/b': [{ after: 'B | Acme' }] });
    const day = live.toISOString().slice(0, 10);
    // A doubles its clicks while everything else halves; B moves like everything else
    google = (p, [start]) => {
      const after = start > day;
      if (p === '/homes/a') return after ? { clicks: 120, impressions: 1000 } : { clicks: 60, impressions: 1000 };
      return after ? { clicks: 30, impressions: 500 } : { clicks: 60, impressions: 1000 };
    };
    queries = []; // the older impact tracker asked once, at the merge
    lastCrawlTime = new Date(live.getTime() + 3600_000).toISOString();
    clock = dueAt(live, 7).getTime() - MIN;
    expect(await followChanges()).toMatchObject({ measured: 0 }); // the numbers are not complete yet
    expect(await later(2 * MIN)).toMatchObject({ measured: 2 });
    expect(queries).toHaveLength(2); // one question per period, however many pages
    queries.sort((x, y) => x.startDate.localeCompare(y.startDate)); // both are asked at the same moment
    expect(windowsFor(live, 7)).toEqual({ before: [queries[0]!.startDate, queries[0]!.endDate], after: [queries[1]!.startDate, queries[1]!.endDate] });
    const a = await row('/homes/a');
    expect(a.checkpoints).toEqual([expect.objectContaining({ days: 7, verdict: 'better', comparison: expect.objectContaining({ pages: 12 }) })]);
    expect(a.checkpoints[0].text).toMatch(/went from 60 to 120 clicks.*12 similar pages nobody changed moved -50%.*about 30 clicks were expected.*clearly more clicks/);
    expect((await row('/homes/b')).checkpoints[0]).toMatchObject({ verdict: 'no_clear_change' });
    clock = dueAt(live, 14).getTime();
    await followChanges();
    clock = dueAt(live, 28).getTime();
    await followChanges();
    expect(await row('/homes/a')).toMatchObject({ status: 'measured', nextCheckAt: null });
    expect((await row('/homes/a')).checkpoints.map((c: any) => c.days)).toEqual([7, 14, 28]);
  });

  it('does not credit or blame a change Google has not read yet', async () => {
    const live = await goLive({ '/homes/a': [{ after: 'A | Acme' }] });
    google = () => ({ clicks: 60, impressions: 1000 });
    clock = dueAt(live, 7).getTime();
    await followChanges();
    expect((await row('/homes/a')).checkpoints[0]).toMatchObject({ verdict: 'not_read_yet', text: expect.stringMatching(/Google had not read the new version/) });
  });
});

describe('new pages', () => {
  const guide = (slug: string) => ({
    entry: { slug, topic: 'Homes', title: `${slug}: what buyers check`, description: 'x'.repeat(80), h1: `${slug}: what buyers ask`, intro: 'x'.repeat(60), sections: [{ heading: 'One', paragraphs: ['y'.repeat(30)] }, { heading: 'Two', paragraphs: ['z'.repeat(30)] }], faqs: [], related: [{ url: '/homes/a', label: 'A' }], disclosure: 'd'.repeat(30), createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z' },
    evidence: [`Asked for: ${slug}.`],
  });
  const add = async (slug: string) => {
    const out = await publishGuides({ installationId: 1, repo: 'acme/site', guides: [guide(slug)], dryRun: false, siteHost: 'acme.test', origin: SITE, siteUrl: PROPERTY, evidenceOf: async (s) => new Map(s.map((x) => [x, [`Asked for: ${x}.`]])) });
    await GuidePage.create({ siteUrl: PROPERTY, slug, topic: 'Homes', trendId: 't', entry: guide(slug).entry, status: 'in_pr', pr: { number: out.pullRequest!.number, url: out.pullRequest!.url } });
    return out;
  };

  it('share one pull request of their own, which merges in any order with the one for existing pages', async () => {
    expect((await add('first-homes')).pullRequest!.number).toBe(101);
    expect((await add('second-homes')).pullRequest!.number).toBe(101);
    expect(gh.pull(101).title).toBe('SEO: add 2 new pages');
    for (const s of ['/guides/first-homes', '/guides/second-homes', 'Asked for: first-homes.']) expect(gh.pull(101).body).toContain(s);
    await publish({ '/homes/a': [{ after: 'A | Acme' }] });
    expect(gh.open.map((p) => p.number)).toEqual([101, 102]);
    const start = gh.head('main');
    for (const order of [[101, 102], [102, 101]]) {
      gh.git(['update-ref', 'refs/heads/main', start]);
      for (const p of gh.pulls) Object.assign(p, { state: 'open', merged: false, headSha: null });
      for (const n of order) gh.person.merge(n);
      expect(JSON.parse(gh.read('main', `${PAGES}homes.a_links.json`)!).links).toHaveLength(2);
    }
    expect(gh.read('main', 'app/guides/[slug]/page.tsx')).toContain(`const SITE = "${SITE}";`);
  });

  it('learn what became of them: one that was dropped does not come back', async () => {
    await add('first-homes');
    await add('second-homes');
    const p = gh.pull(101);
    const data = JSON.parse(gh.read(p.head, 'lib/rankpilot/guides.json')!);
    gh.person.edit(p.head, { 'lib/rankpilot/guides.json': `${JSON.stringify({ ...data, guides: data.guides.slice(1) }, null, 2)}\n` });
    gh.person.merge(101);
    web['/guides/second-homes'] = {};
    expect(await later(6 * MIN)).toMatchObject({ merged: 1, live: 1 });
    expect((await GuidePage.find({}).sort({ slug: 1 }).lean()).map((g) => [g.slug, g.status])).toEqual([['first-homes', 'declined'], ['second-homes', 'merged']]);
  });
});

describe('what an older RankPilot proposed', () => {
  const weak = (n: number, after: string): Change => ({ before: `Homes in Sector ${n}, Gurgaon | Acme`, after });
  /** as if the rule had not existed when these were proposed, and nobody has read them */
  const old = (path: Record<string, unknown> = {}) => SeoChange.updateMany(path, { $set: { rules: 0, readBy: null } });

  it('is taken back from its own open pull request when it is no better than what the page has; what a person read or wrote stays', async () => {
    await publish({
      '/homes/sector-1': [weak(1, 'Homes in Gurgaon | Acme'), { type: 'replace_meta_description', after: 'Homes in Sector 1: what is for sale there and what it costs.' }],
      '/homes/sector-2': [weak(2, 'Best Homes for You | Acme')],
      '/homes/sector-3': [weak(3, 'Good Homes for You | Acme')],
      '/homes/sector-4': [weak(4, 'New Homes for You | Acme')],
    }, { readBy: 'alice' });
    await old({ path: { $ne: '/homes/sector-3' } });
    const file = (n: number) => gh.read(gh.pull(101).head, `${PAGES}homes.sector-${n}.json`);
    const byHand = '{ "path": "/homes/sector-4", "title": "My own words" }\n';
    gh.person.edit(gh.pull(101).head, { [`${PAGES}homes.sector-4.json`]: byHand });
    await later(15 * 60_000);

    expect(gh.pull(101)).toMatchObject({ state: 'open', title: 'SEO: update 3 pages' });
    expect(gh.pull(101).body).toMatch(/`\/homes\/sector-2`[^\n]*RankPilot took it back\. It leaves out what the page is about/);
    expect(file(2)).toBeNull();
    expect(JSON.parse(file(1)!)).not.toHaveProperty('title');
    expect(file(1)).toContain('what is for sale there');
    expect(file(3)).toContain('Good Homes for You');
    expect(file(4)).toBe(byHand);
    expect(await row('/homes/sector-2')).toMatchObject({ status: 'withdrawn', note: expect.stringMatching(/^It leaves out/) });
    expect((await row('/homes/sector-1')).changes.map((c: any) => c.type)).toEqual(['replace_meta_description']);
    expect(await row('/homes/sector-4')).toMatchObject({ status: 'in_pr', changes: [expect.objectContaining({ edited: true })] });
    // the page is free for a better change at once
    expect([...(await restingPages('sc-domain:acme.test')).keys()].sort()).not.toContain('/homes/sector-2');
    const head = gh.log(gh.pull(101).head).length;
    await later(15 * 60_000);
    expect(gh.log(gh.pull(101).head)).toHaveLength(head); // looked at once, not every quarter of an hour
  });

  it('leaves an open pull request that says there is nothing to review, and puts the next changes into it', async () => {
    await publish({ '/homes/sector-2': [weak(2, 'Best Homes for You | Acme')] }, { readBy: 'alice' });
    await old();
    await later(15 * 60_000);
    expect(gh.pull(101)).toMatchObject({ state: 'open', title: 'SEO: nothing to review at the moment' });
    expect(gh.changed(gh.pull(101).head).filter((f) => f.startsWith(PAGES) && !f.includes('_readme'))).toEqual([]);
    const next = await publish({ '/homes/sector-2': [weak(2, 'Homes for Sale in Sector 2, Gurgaon | Acme')] });
    expect(next.pullRequest).toMatchObject({ number: 101 });
    expect(gh.pull(101).title).toBe('SEO: update /homes/sector-2');
  });
});
