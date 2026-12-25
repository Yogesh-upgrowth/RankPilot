import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../../src/config';
import { appJwt, clearInstallationTokens, githubConfigured, installationToken } from '../../../src/modules/github/services/githubApi';
import { assertEditablePath, assertRepo, listRepos, openPullRequest } from '../../../src/modules/github/services/repoService';
import { signValue, verifyValue } from '../../../src/modules/github/services/session';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

beforeAll(() => {
  Object.assign(config.github, { appId: '123', slug: 'rankpilot', clientId: 'cid', clientSecret: 'csecret', privateKey, sessionSecret: 'test-session-secret', apiBaseUrl: 'https://api.github.test' });
});

describe('GitHub App credentials', () => {
  it('reports configured only when every setting is present', () => {
    expect(githubConfigured()).toBe(true);
    const saved = config.github.privateKey;
    config.github.privateKey = undefined;
    expect(githubConfigured()).toBe(false);
    config.github.privateKey = saved;
  });

  it('signs an RS256 app token the public key verifies, valid for under 10 minutes', () => {
    const jwt = appJwt(1_000_000);
    const [h, p, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const body = JSON.parse(Buffer.from(p!, 'base64url').toString());
    expect(body).toMatchObject({ iss: '123', iat: 999_970, exp: 1_000_540 });
    expect(crypto.createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s!, 'base64url'))).toBe(true);
  });
});

describe('session cookies', () => {
  it('round-trips, rejects tampering and rejects expiry', () => {
    const v = signValue({ uid: 'abc', exp: Date.now() + 60_000 });
    expect(verifyValue<{ uid: string }>(v)?.uid).toBe('abc');
    expect(verifyValue(`${v.split('.')[0]}.AAAA`)).toBeNull();
    const forged = `${Buffer.from(JSON.stringify({ uid: 'someone-else', exp: Date.now() + 60_000 })).toString('base64url')}.${v.split('.')[1]}`;
    expect(verifyValue(forged)).toBeNull();
    expect(verifyValue(signValue({ uid: 'abc', exp: Date.now() - 1 }))).toBeNull();
    expect(verifyValue(undefined)).toBeNull();
  });
});

describe('repository guards', () => {
  it('accepts owner/name only', () => {
    expect(assertRepo('Yogesh-upgrowth/HomzRealtor')).toBe('Yogesh-upgrowth/HomzRealtor');
    for (const bad of ['nope', 'a/b/c', '../x/y', 'a b/c', 'a/..']) expect(() => assertRepo(bad)).toThrow();
  });
  it('refuses paths outside the content a page change may touch', () => {
    expect(assertEditablePath('app/page.tsx')).toBe('app/page.tsx');
    for (const bad of ['/etc/passwd', '../x', 'a/../b', '.github/workflows/ci.yml', '.git/config', 'node_modules/x/index.js', '.env.local', 'app/.env', 'a\\b', 'a//b']) expect(() => assertEditablePath(bad)).toThrow();
  });
});

interface Call { method: string; url: string; body: any; auth: string }
function fakeGitHub(opts: { refConflicts?: number } = {}) {
  const calls: Call[] = [];
  let conflicts = opts.refConflicts ?? 0;
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.replace('https://api.github.test', '');
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init.method ?? 'GET', url: path, body, auth: String((init.headers as Record<string, string>).Authorization) });
    const ok = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
    if (path === '/app/installations/9/access_tokens') return ok({ token: 'inst-token', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    if (path.startsWith('/installation/repositories')) return ok({ repositories: [{ full_name: 'o/site', default_branch: 'main', private: true }] });
    if (path === '/repos/o/site') return ok({ default_branch: 'main' });
    if (path === '/repos/o/site/git/ref/heads/main') return ok({ object: { sha: 'base-sha' } });
    if (path === '/repos/o/site/git/commits/base-sha') return ok({ tree: { sha: 'base-tree' } });
    if (path === '/repos/o/site/git/blobs') return ok({ sha: `blob-${body.content.length}` }, 201);
    if (path === '/repos/o/site/git/trees') return ok({ sha: 'new-tree' }, 201);
    if (path === '/repos/o/site/git/commits') return ok({ sha: 'new-commit' }, 201);
    if (path === '/repos/o/site/git/refs') return conflicts-- > 0 ? ok({ message: 'Reference already exists' }, 422) : ok({}, 201);
    if (path === '/repos/o/site/pulls') return ok({ html_url: 'https://github.com/o/site/pull/7', number: 7 }, 201);
    return ok({ message: 'Not Found' }, 404);
  });
  return { fn, calls };
}

describe('pull requests', () => {
  beforeEach(() => clearInstallationTokens());
  afterEach(() => vi.unstubAllGlobals());

  it('mints an installation token with the app token, caches it, and lists the granted repos', async () => {
    const gh = fakeGitHub();
    vi.stubGlobal('fetch', gh.fn);
    expect(await listRepos(9)).toEqual([{ fullName: 'o/site', defaultBranch: 'main', private: true }]);
    await installationToken(9);
    expect(gh.calls.filter((c) => c.url.includes('access_tokens'))).toHaveLength(1);
    expect(gh.calls[0]!.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(gh.calls[1]!.auth).toBe('Bearer inst-token');
  });

  it('commits the edits to a NEW branch in one commit and opens a pull request, never touching the base branch', async () => {
    const gh = fakeGitHub();
    vi.stubGlobal('fetch', gh.fn);
    const r = await openPullRequest({ installationId: 9, repo: 'o/site', branch: 'rankpilot/sector-21', files: [{ path: 'app/page.tsx', content: 'export default 1' }], title: 'SEO: update sector-21', body: 'CHG-001' });
    expect(r).toMatchObject({ url: 'https://github.com/o/site/pull/7', number: 7, branch: 'rankpilot/sector-21', base: 'main', commitSha: 'new-commit' });
    const writes = gh.calls.filter((c) => c.method !== 'GET' && !c.url.includes('access_tokens'));
    const ref = writes.find((c) => c.url.endsWith('/git/refs'))!;
    expect(ref.body).toEqual({ ref: 'refs/heads/rankpilot/sector-21', sha: 'new-commit' });
    expect(writes.some((c) => c.method === 'PATCH' || c.url.includes('/git/refs/heads/main'))).toBe(false);
    expect(gh.calls.find((c) => c.url.endsWith('/git/commits') && c.method === 'POST')!.body.parents).toEqual(['base-sha']);
    expect(gh.calls.find((c) => c.url.endsWith('/pulls'))!.body).toMatchObject({ head: 'rankpilot/sector-21', base: 'main' });
  });

  it('picks another branch name when the first one already exists', async () => {
    const gh = fakeGitHub({ refConflicts: 1 });
    vi.stubGlobal('fetch', gh.fn);
    const r = await openPullRequest({ installationId: 9, repo: 'o/site', branch: 'rankpilot/x', files: [{ path: 'a.txt', content: 'x' }], title: 'Title', body: '' });
    expect(r.branch).toBe('rankpilot/x-2');
  });

  it('refuses unsafe paths, too many files and an empty change before calling GitHub', async () => {
    const gh = fakeGitHub();
    vi.stubGlobal('fetch', gh.fn);
    const base = { installationId: 9, repo: 'o/site', branch: 'rankpilot/x', title: 'Title', body: '' };
    await expect(openPullRequest({ ...base, files: [{ path: '.github/workflows/ci.yml', content: 'x' }] })).rejects.toThrow(/cannot be edited/);
    await expect(openPullRequest({ ...base, files: [] })).rejects.toThrow(/nothing to commit/);
    await expect(openPullRequest({ ...base, files: Array.from({ length: 251 }, (_, i) => ({ path: `f${i}.txt`, content: 'x' })) })).rejects.toThrow(/at most 250/);
    expect(gh.fn).not.toHaveBeenCalled();
  });

  it('turns a GitHub 404 into a clear access error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 })));
    await expect(installationToken(404)).rejects.toMatchObject({ code: 'GITHUB_FORBIDDEN' });
  });
});
