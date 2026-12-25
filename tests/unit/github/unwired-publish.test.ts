import { describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({ paths: [] as string[], pages: [] as string[] }));
vi.mock('../../../src/modules/github/services/repoService', async (orig) => ({
  ...(await orig<object>()),
  listRepos: async () => [{ fullName: 'acme/site', defaultBranch: 'main' }],
  listFiles: async () => ({ paths: repo.paths, truncated: false }),
  readFile: async () => 'export default function Page() { return null }\n',
  openPullRequest: async () => ({ url: 'https://github.com/acme/site/pull/1', number: 1, branch: 'b', base: 'main', commitSha: 's', files: [] }),
}));
vi.mock('../../../src/modules/handoff/services/handoffService', () => ({
  getHandoff: async () => ({
    report: {
      pages: repo.pages.map((pageUrl) => ({
        pageUrl,
        needsAPerson: [],
        changes: [{ changeId: `CHG-${pageUrl.length}`, recommendationId: 'REC-001', type: 'replace_meta_description', before: null, after: 'A clear description of the page for people searching.', target: null, placement: null, verdict: { doNotPublish: false }, instructions: '', html: null, decision: 'accepted', note: null, decidedAt: null }],
      })),
    },
  }),
}));
vi.mock('../../../src/modules/github/models', async (orig) => ({ ...(await orig<object>()), GithubPublishDoc: { create: async () => ({}) } }));
// nothing is open and nothing was changed before: the database is not part of what is tested here
vi.mock('../../../src/modules/github/services/rollingService', async (orig) => ({ ...(await orig<object>()), peekLane: async () => null }));
vi.mock('../../../src/modules/results/services/ledger', async (orig) => ({ ...(await orig<object>()), propertyFor: async () => 'sc-domain:acme.test', restingPages: async () => new Map(), rowsOfPr: async () => [] }));
vi.mock('../../../src/modules/expert/searches', () => ({ searchesOf: async () => () => [] }));
vi.mock('../../../src/modules/results/services/evidence', async (orig) => ({ ...(await orig<object>()), pageEvidence: async () => new Map() }));

import { publishHandoff } from '../../../src/modules/github/services/publishService';

const run = () => publishHandoff({ userId: 'u', handoffId: 'h1', installationId: 1, repo: 'acme/site', dryRun: true });
const DEEP = 'https://acme.test/some/deep/page';
const DEEP_FILE = 'src/lib/rankpilot/pages/some.deep.page.json';

describe('pages whose route file is not in the repository', () => {
  it('keeps the change in the page’s own file and says it needs connecting, when the repository is right for the site', async () => {
    // the home page has a route file here, so this is the right repository; the deep page does not
    repo.paths = ['src/app/page.tsx', 'src/app/layout.tsx', 'package.json'];
    repo.pages = ['https://acme.test/', DEEP];
    const out = await run();
    const deep = out.pages.find((x) => x.pageUrl === DEEP)!;
    expect(deep.matchedFile).toBeNull();
    expect(deep.results[0]).toMatchObject({ status: 'applied', file: DEEP_FILE });
    expect(deep.results[0]!.reason).toMatch(/developer has to connect it/);
    expect(out.canOpen).toBe(true);
    expect(out.overrides?.after['/some/deep/page']).toMatchObject({ description: 'A clear description of the page for people searching.' });
    expect(out.files).toContain(DEEP_FILE);
  });

  it('still refuses when no page of the site is in the repository (wrong repository)', async () => {
    repo.paths = ['README.md', 'package.json'];
    repo.pages = [DEEP];
    const out = await run();
    expect(out.canOpen).toBe(false);
    expect(out.reason).toMatch(/does not look like the repository/);
    expect(out.files).toEqual([]);
  });
});
