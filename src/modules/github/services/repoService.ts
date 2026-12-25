import { AppError, ValidationError } from '../../../shared/errors';
import { ghRequest, installationToken } from './githubApi';

export interface RepoInfo { fullName: string; defaultBranch: string; private: boolean }
/** `content: null` deletes the file. */
export interface FileEdit { path: string; content: string | null }

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
/** Changes are one small file per page: a full pull request (see rollingService), its link files and the shared files. */
export const MAX_FILES = 250;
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

export interface PullRequestInput {
  installationId: number;
  repo: string;
  base?: string;
  branch: string;
  files: FileEdit[];
  title: string;
  /** the text, or a function of the branch name (which gets a number added when it is taken) */
  body: string | ((branch: string) => string);
  /** the commit's message (default: the title). Never the pull request's text: a word in it could trip a build rule. */
  message?: string;
}
export interface PullRequestResult { url: string; number: number; branch: string; base: string; commitSha: string; files: string[] }

type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;

const apiFor = async (installationId: number, repo: string): Promise<Api> => {
  assertRepo(repo);
  const token = await installationToken(installationId);
  return (m, p, b) => ghRequest(token, m, `/repos/${repo}${p}`, b);
};

function checkFiles(files: FileEdit[]): void {
  if (!files.length) throw new ValidationError('There is nothing to commit.');
  if (files.length > MAX_FILES) throw new ValidationError(`A pull request from RankPilot can change at most ${MAX_FILES} files.`);
  for (const f of files) {
    assertEditablePath(f.path);
    if (f.content !== null && Buffer.byteLength(f.content, 'utf8') > MAX_FILE_BYTES) throw new ValidationError(`${f.path} is too large to commit.`);
  }
}

/** One commit with these files on top of `parents`, starting from the tree of `treeOf`. The branch is not moved. */
async function createCommit(api: Api, i: { files: FileEdit[]; message: string; treeOf: string; parents: string[] }): Promise<string> {
  const from = await api('GET', `/git/commits/${i.treeOf}`);
  // the text goes along with the list of files: one request however many files there are (GitHub allows 80 writes a minute)
  const entries = i.files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', ...(f.content === null ? { sha: null } : { content: f.content }) }));
  const tree = await api('POST', '/git/trees', { base_tree: from.tree.sha, tree: entries });
  const commit = await api('POST', '/git/commits', { message: i.message.slice(0, 4000), tree: tree.sha, parents: i.parents });
  return commit.sha as string;
}

/**
 * Puts the edited files on a NEW branch in one commit and opens a pull request into the base branch. The base branch itself is
 * never written to: a person reviews and merges the pull request on GitHub.
 */
export async function openPullRequest(i: PullRequestInput): Promise<PullRequestResult> {
  checkFiles(i.files);
  const api = await apiFor(i.installationId, i.repo);
  const base = i.base ?? (await api<{ default_branch: string }>('GET', '')).default_branch;
  const baseSha: string = (await api('GET', `/git/ref/heads/${encodeURIComponent(base)}`)).object.sha;
  const commitSha = await createCommit(api, { files: i.files, message: i.message ?? i.title, treeOf: baseSha, parents: [baseSha] });

  let branch = i.branch;
  for (let attempt = 0; ; attempt++) {
    try {
      await api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commitSha });
      break;
    } catch (e) {
      if (attempt < 3 && e instanceof AppError && e.code === 'GITHUB_REJECTED') { branch = `${i.branch}-${attempt + 2}`; continue; }
      throw e;
    }
  }
  const body = typeof i.body === 'string' ? i.body : i.body(branch);
  const pr = await api('POST', '/pulls', { title: i.title.slice(0, 200), head: branch, base, body: body.slice(0, 60_000) });
  return { url: pr.html_url, number: pr.number, branch, base, commitSha, files: i.files.map((f) => f.path) };
}

export interface CommitInput {
  installationId: number;
  repo: string;
  branch: string;
  /** the commit the branch must still be at; anything newer is never overwritten */
  headSha: string;
  files: FileEdit[];
  message: string;
  /** also merge this commit of the base branch in: the new tree starts from it (used to clear a conflict) */
  mergeBase?: string;
}

/**
 * Adds one commit to a branch RankPilot opened. Never a force push: if someone else pushed in the meantime GitHub refuses,
 * and this throws BRANCH_MOVED so the caller can start again from the new state.
 */
export async function commitToBranch(i: CommitInput): Promise<string> {
  checkFiles(i.files);
  if (!/^rankpilot\//.test(i.branch)) throw new ValidationError('RankPilot only adds commits to its own branches.');
  const api = await apiFor(i.installationId, i.repo);
  const sha = await createCommit(api, { files: i.files, message: i.message, treeOf: i.mergeBase ?? i.headSha, parents: [i.headSha, ...(i.mergeBase ? [i.mergeBase] : [])] });
  try {
    await api('PATCH', `/git/refs/heads/${i.branch.split('/').map(encodeURIComponent).join('/')}`, { sha, force: false });
  } catch (e) {
    if (e instanceof AppError && e.code === 'GITHUB_REJECTED') throw new AppError(409, 'BRANCH_MOVED', 'The pull request changed on GitHub while RankPilot was adding to it.');
    throw e;
  }
  return sha;
}

/** Rewrites the title and text of a pull request. Returns whether it is still open. */
export async function updatePullRequest(i: { installationId: number; repo: string; number: number; title: string; body: string }): Promise<{ open: boolean; headSha: string; merged: boolean }> {
  const api = await apiFor(i.installationId, i.repo);
  const pr = await api('PATCH', `/pulls/${i.number}`, { title: i.title.slice(0, 200), body: i.body.slice(0, 60_000) });
  return { open: pr.state === 'open', headSha: pr.head?.sha ?? '', merged: Boolean(pr.merged ?? pr.merged_at) };
}

/** The newest commit of a branch. */
export async function branchHead(installationId: number, repo: string, branch: string): Promise<string> {
  const api = await apiFor(installationId, repo);
  return (await api('GET', `/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`)).object.sha as string;
}
