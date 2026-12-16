import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({ paths: [] as string[], files: {} as Record<string, string>, opened: null as null | { files: { path: string; content: string }[]; body: string; title: string } }));
vi.mock('../../../src/modules/github/services/repoService', () => ({
  listRepos: async () => [{ fullName: 'acme/site', defaultBranch: 'main' }],
  listFiles: async () => ({ paths: repo.paths, truncated: false }),
  readFile: async (_i: number, _r: string, p: string) => repo.files[p] ?? '',
  openPullRequest: async (i: { files: { path: string; content: string }[]; body: string; title: string }) => {
    repo.opened = i;
    return { url: 'https://github.com/acme/site/pull/7', number: 7, branch: 'b', base: 'main', commitSha: 's', files: i.files.map((f) => f.path) };
  },
}));
vi.mock('../../../src/modules/github/services/prService', () => ({ findPullRequestByBranch: async () => null }));

import { publishGuides, type GuideToPublish } from '../../../src/modules/github/services/guidePublishService';
import { GUIDE_PATCHES } from '../../../src/modules/github/editor/guides';

const entry = (slug: string, related: { url: string; label: string }[]): GuideToPublish => ({
  entry: { slug, topic: 'Sector 56 Gurgaon', title: 'Sector 56 Gurgaon: what buyers check', description: 'x'.repeat(80), h1: 'Sector 56 Gurgaon: what buyers ask', intro: 'x'.repeat(60), sections: [{ heading: 'One', paragraphs: ['y'.repeat(30)] }, { heading: 'Two', paragraphs: ['z'.repeat(30)] }], faqs: [], related, disclosure: 'd'.repeat(30), createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z' },
  evidence: ['People look for this: google (10 texts).'],
});
const SECTOR = { url: '/project-listing/gurgaon/sectors/sector-56', label: 'Sector 56' };
const input = (guides: GuideToPublish[], dryRun = false) => ({ installationId: 1, repo: 'acme/site', guides, dryRun, branch: 'rankpilot/guides-test', siteHost: 'acme.test' });
const SITEMAP_ANCHOR = "    { url: `${BASE_URL}/blog`, changeFrequency: 'monthly', priority: 0.5 },";

beforeEach(() => {
  repo.opened = null;
  repo.paths = ['app/layout.tsx', 'app/page.tsx', 'app/sitemap.ts', 'app/project-listing/[city]/sectors/[sector]/page.tsx', 'package.json'];
  repo.files = {
    'app/sitemap.ts': `import x from 'x'\nconst a = [\n${SITEMAP_ANCHOR}\n]\n`,
    'app/project-listing/[city]/sectors/[sector]/page.tsx': 'export default async function Page() { return null }\n',
  };
});

describe('publishGuides', () => {
  it('installs the route and helper once, adds the guide, and links back from the related page', async () => {
    const out = await publishGuides(input([entry('sector-56-gurgaon', [SECTOR])]));
    expect(out.pullRequest?.number).toBe(7);
    expect(out.install).toBe(true);
    const f = Object.fromEntries(repo.opened!.files.map((x) => [x.path, x.content]));
    expect(Object.keys(f).sort()).toEqual(['app/guides/[slug]/page.tsx', 'app/project-listing/[city]/sectors/[sector]/page.tsx', 'app/sitemap.ts', 'lib/rankpilot/guides.json', 'lib/rankpilot/guides.ts', 'lib/rankpilot/overrides.json', 'lib/rankpilot/overrides.tsx']);
    expect(JSON.parse(f['lib/rankpilot/guides.json']!).guides[0].slug).toBe('sector-56-gurgaon');
    expect(JSON.parse(f['lib/rankpilot/overrides.json']!)['/project-listing/gurgaon/sectors/sector-56'].content[0]).toEqual({ id: 'rp-guide-sector-56-gurgaon', text: '**Related guide**\n- [Sector 56 Gurgaon: what buyers check](/guides/sector-56-gurgaon)' });
    expect(f['app/project-listing/[city]/sectors/[sector]/page.tsx']).toContain('RankpilotExtra');
    expect(f['app/sitemap.ts']).toContain('rankpilotGuideSitemap');
    expect(out.linksBack).toEqual([{ page: SECTOR.url, guide: 'sector-56-gurgaon', status: 'wired', reason: null }]);
    expect(repo.opened!.body).toMatch(/no prices, RERA details, distances, returns or dates/);
    expect(repo.opened!.body).toMatch(/never merges new pages by itself/);
  });

  it('saves the link back but says it is not wired when the related page has no route file', async () => {
    const out = await publishGuides(input([entry('sector-56-gurgaon', [{ url: '/somewhere/else', label: 'Else' }])]));
    expect(out.linksBack[0]).toMatchObject({ status: 'saved-not-wired' });
    expect(repo.opened!.body).toMatch(/do nothing until a developer wraps/);
  });

  it('changes only the data files when the hook is already installed, and skips a guide that exists', async () => {
    const first = await publishGuides(input([entry('sector-56-gurgaon', [SECTOR])]));
    expect(first.install).toBe(true);
    const done = Object.fromEntries(repo.opened!.files.map((x) => [x.path, x.content]));
    repo.paths = [...repo.paths, 'lib/rankpilot/guides.ts', 'lib/rankpilot/guides.json', 'app/guides/[slug]/page.tsx', 'lib/rankpilot/overrides.json', 'lib/rankpilot/overrides.tsx'];
    repo.files = { ...repo.files, ...done };
    const again = await publishGuides(input([entry('sector-56-gurgaon', [SECTOR])]));
    expect(again.pullRequest).toBeNull();
    expect(again.skipped).toEqual([{ slug: 'sector-56-gurgaon', reason: 'Already in guides.json.' }]);
    const second = await publishGuides(input([entry('sector-57-gurgaon', [SECTOR])]));
    expect(second.install).toBe(false);
    expect(repo.opened!.files.map((x) => x.path).sort()).toEqual(['lib/rankpilot/guides.json', 'lib/rankpilot/overrides.json']);
    const g = JSON.parse(repo.opened!.files.find((x) => x.path === 'lib/rankpilot/guides.json')!.content).guides.map((x: { slug: string }) => x.slug);
    expect(g).toEqual(['sector-56-gurgaon', 'sector-57-gurgaon']);
  });

  it('lists a developer step when the sitemap line it anchors on has changed', async () => {
    repo.files['app/sitemap.ts'] = 'const a = []\n';
    const out = await publishGuides(input([entry('sector-56-gurgaon', [])]));
    expect(out.manualSteps.join(' ')).toMatch(/app\/sitemap\.ts: the line RankPilot anchors on has changed/);
    expect(GUIDE_PATCHES).toHaveLength(1);
  });

  it('writes nothing on a dry run, and refuses a repository that is not a Next.js site', async () => {
    const dry = await publishGuides(input([entry('sector-56-gurgaon', [SECTOR])], true));
    expect(dry.pullRequest).toBeNull();
    expect(dry.note).toMatch(/Dry run/);
    expect(repo.opened).toBeNull();
    repo.paths = ['package.json'];
    await expect(publishGuides(input([entry('a-b', [])]))).rejects.toMatchObject({ code: 'NOT_A_NEXT_SITE' });
  });
});
