import crypto from 'node:crypto';
import { AppError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { claim, releaseLease } from '../../../shared/runtime/lease';
import { routeSegments } from '../editor/locate';
import { README_FILE, helperImportFor, siteLayout, wrapRoute } from '../editor/pageChanges';
import { GithubRollingPr, type LeanDoc } from '../models';
import { ghRequest, installationToken } from './githubApi';
import { findPullRequestByBranch, getPullRequest, type PrState } from './prService';
import { assertRepo, branchHead, commitToBranch, listFiles, openPullRequest, readFile, updatePullRequest, type FileEdit, type PullRequestResult } from './repoService';

/**
 * One open pull request per repository and kind of change. RankPilot adds each new batch to it as a commit, until a
 * person merges or closes it; the next batch then opens a new one. A person has one place to review, one merge, and one
 * production build, instead of a queue of pull requests that change the same files.
 *
 * The state on GitHub always wins over the stored one: it is read again before every write, commits are only ever added
 * on top of what is there (never forced), and if the pull request was merged in the middle, the batch goes into a new one.
 */

/** Changes to pages that exist, new guide pages, new listing hubs: each kind is reviewed differently, so each has its own pull request. */
export type Lane = 'pages' | 'new-pages' | 'hubs';
const BRANCH: Record<Lane, string> = { pages: 'updates', 'new-pages': 'new-pages', hubs: 'new-hubs' };
export interface LaneRef {
  installationId: number;
  repo: string;
  base: string;
  lane: Lane;
}

/** A person can read this many pages in one sitting; more wait until the pull request is merged or closed. */
export const MAX_PAGES_PER_PR = 25;

export const rollingDeps = {
  /** how long to wait for another worker that is adding to the same pull request */
  tries: 40,
  waitMs: 500,
  now: () => Date.now(),
  random: () => crypto.randomBytes(2).toString('hex'),
};

const keyOf = (l: LaneRef) => `${l.repo}#${l.base}#${l.lane}`.toLowerCase();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The open pull request of a lane as GitHub has it now, or null. Clears the stored one when it was merged or closed. */
async function currentOf(l: LaneRef, doc: LeanDoc): Promise<PrState | null> {
  let pr = doc.pr as { number: number; url: string; branch: string } | null;
  if (!pr && doc.opening) {
    // a run that died between opening the pull request and saving it: find it by its branch
    const found = await findPullRequestByBranch(l.installationId, l.repo, doc.opening);
    if (found) pr = { ...found, branch: doc.opening };
    await GithubRollingPr.updateOne({ _id: doc._id }, { $set: { pr, opening: null } });
  }
  if (!pr) return null;
  const st = await getPullRequest(l.installationId, l.repo, pr.number);
  const ours = st.state === 'open' && st.headRef.startsWith('rankpilot/') && (!st.headRepo || st.headRepo.toLowerCase() === l.repo.toLowerCase());
  if (ours) return st;
  await GithubRollingPr.updateOne({ _id: doc._id, 'pr.number': pr.number }, { $set: { pr: null, state: null } });
  return null;
}

/** The lane's open pull request, for reading only (previews, status). */
export async function peekLane(l: LaneRef): Promise<PrState | null> {
  const doc = (await GithubRollingPr.findOne({ key: keyOf(l) }).lean()) as LeanDoc | null;
  return doc ? currentOf(l, doc) : null;
}

/** Runs `work` while no one else can add to this lane's pull request. */
export async function withLane<T>(l: LaneRef, work: (open: PrState | null) => Promise<T>): Promise<T> {
  assertRepo(l.repo);
  const key = keyOf(l);
  await GithubRollingPr.updateOne({ key }, { $setOnInsert: { repo: l.repo, base: l.base, lane: l.lane }, $set: { installationId: l.installationId } }, { upsert: true }).catch((e: { code?: number }) => {
    if (e.code !== 11000) throw e; // two workers created it at the same moment: it exists, which is all that matters
  });
  const { _id } = (await GithubRollingPr.findOne({ key }, { _id: 1 }).lean()) as LeanDoc;
  let held: Awaited<ReturnType<typeof claim<LeanDoc>>> = null;
  for (let i = 0; !(held = await claim<LeanDoc>(GithubRollingPr, _id)); i++) {
    if (i >= rollingDeps.tries) throw new AppError(409, 'PR_BUSY', 'Another batch is being added to the pull request right now. Try again in a minute.');
    await sleep(rollingDeps.waitMs);
  }
  try {
    return await work(await currentOf(l, held.doc));
  } finally {
    await releaseLease(GithubRollingPr, _id, held.lease);
  }
}

/** The pull request was merged, closed or changed on GitHub while a batch was being added: start again from what is there now. */
const startAgain = (e: unknown) => e instanceof AppError && ['PR_CLOSED_MEANWHILE', 'BRANCH_MOVED'].includes(e.code);

/** Runs `work` on the lane, and again when a person merged, closed or edited the pull request in the middle of it. */
export async function inLane<T>(l: LaneRef, work: (open: PrState | null) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withLane(l, work);
    } catch (e) {
      if (attempt >= 3 || !startAgain(e)) throw e;
    }
  }
}

export interface LanePush {
  files: FileEdit[];
  message: string;
  title: string;
  /** the whole text of the pull request, for the branch it is on */
  body: (branch: string) => string;
}

/**
 * Adds a commit to the open pull request, or opens a new one when there is none. Throws PR_CLOSED_MEANWHILE when the
 * open one was merged or closed before the commit got in: the caller then works again from the base branch.
 */
export async function pushToLane(l: LaneRef, open: PrState | null, i: LanePush): Promise<PullRequestResult> {
  const key = keyOf(l);
  const now = new Date(rollingDeps.now());
  if (open) {
    const commitSha = i.files.length ? await commitToBranch({ installationId: l.installationId, repo: l.repo, branch: open.headRef, headSha: open.headSha, files: i.files, message: i.message }) : open.headSha;
    const after = await updatePullRequest({ installationId: l.installationId, repo: l.repo, number: open.number, title: i.title, body: i.body(open.headRef) });
    if (!after.open && after.headSha !== commitSha) {
      await GithubRollingPr.updateOne({ key }, { $set: { pr: null, state: null } });
      throw new AppError(409, 'PR_CLOSED_MEANWHILE', 'The pull request was merged or closed while RankPilot was adding to it.');
    }
    await GithubRollingPr.updateOne({ key }, { $set: { lastCommitAt: now } });
    return { url: open.url, number: open.number, branch: open.headRef, base: open.baseRef || l.base, commitSha, files: i.files.map((f) => f.path) };
  }
  const branch = `rankpilot/${BRANCH[l.lane]}-${now.toISOString().slice(0, 10)}-${rollingDeps.random()}`;
  await GithubRollingPr.updateOne({ key }, { $set: { opening: branch } });
  const pr = await openPullRequest({ installationId: l.installationId, repo: l.repo, base: l.base, branch, files: i.files, title: i.title, body: i.body, message: i.message });
  await GithubRollingPr.updateOne({ key }, { $set: { pr: { number: pr.number, url: pr.url, branch: pr.branch }, opening: null, state: null, lastCommitAt: now } });
  return pr;
}

// ------------------------------------------------------------------------------------------------ clearing a conflict

export interface RepairResult {
  status: 'clean' | 'repaired' | 'needs_person';
  note: string;
}

/**
 * When the base branch moved and GitHub can no longer merge the pull request, merges the base branch in with a normal
 * merge commit. It only does so when that is certain to be right: every file in the pull request is one of RankPilot's
 * own (a page file, the helper) or a route file whose only edit is RankPilot's two lines, which are made again on the
 * base branch's version. Anything else is left for a person.
 */
export async function repairConflict(l: LaneRef, pr: PrState): Promise<RepairResult> {
  if (pr.state !== 'open' || pr.mergeable !== false) return { status: 'clean', note: 'No conflict.' };
  const token = await installationToken(l.installationId);
  const baseSha = await branchHead(l.installationId, l.repo, l.base);
  const cmp = await ghRequest<{ merge_base_commit: { sha: string }; files?: { filename: string; status: string }[] }>(token, 'GET', `/repos/${l.repo}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(pr.headSha)}`);
  const from = cmp.merge_base_commit.sha;
  const { paths } = await listFiles(l.installationId, l.repo, baseSha);
  const layout = siteLayout(paths);
  const read = (p: string, ref: string) => readFile(l.installationId, l.repo, p, ref).catch(() => null);
  const files: FileEdit[] = [];
  for (const f of cmp.files ?? []) {
    const [head, base, before] = await Promise.all([f.status === 'removed' ? null : read(f.filename, pr.headSha), read(f.filename, baseSha), read(f.filename, from)]);
    const shared = f.filename === layout.helperPath || f.filename === `${layout.pagesDir}${README_FILE}`;
    if (shared) {
      if (head !== base) files.push({ path: f.filename, content: layout.helperPath === f.filename ? layout.helperSource : head });
      continue;
    }
    if (base === before) {
      files.push({ path: f.filename, content: head });
      continue;
    }
    if (head === base) continue;
    const segments = routeSegments(f.filename);
    if (segments && head !== null && base !== null && before !== null) {
      const again = (src: string) => wrapRoute(src, f.filename, segments, helperImportFor(f.filename, src, layout, paths)).content;
      if (again(before) === head) {
        const next = again(base);
        if (next !== base) files.push({ path: f.filename, content: next });
        continue;
      }
    }
    return { status: 'needs_person', note: `${f.filename} was changed both here and on ${l.base}, so a person has to choose.` };
  }
  if (!files.length) return { status: 'needs_person', note: `Everything in this pull request is already on ${l.base}.` };
  await commitToBranch({ installationId: l.installationId, repo: l.repo, branch: pr.headRef, headSha: pr.headSha, mergeBase: baseSha, files, message: `Merge ${l.base} into ${pr.headRef}` });
  logger.info({ repo: l.repo, number: pr.number }, 'pull request brought up to date with its base');
  return { status: 'repaired', note: `Brought up to date with ${l.base}.` };
}

/** Lanes with an open pull request, for the follow job and the status page. */
export async function openLanes(): Promise<LeanDoc[]> {
  return (await GithubRollingPr.find({ 'pr.number': { $exists: true } }).lean()) as LeanDoc[];
}

export async function saveLaneState(id: unknown, state: Record<string, unknown>): Promise<void> {
  await GithubRollingPr.updateOne({ _id: id }, { $set: { state } });
}
