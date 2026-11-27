import { AppError, ValidationError } from '../../../shared/errors';
import { ghRequest, installationToken } from './githubApi';

export interface RepoInfo { fullName: string; defaultBranch: string; private: boolean }
export interface FileEdit { path: string; content: string }

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export const MAX_FILES = 20;
export const MAX_FILE_BYTES = 500_000;

export function assertRepo(repo: string): string {
  if (!REPO.test(repo) || repo.includes('..')) throw new ValidationError('Repository must look like owner/name.');
  return repo;
}

/** Paths a pull request from this tool may touch: inside the repo, never CI config, git internals or dependency folders. */
export function assertEditablePath(p: string): string {
  const bad = !p || p.startsWith('/') || p.includes('\\') || p.split('/').some((s) => s === '..' || s === '.' || s === '') || /^\.git(\/|$)/.test(p) || /^\.github\//.test(p) || /(^|\/)node_modules\//.test(p) || /(^|\/)\.env/.test(p);
  if (bad) throw new ValidationError(`The path "${p}" cannot be edited by RankPilot.`);
  return p;
}

export async function listRepos(installationId: number): Promise<RepoInfo[]> {
  const token = await installationToken(installationId);
  const out: RepoInfo[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await ghRequest<{ repositories: { full_name: string; default_branch: string; private: boolean }[] }>(token, 'GET', `/installation/repositories?per_page=100&page=${page}`);
    out.push(...r.repositories.map((x) => ({ fullName: x.full_name, defaultBranch: x.default_branch, private: x.private })));
    if (r.repositories.length < 100) break;
  }
  return out;
}

/** The file paths of a repo at a branch (capped), for finding the file that renders a page. */
export async function listFiles(installationId: number, repo: string, ref: string): Promise<{ paths: string[]; truncated: boolean }> {
  assertRepo(repo);
  const token = await installationToken(installationId);
  const t = await ghRequest<{ tree: { path: string; type: string; size?: number }[]; truncated: boolean }>(token, 'GET', `/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  return { paths: t.tree.filter((e) => e.type === 'blob' && !/(^|\/)(node_modules|\.next|\.git)\//.test(e.path) && (e.size ?? 0) <= MAX_FILE_BYTES).map((e) => e.path), truncated: t.truncated };
}

export async function readFile(installationId: number, repo: string, path: string, ref: string): Promise<string> {
  assertRepo(repo);
  const token = await installationToken(installationId);
  const f = await ghRequest<{ content?: string; encoding?: string; type?: string }>(token, 'GET', `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`);
  if (f.type !== 'file' || f.encoding !== 'base64' || f.content === undefined) throw new AppError(422, 'NOT_A_FILE', `${path} is not a readable file.`);
  return Buffer.from(f.content, 'base64').toString('utf8');
}

export interface PullRequestInput { installationId: number; repo: string; base?: string; branch: string; files: FileEdit[]; title: string; body: string }
export interface PullRequestResult { url: string; number: number; branch: string; base: string; commitSha: string; files: string[] }

/**
 * Puts the edited files on a NEW branch in one commit and opens a pull request into the base branch. The base branch itself is
 * never written to: a person reviews and merges the pull request on GitHub.
 */
export async function openPullRequest(i: PullRequestInput): Promise<PullRequestResult> {
  assertRepo(i.repo);
  if (!i.files.length) throw new ValidationError('There is nothing to commit.');
  if (i.files.length > MAX_FILES) throw new ValidationError(`A pull request from RankPilot can change at most ${MAX_FILES} files.`);
  for (const f of i.files) {
    assertEditablePath(f.path);
    if (Buffer.byteLength(f.content, 'utf8') > MAX_FILE_BYTES) throw new ValidationError(`${f.path} is too large to commit.`);
  }
  const token = await installationToken(i.installationId);
  const api = (m: string, p: string, b?: unknown) => ghRequest<any>(token, m, `/repos/${i.repo}${p}`, b);

  const base = i.base ?? (await ghRequest<{ default_branch: string }>(token, 'GET', `/repos/${i.repo}`)).default_branch;
  const baseRef = await api('GET', `/git/ref/heads/${encodeURIComponent(base)}`);
  const baseSha: string = baseRef.object.sha;
  const baseCommit = await api('GET', `/git/commits/${baseSha}`);

  const tree = await api('POST', '/git/trees', {
    base_tree: baseCommit.tree.sha,
    tree: await Promise.all(i.files.map(async (f) => ({ path: f.path, mode: '100644', type: 'blob', sha: (await api('POST', '/git/blobs', { content: f.content, encoding: 'utf-8' })).sha }))),
  });
  const commit = await api('POST', '/git/commits', { message: `${i.title}\n\n${i.body}`.slice(0, 4000), tree: tree.sha, parents: [baseSha] });

  let branch = i.branch;
  for (let attempt = 0; ; attempt++) {
    try {
      await api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
      break;
    } catch (e) {
      if (attempt < 3 && e instanceof AppError && e.code === 'GITHUB_REJECTED') { branch = `${i.branch}-${attempt + 2}`; continue; }
      throw e;
    }
  }
  const pr = await api('POST', '/pulls', { title: i.title.slice(0, 200), head: branch, base, body: i.body.slice(0, 60_000) });
  return { url: pr.html_url, number: pr.number, branch, base, commitSha: commit.sha, files: i.files.map((f) => f.path) };
}
