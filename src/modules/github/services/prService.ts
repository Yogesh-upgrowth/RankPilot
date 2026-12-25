import { AppError } from '../../../shared/errors';
import type { OverrideData, OverrideEntry } from '../editor/overrides';
import { isEmptyEntry, isPagesFolder, pageFilePath, readPageFile, serializePage } from '../editor/pageChanges';
import { ghRequest, installationToken } from './githubApi';
import { assertRepo, listFiles, openPullRequest, readFile, type FileEdit, type PullRequestResult } from './repoService';

/**
 * Pull request state, build checks and merging, for the closed loop. Everything runs as the GitHub App installation
 * (no person's token), and only on repositories the installation was given.
 */

export interface PrState {
  number: number;
  url: string;
  state: 'open' | 'closed';
  merged: boolean;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  headSha: string;
  headRef: string;
  /** owner/name the branch lives in (a fork's differs from the repository) */
  headRepo?: string | null;
  baseRef: string;
  /** null while GitHub is still computing it */
  mergeable: boolean | null;
  mergeableState: string | null;
  files: string[];
}

export const repoApi = async (installationId: number, repo: string) => {
  assertRepo(repo);
  const token = await installationToken(installationId);
  return <T = any>(method: string, path: string, body?: unknown) => ghRequest<T>(token, method, `/repos/${repo}${path}`, body);
};

export async function getPullRequest(installationId: number, repo: string, number: number): Promise<PrState> {
  const api = await repoApi(installationId, repo);
  const pr = await api('GET', `/pulls/${number}`);
  const files = await api<{ filename: string }[]>('GET', `/pulls/${number}/files?per_page=100`);
  return {
    number: pr.number,
    url: pr.html_url,
    state: pr.state === 'open' ? 'open' : 'closed',
    merged: Boolean(pr.merged),
    mergedAt: pr.merged_at ?? null,
    mergeCommitSha: pr.merge_commit_sha ?? null,
    headSha: pr.head?.sha ?? '',
    headRef: pr.head?.ref ?? '',
    headRepo: pr.head?.repo?.full_name ?? null,
    baseRef: pr.base?.ref ?? '',
    mergeable: typeof pr.mergeable === 'boolean' ? pr.mergeable : null,
    mergeableState: pr.mergeable_state ?? null,
    files: files.map((f) => f.filename),
  };
}

/** The pull request opened from `branch` in this repository (open or closed), if any. */
export async function findPullRequestByBranch(installationId: number, repo: string, branch: string): Promise<{ number: number; url: string } | null> {
  const api = await repoApi(installationId, repo);
  const owner = repo.split('/')[0]!;
  const list = await api<{ number: number; html_url: string }[]>('GET', `/pulls?state=all&per_page=5&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  return list[0] ? { number: list[0].number, url: list[0].html_url } : null;
}

export interface CommitChecks {
  statuses: { context: string; state: string }[];
  checkRuns: { name: string; status: string; conclusion: string | null }[];
  /** the app lacks "Commit statuses: read" / "Checks: read" for this repository */
  statusesForbidden: boolean;
  checksForbidden: boolean;
}

const forbidden = (e: unknown) => e instanceof AppError && (e.statusCode === 403 || e.statusCode === 404);

/** Build results for one commit: commit statuses (Vercel posts one per deployment) and check runs. */
export async function getCommitChecks(installationId: number, repo: string, sha: string): Promise<CommitChecks> {
  const api = await repoApi(installationId, repo);
  const out: CommitChecks = { statuses: [], checkRuns: [], statusesForbidden: false, checksForbidden: false };
  try {
    const s = await api<{ statuses: { context: string; state: string }[] }>('GET', `/commits/${sha}/status`);
    out.statuses = (s.statuses ?? []).map((x) => ({ context: x.context, state: x.state }));
  } catch (e) {
    if (!forbidden(e)) throw e;
    out.statusesForbidden = true;
  }
  try {
    const c = await api<{ check_runs: { name: string; status: string; conclusion: string | null }[] }>('GET', `/commits/${sha}/check-runs?per_page=100`);
    out.checkRuns = (c.check_runs ?? []).map((x) => ({ name: x.name, status: x.status, conclusion: x.conclusion }));
  } catch (e) {
    if (!forbidden(e)) throw e;
    out.checksForbidden = true;
  }
  return out;
}

/**
 * Squash-merges a pull request, but only if its head is still `sha` (GitHub refuses otherwise), so nothing pushed
 * after RankPilot's own commit is ever merged without a person.
 */
export async function mergePullRequest(installationId: number, repo: string, number: number, sha: string, title: string): Promise<{ merged: boolean; sha: string | null; message: string }> {
  const api = await repoApi(installationId, repo);
  try {
    const r = await api<{ merged: boolean; sha: string; message: string }>('PUT', `/pulls/${number}/merge`, { merge_method: 'squash', sha, commit_title: title.slice(0, 200) });
    return { merged: Boolean(r.merged), sha: r.sha ?? null, message: r.message ?? '' };
  } catch (e) {
    return { merged: false, sha: null, message: e instanceof AppError ? e.message : 'GitHub refused the merge.' };
  }
}

const sameEntry = (a: OverrideEntry | null | undefined, b: OverrideEntry | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const serialize = (data: OverrideData) => `${JSON.stringify(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`;

export interface RevertInput {
  installationId: number;
  repo: string;
  base: string;
  /** the folder of page files (ends with "/"), or the single overrides.json of an older cycle */
  dataPath: string;
  /** per page key: the entry to restore (null = remove the page's entry) */
  restore: Record<string, OverrideEntry | null>;
  /** per page key: the entry RankPilot wrote; a page whose entry changed since is left alone */
  expected: Record<string, OverrideEntry>;
  branch: string;
  title: string;
  body: string;
}

const CHANGED_SINCE = 'The entry was changed after RankPilot wrote it, so it was left for a person.';

/** The file edits that put back what was there before, for pages stored one file each. */
async function revertPageFiles(i: RevertInput): Promise<{ files: FileEdit[]; reverted: string[]; skipped: { key: string; reason: string }[] }> {
  const { paths } = await listFiles(i.installationId, i.repo, i.base);
  const files: FileEdit[] = [];
  const reverted: string[] = [];
  const skipped: { key: string; reason: string }[] = [];
  for (const [key, entry] of Object.entries(i.restore)) {
    const path = pageFilePath({ pagesDir: i.dataPath }, key);
    const now = paths.includes(path) ? readPageFile(await readFile(i.installationId, i.repo, path, i.base)) : null;
    if (!now || serializePage(key, now.entry) !== serializePage(key, i.expected[key] ?? {})) {
      skipped.push({ key, reason: CHANGED_SINCE });
      continue;
    }
    files.push({ path, content: isEmptyEntry(entry) ? null : serializePage(key, entry!) });
    reverted.push(key);
  }
  return { files, reverted, skipped };
}

/** The same for older cycles, whose pages are all in one overrides.json. */
async function revertOverridesFile(i: RevertInput): Promise<{ files: FileEdit[]; reverted: string[]; skipped: { key: string; reason: string }[] }> {
  const raw = await readFile(i.installationId, i.repo, i.dataPath, i.base);
  let data: OverrideData;
  try {
    data = JSON.parse(raw) as OverrideData;
  } catch {
    throw new AppError(409, 'OVERRIDES_UNREADABLE', `${i.dataPath} is not valid JSON, so RankPilot did not touch it.`);
  }
  const reverted: string[] = [];
  const skipped: { key: string; reason: string }[] = [];
  for (const [key, entry] of Object.entries(i.restore)) {
    if (!sameEntry(data[key], i.expected[key])) {
      skipped.push({ key, reason: CHANGED_SINCE });
      continue;
    }
    if (entry) data[key] = entry;
    else delete data[key];
    reverted.push(key);
  }
  return { files: reverted.length ? [{ path: i.dataPath, content: serialize(data) }] : [], reverted, skipped };
}

/**
 * Undoes RankPilot's own changes for some pages in one pull request. Deterministic: only entries still exactly as
 * RankPilot left them are restored; anything edited since is reported and left for a person.
 */
export async function revertOverrides(i: RevertInput): Promise<{ reverted: string[]; skipped: { key: string; reason: string }[]; pullRequest: PullRequestResult | null }> {
  const { files, reverted, skipped } = await (isPagesFolder(i.dataPath) ? revertPageFiles(i) : revertOverridesFile(i));
  if (!reverted.length) return { reverted, skipped, pullRequest: null };
  const pullRequest = await openPullRequest({ installationId: i.installationId, repo: i.repo, base: i.base, branch: i.branch, files, title: i.title, body: i.body });
  return { reverted, skipped, pullRequest };
}
