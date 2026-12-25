import crypto from 'node:crypto';
import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { config } from '../../src/config';
import { GithubRepoSettings, GithubRollingPr } from '../../src/modules/github/models';
import { clearInstallationTokens } from '../../src/modules/github/services/githubApi';
import { getPullRequest, revertOverrides } from '../../src/modules/github/services/prService';
import { publishHandoff, publishPage, type HandoffPublishInput } from '../../src/modules/github/services/publishService';
import { saveRepoSettings } from '../../src/modules/github/services/repoSettings';
import { MAX_PAGES_PER_PR, repairConflict, rollingDeps } from '../../src/modules/github/services/rollingService';
import { HandoffDoc } from '../../src/modules/handoff/models';
import { SeoChange } from '../../src/modules/results/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { API, FakeGitHub } from '../fake-github';

/**
 * The pull request flow end to end, with a real git repository behind a stand-in for GitHub's API: RankPilot keeps one pull
 * request open per site and adds to it, pull requests for different pages always merge in any order, and what the pull
 * request says is what it holds.
 */
const SITE = 'https://www.acme.test';
const ROUTE = (name: string) => `import x from "@/lib/x";\n\nexport async function generateMetadata() {\n  return { title: "${name}" };\n}\n\nexport default async function Page() {\n  return <main>${name}</main>;\n}\n`;
const FILES = {
  'package.json': '{}\n',
  'tsconfig.json': '{}\n',
  'lib/x.ts': 'export default 1;\n',
  'app/layout.tsx': 'export const metadata = { title: { template: "%s | Acme", default: "Acme" } };\nexport default function L({ children }) { return children; }\n',
  'app/page.tsx': ROUTE('Home'),
  'app/homes/[slug]/page.tsx': ROUTE('Homes'),
  'app/rates/[slug]/page.tsx': ROUTE('Rates'),
  'app/shops/[slug]/page.tsx': ROUTE('Shops'),
};
const PAGES = 'lib/rankpilot/pages/';

let mongod: MongoMemoryServer;
let gh: FakeGitHub;
let packs = 0;

type Change = { type?: string; before?: string | null; after: string };
/** A hand-off pack with these pages and changes, as the re-audit step makes one. */
async function pack(pages: Record<string, Change[]>): Promise<string> {
  let n = 0;
  const report = {
    pages: Object.entries(pages).map(([path, changes]) => ({
      pageUrl: `${SITE}${path}`,
      recommendations: [],
      needsAPerson: [],
      changes: changes.map((c) => ({ changeId: `CHG-${String(++n).padStart(3, '0')}`, recommendationId: 'REC-001', type: c.type ?? 'replace_title', before: c.before ?? null, after: c.after, target: null, placement: null, verdict: { status: 'verified', doNotPublish: false, explanation: '', outcome: 'improved' }, instructions: '', html: null, decision: 'pending', note: null, decidedAt: null })),
    })),
  };
  const id = String(++packs).padStart(24, 'a');
  await HandoffDoc.create({ _id: new mongoose.Types.ObjectId(crypto.createHash('md5').update(id).digest('hex').slice(0, 24)), reauditId: 'r', draftId: 'd', planId: 'p', url: SITE, onlyVerified: false, engineVersion: '1', counts: {}, report, actor: 'test' });
  return crypto.createHash('md5').update(id).digest('hex').slice(0, 24);
}
const publish = (handoffId: string, over: Partial<HandoffPublishInput> = {}) => publishHandoff({ userId: 'u', handoffId, installationId: 1, repo: 'acme/site', dryRun: false, ...over });
const publishPages = async (pages: Record<string, Change[]>, over: Partial<HandoffPublishInput> = {}) => publish(await pack(pages), over);

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_rolling_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  Object.assign(config.github, { appId: '1', slug: 'rankpilot', clientId: 'c', clientSecret: 's', privateKey, sessionSecret: 'x', apiBaseUrl: API });
  rollingDeps.waitMs = 20;
});
afterAll(async () => {
  await disconnectMongo();
  await mongod?.stop();
});
beforeEach(async () => {
  clearInstallationTokens();
  gh = new FakeGitHub('acme/site', FILES);
  vi.stubGlobal('fetch', gh.fetch);
  await Promise.all([SeoChange, GithubRollingPr, GithubRepoSettings, HandoffDoc].map((m) => m.deleteMany({})));
});
afterEach(() => {
  vi.unstubAllGlobals();
  gh.dispose();
});

describe('one open pull request', () => {
  it('opens it with the first batch: the helper, the route edit and one file per page', async () => {
    const out = await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    expect(out.pullRequest).toMatchObject({ number: 101 });
    const branch = gh.pull(101).head;
    expect(branch).toMatch(/^rankpilot\/updates-\d{4}-\d\d-\d\d-[0-9a-f]{4}$/);
    expect(gh.changed(branch)).toEqual(['app/homes/[slug]/page.tsx', 'lib/rankpilot/apply.tsx', `${PAGES}_readme.json`, `${PAGES}homes.sector-57.json`]);
    expect(JSON.parse(gh.read(branch, `${PAGES}homes.sector-57.json`)!)).toEqual({ path: '/homes/sector-57', title: 'Homes in Sector 57' });
    expect(gh.read(branch, 'app/homes/[slug]/page.tsx')).toContain('export const generateMetadata = rankpilotMetadata("/homes/[slug]", __rankpilotMetadata);');
    expect(out.overrides).toEqual({ path: PAGES, before: { '/homes/sector-57': null }, after: { '/homes/sector-57': { title: 'Homes in Sector 57' } } });
    // the base branch is never written
    expect(gh.log('main', gh.head('main'))).toEqual([]);
  });

  it('adds later batches to it, and rewrites its text to what it holds', async () => {
    const one = await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    const two = await publishPages({ '/rates/sector-9': [{ type: 'insert_section', after: 'Rates are set once a year.' }], '/homes/sector-58': [{ after: 'Homes in Sector 58 | Acme' }] });
    expect(two.pullRequest!.number).toBe(one.pullRequest!.number);
    expect(two.joins).toMatchObject({ number: 101 });
    expect(two.note).toMatch(/Added to pull request #101/);
    expect(gh.pulls).toHaveLength(1);
    const p = gh.pull(101);
    expect(gh.log(p.head)).toEqual(['SEO: update 2 pages', 'SEO: update /homes/sector-57']);
    // a route that is connected already is not edited again
    expect(two.files).toEqual(['app/rates/[slug]/page.tsx', `${PAGES}homes.sector-58.json`, `${PAGES}rates.sector-9.json`]);
    expect(p.title).toBe('SEO: update 3 pages');
    for (const x of ['/homes/sector-57', '/homes/sector-58', '/rates/sector-9', 'Rates are set once a year.', '`Homes in Sector 58 | Acme`']) expect(p.body).toContain(x);
    expect(await SeoChange.countDocuments({ status: 'in_pr', 'pr.number': 101 })).toBe(3);
  });

  it('starts a new one after the merge, from the merged state', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    gh.person.merge(101);
    await SeoChange.updateMany({}, { $set: { status: 'merged', mergedAt: new Date() } });
    const out = await publishPages({ '/homes/sector-58': [{ after: 'Homes in Sector 58 | Acme' }] });
    expect(out.pullRequest!.number).toBe(102);
    expect(out.files).toEqual([`${PAGES}homes.sector-58.json`]);
    expect(gh.pull(102).title).toBe('SEO: update /homes/sector-58');
  });

  it('is opened once when two batches are published at the same moment', async () => {
    const ids = [await pack({ '/homes/a': [{ after: 'A title | Acme' }] }), await pack({ '/rates/b': [{ after: 'B title | Acme' }] }), await pack({ '/shops/c': [{ after: 'C title | Acme' }] })];
    const outs = await Promise.all(ids.map((id) => publish(id)));
    expect(new Set(outs.map((o) => o.pullRequest!.number))).toEqual(new Set([101]));
    expect(gh.pulls).toHaveLength(1);
    expect(gh.changed(gh.pull(101).head).filter((f) => f.startsWith(PAGES) && !f.includes('_readme'))).toHaveLength(3);
  });

  it('puts a batch into a new pull request when the open one is merged while it is being added', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    let once = true;
    gh.before = (method, at) => {
      if (once && method === 'PATCH' && at.includes('/git/refs/')) {
        once = false;
        gh.person.merge(101);
      }
    };
    const out = await publishPages({ '/homes/sector-58': [{ after: 'Homes in Sector 58 | Acme' }] });
    expect(out.pullRequest!.number).toBe(102);
    expect(gh.changed(gh.pull(102).head)).toEqual([`${PAGES}homes.sector-58.json`]);
  });

  it('never overwrites a commit someone else pushed: it starts again on top of it', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    const branch = gh.pull(101).head;
    let once = true;
    gh.before = (method, at) => {
      if (once && method === 'PATCH' && at.includes('/git/refs/')) {
        once = false;
        gh.person.edit(branch, { 'lib/note.ts': 'export {};\n' }, 'A person’s commit');
      }
    };
    await publishPages({ '/homes/sector-58': [{ after: 'Homes in Sector 58 | Acme' }] });
    expect(gh.log(branch)).toEqual(['SEO: update /homes/sector-58', 'A person’s commit', 'SEO: update /homes/sector-57']);
  });

  it('opens nothing when GitHub cannot say whether one is open', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    gh.before = (method, at) => (method === 'GET' && at.endsWith('/pulls/101') ? new Response('{"message":"down"}', { status: 500 }) : undefined);
    await expect(publishPages({ '/homes/sector-58': [{ after: 'Homes in Sector 58 | Acme' }] })).rejects.toMatchObject({ code: 'GITHUB_ERROR' });
    expect(gh.pulls).toHaveLength(1);
  });

  it('finds the pull request again when the process died before saving it', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    await GithubRollingPr.updateOne({}, { $set: { pr: null, opening: gh.pull(101).head } });
    const out = await publishPages({ '/homes/sector-58': [{ after: 'Homes in Sector 58 | Acme' }] });
    expect(out.pullRequest!.number).toBe(101);
  });

  it(`stops at ${MAX_PAGES_PER_PR} pages, which is what one person can read, and says the rest wait`, async () => {
    const many = (from: number, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/homes/unit-${from + i}`, [{ after: `Unit ${from + i} | Acme` }]]));
    await publishPages(many(1, MAX_PAGES_PER_PR - 1));
    await publishPages(many(100, 1));
    await expect(publishPages(many(200, 1))).rejects.toMatchObject({ code: 'PR_FULL', message: expect.stringMatching(/#101 already holds 25 pages/) });
    const dry = await publish(await pack(many(300, 1)), { dryRun: true });
    expect(dry).toMatchObject({ canOpen: false, reason: expect.stringMatching(/already holds 25 pages/) });
  });
});

describe('one change per page at a time', () => {
  it('an automatic run leaves a page alone while a change on it waits; the same pack may be sent again', async () => {
    const id = await pack({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    await publish(id);
    const other = await publishPages({ '/homes/sector-57': [{ after: 'Another title | Acme' }], '/homes/sector-60': [{ after: 'Homes in Sector 60 | Acme' }] });
    expect(other.pages.find((p) => p.pageUrl.endsWith('57'))!.results[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/already waiting in pull request #101/) });
    expect(other.files).toEqual([`${PAGES}homes.sector-60.json`]);
    const again = await publish(id);
    expect(again.pullRequest!.number).toBe(101);
    expect(again.files).toEqual([]); // nothing new, so no commit
    expect(await SeoChange.countDocuments({ path: '/homes/sector-57' })).toBe(1);
  });

  it('a person may replace a waiting title, and add to the page', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'First title | Acme' }, { type: 'insert_section', after: 'First text.' }] });
    await publishPages({ '/homes/sector-57': [{ after: 'Second title | Acme' }, { type: 'insert_section', after: 'Second text.' }] }, { readBy: 'alice' });
    const p = gh.pull(101);
    const entry = JSON.parse(gh.read(p.head, `${PAGES}homes.sector-57.json`)!);
    expect(entry.title).toBe('Second title');
    expect(entry.content.map((c: { text: string }) => c.text)).toEqual(['First text.', 'Second text.']);
    expect(p.body).not.toContain('First title');
    expect(p.body).toContain('Second title | Acme');
    expect(p.body).toContain('First text.');
    const rows = await SeoChange.find({ path: '/homes/sector-57' }).sort({ openedAt: 1 }).lean();
    expect(rows.map((r) => (r.changes as { type: string }[]).map((c) => c.type))).toEqual([['insert_section'], ['replace_title', 'insert_section']]);
  });

  it('does not come back within 28 days to a page whose change a person declined, unless a person asks', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'First title | Acme' }] });
    gh.person.close(101);
    await SeoChange.updateMany({}, { $set: { status: 'closed', closedAt: new Date() } });
    const auto = await publishPages({ '/homes/sector-57': [{ after: 'Second title | Acme' }] });
    expect(auto).toMatchObject({ canOpen: false, pullRequest: null, reason: expect.stringMatching(/declined its last change/) });
    const asked = await publishPages({ '/homes/sector-57': [{ after: 'Second title | Acme' }] }, { readBy: 'alice' });
    expect(asked.pullRequest!.number).toBe(102);
  });
});

describe('what the pull request says', () => {
  it('never claims that a person read what nobody read', async () => {
    await publishPages({ '/homes/sector-57': [{ after: 'Homes in Sector 57 | Acme' }] });
    const body = () => gh.pull(101).body;
    expect(body()).toContain('**Nobody has read this change yet.**');
    expect(body()).not.toMatch(/accepted by a person|re-audited/i);
    await publishPages({ '/homes/sector-58': [{ after: 'Homes in Sector 58 | Acme' }] }, { readBy: 'alice' });
    expect(body()).toContain('1 page was read in RankPilot by `alice`. **1 page was read by nobody yet**');
    expect(body()).toContain('merging is the approval');
  });

  it('shows the words now and new, and lets a person drop or edit each page with one click', async () => {
    await publishPages({ '/homes/sector-57': [{ before: 'Old @team #5 <b>title</b>', after: 'New title | Acme' }] });
    const p = gh.pull(101);
    expect(p.body).toContain('- [ ] **Search title**\n  - now: `Old @team #5 <b>title</b>`\n  - new: `New title | Acme`');
    expect(p.body).toContain(`[Leave this page out](https://github.com/acme/site/delete/${p.head}/${PAGES}homes.sector-57.json)`);
    expect(p.body).toContain(`[Edit the text](https://github.com/acme/site/edit/${p.head}/${PAGES}homes.sector-57.json)`);
  });

  it('follows what people do on GitHub: a page left out, a text edited', async () => {
    await publishPages({ '/homes/a': [{ after: 'A | Acme' }], '/homes/b': [{ after: 'B | Acme' }] });
    const p = gh.pull(101);
    gh.person.edit(p.head, { [`${PAGES}homes.a.json`]: null, [`${PAGES}homes.b.json`]: '{ "path": "/homes/b", "title": "B in better words" }\n' });
    await publishPages({ '/homes/c': [{ after: 'C | Acme' }] });
    expect(p.title).toBe('SEO: update 2 pages');
    expect(p.body).not.toContain('/homes/a');
    expect(p.body).toContain('`B in better words | Acme`');
    expect(await SeoChange.findOne({ path: '/homes/a' }).lean()).toMatchObject({ status: 'left_out' });
  });

  it('lists what could not be done, with the reason', async () => {
    const out = await publishPages({ '/homes/a': [{ after: 'A | Acme' }, { type: 'rewrite_text', before: 'x', after: 'y' }] });
    expect(out.counts).toEqual({ pages: 1, changes: 2, applied: 1, notApplied: 1 });
    expect(gh.pull(101).body).toMatch(/## Not in this pull request\n- `\/homes\/a`, text on the page: .*AI\\_CODE\\_EDITS/);
  });
});

describe('preview builds', () => {
  const RULE = { 'vercel.json': '{"ignoreCommand":"bash scripts/ignore.sh"}', 'scripts/ignore.sh': 'case "$message" in *"[skip deploy]"*) exit 0;; *"[preview]"*) exit 1;; esac\n' };
  const messages = () => gh.calls.filter((c) => c.path.endsWith('/git/commits') && c.method === 'POST').map((c) => c.body.message as string);

  it('are not asked for unless a person switched them on, and no text of the pull request ends up in a commit', async () => {
    gh.person.edit('main', RULE);
    await publishPages({ '/homes/a': [{ type: 'insert_section', after: 'Some words with [preview] and [skip deploy] in them.' }] });
    expect(messages()).toEqual(['SEO: update /homes/a\n\n- /homes/a']);
    expect(gh.pull(101).body).toMatch(/builds a preview only when a commit message asks for one, so there is none here/);
  });

  it('are asked for with the words the site’s own rule wants, at most as often as allowed', async () => {
    gh.person.edit('main', RULE);
    await saveRepoSettings('acme/site', { previewsPerDay: 1 });
    await publishPages({ '/homes/a': [{ after: 'A | Acme' }] });
    await publishPages({ '/homes/b': [{ after: 'B | Acme' }] });
    expect(messages().map((m) => m.split('\n')[0])).toEqual(['SEO: update /homes/a [preview]', 'SEO: update /homes/b']);
  });
});

describe('merging', () => {
  it('pull requests for different pages merge in any order, even when each one adds the helper and edits the same routes', async () => {
    const batches: Record<string, Change[]>[] = [
      { '/homes/a': [{ after: 'A | Acme' }] },
      { '/homes/b': [{ type: 'insert_section', after: 'Text B.' }] },
      { '/rates/c': [{ after: 'C | Acme' }], '/homes/d': [{ type: 'replace_meta_description', after: 'Words about D.' }] },
      { '/shops/e': [{ type: 'insert_section', after: 'Text E.' }] },
      { '/rates/f': [{ after: 'F | Acme' }] },
      { '/homes/g': [{ after: 'G | Acme' }], '/': [{ type: 'insert_section', after: 'Text for the home page.' }] },
    ];
    // every pull request on its own branch from the same starting point: how the first 24 were made, of which 2 could merge
    for (const [i, b] of batches.entries()) await publishPages(b, { branch: `rankpilot/own-${i}` });
    expect(gh.pulls).toHaveLength(6);
    const start = gh.head('main');
    for (const order of [[0, 1, 2, 3, 4, 5], [5, 4, 3, 2, 1, 0], [3, 0, 5, 1, 4, 2]]) {
      gh.git(['update-ref', 'refs/heads/main', start]);
      for (const p of gh.pulls) Object.assign(p, { state: 'open', merged: false, headSha: null });
      for (const n of order) gh.person.merge(101 + n);
      expect(gh.files('main').filter((f) => f.startsWith(PAGES))).toHaveLength(9); // eight pages and the readme
    }
  });

  it('brings the pull request up to date when someone changed a route it touches', async () => {
    await publishPages({ '/homes/a': [{ after: 'A | Acme' }] });
    const p = gh.pull(101);
    gh.person.edit('main', { 'app/homes/[slug]/page.tsx': FILES['app/homes/[slug]/page.tsx'].replace('return <main>Homes</main>;\n}', 'return <main>Better homes</main>;\n}\n\nexport const revalidate = 60;') });
    expect(gh.mergeable(p)).toBe(false);
    await publishPages({ '/homes/b': [{ after: 'B | Acme' }] });
    expect(gh.mergeable(p)).toBe(true);
    const route = gh.read(p.head, 'app/homes/[slug]/page.tsx')!;
    expect(route).toContain('Better homes');
    expect(route.match(/rankpilotPage\(/g)).toHaveLength(1);
    gh.person.merge(101);
    expect(gh.read('main', `${PAGES}homes.a.json`)).toContain('"title": "A"');
    expect(gh.read('main', 'app/homes/[slug]/page.tsx')).toContain('export const revalidate = 60;');
  });

  it('leaves a conflict to a person when a route holds more than RankPilot’s own two lines', async () => {
    await publishPages({ '/homes/a': [{ after: 'A | Acme' }] });
    const p = gh.pull(101);
    const mine = gh.read(p.head, 'app/homes/[slug]/page.tsx')!;
    gh.person.edit(p.head, { 'app/homes/[slug]/page.tsx': mine.replace('Homes</main>', 'My homes</main>') });
    gh.person.edit('main', { 'app/homes/[slug]/page.tsx': FILES['app/homes/[slug]/page.tsx'].replace('Homes</main>', 'Their homes</main>') });
    const lane = { installationId: 1, repo: 'acme/site', base: 'main', lane: 'pages' as const };
    const before = gh.head(p.head);
    expect(await repairConflict(lane, await getPullRequest(1, 'acme/site', 101))).toMatchObject({ status: 'needs_person', note: expect.stringMatching(/app\/homes/) });
    expect(gh.head(p.head)).toBe(before);
  });
});

describe('safety', () => {
  it('writes nothing in a dry run, and says which pull request the changes would join', async () => {
    const id = await pack({ '/homes/a': [{ after: 'A | Acme' }] });
    expect(await publish(id, { dryRun: true })).toMatchObject({ canOpen: true, joins: null, pullRequest: null, counts: { applied: 1 } });
    await publish(id);
    expect(await publish(await pack({ '/homes/b': [{ after: 'B | Acme' }] }), { dryRun: true })).toMatchObject({ canOpen: true, joins: { number: 101 } });
    expect(gh.calls.filter((c) => c.method !== 'GET' && !c.path.includes('access_tokens')).length).toBeGreaterThan(0);
    expect(gh.log(gh.pull(101).head)).toHaveLength(1);
  });

  it('refuses the wrong repository, and a batch of which nothing would show', async () => {
    gh.person.edit('main', Object.fromEntries(Object.keys(FILES).filter((f) => f.startsWith('app/')).map((f) => [f, null])));
    expect(await publishPages({ '/homes/a': [{ after: 'A | Acme' }] })).toMatchObject({ canOpen: false, pullRequest: null, reason: expect.stringMatching(/does not look like the repository/) });
    gh.person.edit('main', { 'app/page.tsx': FILES['app/page.tsx'] });
    const some = await publishPages({ '/': [{ after: 'Home | Acme' }], '/deep/er': [{ after: 'Deep | Acme' }] });
    expect(some.pages.find((p) => p.pageUrl.endsWith('/deep/er'))!.results[0]!.reason).toMatch(/a developer has to connect it/);
    expect(gh.pull(101).body).toContain('**Shows nothing yet:**');
    const none = await publishPages({ '/deep/est': [{ after: 'Deep | Acme' }] });
    expect(none).toMatchObject({ canOpen: false, pullRequest: null });
  });

  it('publishes one page of a pack on request', async () => {
    const id = await pack({ '/homes/a': [{ after: 'A | Acme' }], '/homes/b': [{ after: 'B | Acme' }] });
    const out = await publishPage({ userId: 'u', handoffId: id, pageUrl: `${SITE}/homes/b`, installationId: 1, repo: 'acme/site', dryRun: false, readBy: 'alice' });
    expect(out).toMatchObject({ pageUrl: `${SITE}/homes/b`, results: [{ status: 'applied' }] });
    expect(gh.changed(gh.pull(101).head)).toContain(`${PAGES}homes.b.json`);
    expect(gh.changed(gh.pull(101).head)).not.toContain(`${PAGES}homes.a.json`);
  });

  it('undoes a merged change by restoring the page’s file, and leaves a page someone edited since', async () => {
    const out = await publishPages({ '/homes/a': [{ after: 'A | Acme' }], '/homes/b': [{ after: 'B | Acme' }] }, { branch: 'rankpilot/cycle-1' });
    gh.person.merge(101);
    gh.person.edit('main', { [`${PAGES}homes.b.json`]: '{ "path": "/homes/b", "title": "Edited by a person" }\n' });
    const undo = await revertOverrides({ installationId: 1, repo: 'acme/site', base: 'main', dataPath: out.overrides!.path, restore: out.overrides!.before, expected: out.overrides!.after, branch: 'rankpilot/undo-1', title: 'Undo', body: 'b' });
    expect(undo.reverted).toEqual(['/homes/a']);
    expect(undo.skipped).toEqual([{ key: '/homes/b', reason: expect.stringMatching(/changed after RankPilot wrote it/) }]);
    gh.person.merge(undo.pullRequest!.number);
    expect(gh.files('main').filter((f) => f.startsWith(PAGES))).toEqual([`${PAGES}_readme.json`, `${PAGES}homes.b.json`]);
  });
});
