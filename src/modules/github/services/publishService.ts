import { createHash } from 'node:crypto';
import { AppError, NotFoundError } from '../../../shared/errors';
import { decideMany, getHandoff } from '../../handoff/services/handoffService';
import type { HandoffChange, HandoffPack, HandoffPage } from '../../handoff/types';
import { dropChange, type ChangeRow } from '../../results/engine/entry';
import { SeoChange, type LeanDoc } from '../../results/models';
import { pageEvidence } from '../../results/services/evidence';
import { hostKey, isPageFile, mergeRows, propertyFor, recordOpened, refreshRows, restingPages, rowsOfPr, type OpenedRow, type Refreshed } from '../../results/services/ledger';
import { searchesOf } from '../../expert/searches';
import { RULES, notBetter } from '../../verification/better';
import { INDEXNOW_FILE } from '../../../shared/indexNow';
import { logger } from '../../../shared/logger';
import type { PageEdit } from '../editor/editEngine';
import { pathKey, type OverrideEntry } from '../editor/overrides';
import { isEmptyEntry, readPageFile, serializePage, siteLayout } from '../editor/pageChanges';
import { commitMessage, pullRequestBody, pullRequestTitle, type NotIncluded } from '../editor/prText';
import { GithubPublishDoc } from '../models';
import { planChanges, type ChangePlan, type PagePlan, type RepoView } from './changePlan';
import { getPullRequest, type PrState } from './prService';
import { findPreviewTag, previewSentence, repoSettings, takePreview } from './repoSettings';
import { MAX_FILES, listFiles, listRepos, openPullRequest, readFile, type FileEdit, type PullRequestResult } from './repoService';
import { MAX_PAGES_PER_PR, inLane, peekLane, pushToLane, repairConflict, type LaneRef } from './rollingService';

export interface HandoffPublishInput {
  userId: string;
  handoffId: string;
  installationId: number;
  repo: string;
  base?: string;
  dryRun: boolean;
  /** publish only these pages of the pack */
  pageUrls?: string[];
  /** publish only these change types (the closed loop sends titles and descriptions only) */
  types?: string[];
  /**
   * A branch and pull request of its own (the closed loop uses one per cycle, so a retried publish can find its own pull
   * request, and so a cycle can be merged and undone by itself). Without it the changes join RankPilot's one open pull request.
   */
  branch?: string;
  /** publish only these changes (a cycle that publishes changes a person approved) */
  onlyChangeIds?: string[];
  /** never publish these (changes waiting for a person's approval, or rejected) */
  excludeChangeIds?: string[];
  /** what made these changes, for the change ledger */
  source?: OpenedRow['source'];
  /** the person who read these words in RankPilot and chose to publish them; null for an automatic run */
  readBy?: string | null;
  /** RankPilot may merge this pull request itself (the closed loop with auto-merge on) */
  autoMerge?: boolean;
}

export interface HandoffOutcome {
  dryRun: boolean;
  repo: string;
  base: string;
  canOpen: boolean;
  /** why nothing can be published (null when it can) */
  reason: string | null;
  pages: PagePlan[];
  counts: { pages: number; changes: number; applied: number; notApplied: number };
  files: string[];
  ai: ChangePlan['ai'];
  /** the open pull request these changes join; null when a new one is needed */
  joins: { number: number; url: string } | null;
  pullRequest: PullRequestResult | null;
  /** the folder of page files and, per page key touched, its entry before and after (what a revert restores) */
  overrides: { path: string; before: Record<string, OverrideEntry | null>; after: Record<string, OverrideEntry> } | null;
  /** the site's title template suffix that was taken into account (" | Brand"), or null */
  titleSuffix: string | null;
  note: string;
}

interface Usable {
  page: HandoffPage;
  changes: HandoffChange[];
  /** changes nobody has read that are no better than what the page has now, and why */
  weak?: { change: HandoffChange; reason: string }[];
}
interface Job {
  i: HandoffPublishInput;
  usable: Usable[];
  repo: string;
  base: string;
  host: string;
  siteUrl: string;
}
interface Built {
  out: HandoffOutcome;
  plan: ChangePlan | null;
  /** what the pull request already holds, as its files are now */
  existing: Refreshed;
  rows: OpenedRow[];
  notIncluded: NotIncluded[];
  previewTag: string | null;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The repository, when the installation was given access to it. */
export async function grantedRepo(installationId: number, repo: string): Promise<{ fullName: string; defaultBranch: string }> {
  const hit = (await listRepos(installationId)).find((r) => r.fullName.toLowerCase() === repo.toLowerCase());
  if (!hit) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it on GitHub, then try again.');
  return hit;
}

/** The repository at one commit or branch; each file is read once. */
export async function repoView(installationId: number, repo: string, ref: string): Promise<RepoView> {
  const { paths } = await listFiles(installationId, repo, ref);
  const seen = new Map<string, Promise<string>>();
  const read = (p: string): Promise<string> => {
    let hit = seen.get(p);
    if (!hit) {
      hit = readFile(installationId, repo, p, ref);
      seen.set(p, hit);
      hit.catch(() => seen.delete(p));
    }
    return hit;
  };
  return { paths, read };
}

async function usableChanges(i: HandoffPublishInput): Promise<Usable[]> {
  const pack = (await getHandoff(i.handoffId)).report as HandoffPack;
  const wanted = i.types ? new Set(i.types) : null;
  const only = i.onlyChangeIds ? new Set(i.onlyChangeIds) : null;
  const pages = i.pageUrls ? new Set(i.pageUrls) : null;
  const excluded = new Set(i.excludeChangeIds ?? []);
  const usable = pack.pages
    .filter((p) => !pages || pages.has(p.pageUrl))
    .map((page) => ({ page, changes: page.changes.filter((c) => !c.verdict.doNotPublish && c.decision !== 'skipped' && c.decision !== 'published' && (!wanted || wanted.has(c.type)) && (!only || only.has(c.changeId)) && !excluded.has(c.changeId)) }))
    .filter((x) => x.changes.length);
  if (!usable.length) throw new AppError(409, 'NOTHING_TO_PUBLISH', wanted ? `This hand-off has no ${[...wanted].join(' or ').replace(/_/g, ' ')} changes that can be published.` : 'This hand-off has no changes that can be published (they were marked worse, skipped, or none were applied).');
  // a person who read the words has decided; what nobody read has to be better than what is there now
  if (i.readBy) return usable;
  const searches = await searchesOf(usable.map((u) => u.page.pageUrl));
  const judged = usable.map(({ page, changes }) => {
    const weak = changes.flatMap((change) => {
      const w = notBetter({ type: change.type, before: change.before, after: change.after, url: page.pageUrl, searches: [...(change.searches ?? []), ...searches(page.pageUrl)] });
      return w ? [{ change, reason: `${w.title}. ${w.detail}` }] : [];
    });
    return { page, weak, changes: changes.filter((c) => !weak.some((x) => x.change === c)) };
  });
  if (!judged.some((u) => u.changes.length)) throw new AppError(409, 'NOTHING_TO_PUBLISH', `None of these changes is better than what the pages have now. The first one: ${judged[0]!.weak[0]!.reason}`);
  return judged;
}

/** Why a page is left out of this batch: a page never has two changes waiting, and an automatic run leaves a tested page alone. */
async function leaveOut(job: Job, open: PrState | null): Promise<(url: string) => string | null> {
  const resting = await restingPages(job.host);
  return (url) => {
    const r = resting.get(pathKey(url));
    if (!r || r.handoffIds.has(job.i.handoffId)) return null;
    if (!job.i.readBy) return r.reason;
    // a person may add to a page in the same pull request; in another one the two would conflict
    return r.status === 'in_pr' && r.number !== open?.number ? `${r.reason} Merge or close it first.` : null;
  };
}

/** Works out a batch against what the pull request (or the base branch) holds right now. Nothing is written to GitHub. */
async function build(job: Job, open: PrState | null): Promise<Built> {
  const { i } = job;
  const view = await repoView(i.installationId, job.repo, open?.headSha ?? job.base);
  const existing = await refreshRows(open ? await rowsOfPr(job.repo, open.number, ['in_pr']) : [], view);
  const why = await leaveOut(job, open);
  const left = job.usable.map((u) => ({ ...u, reason: why(u.page.pageUrl) }));
  const use = left.filter((u) => !u.reason && u.changes.length);
  const skipped = (c: HandoffChange, reason: string) => ({ changeId: c.changeId, status: 'skipped' as const, reason, type: c.type });
  const weak = (u?: Usable) => (u?.weak ?? []).map((x) => skipped(x.change, x.reason));
  const plan = use.length ? await planChanges({ view, usable: use, handoffId: i.handoffId }) : null;
  const pages: PagePlan[] = [
    ...(plan?.pages ?? []).map((p) => ({ ...p, results: [...p.results, ...weak(use.find((u) => u.page.pageUrl === p.pageUrl))] })),
    ...left.filter((u) => !use.includes(u)).map((u) => ({ pageUrl: u.page.pageUrl, matchedFile: null, results: [...u.changes.map((c) => skipped(c, u.reason!)), ...weak(u)], hunks: [], needsAPerson: [] })),
  ];
  const results = pages.flatMap((p) => p.results);
  const applied = results.filter((r) => r.status === 'applied').length;
  const counts = { pages: pages.length, changes: results.length, applied, notApplied: results.length - applied };

  const evidence = await pageEvidence(job.siteUrl, use.map((u) => u.page.pageUrl));
  const rows: OpenedRow[] = (plan?.pages ?? []).flatMap((p) => {
    const ok = p.results.filter((r) => r.status === 'applied');
    if (!ok.length) return [];
    const path = pathKey(p.pageUrl);
    const byId = new Map(use.find((u) => u.page.pageUrl === p.pageUrl)!.changes.map((c) => [c.changeId, c]));
    const changes: ChangeRow[] = ok.map((r) => ({ changeId: r.changeId, type: r.type ?? 'change', before: byId.get(r.changeId)?.before ?? null, after: r.after ?? byId.get(r.changeId)?.after ?? '', ...(byId.get(r.changeId)?.searches ? { searches: byId.get(r.changeId)!.searches } : {}) }));
    const entry = plan!.entries.get(path);
    return [
      {
        siteUrl: job.siteUrl,
        installationId: i.installationId,
        repo: job.repo,
        base: job.base,
        pageUrl: p.pageUrl,
        path,
        source: i.source ?? { kind: 'handoff', id: i.handoffId },
        handoffId: i.handoffId,
        changes,
        readBy: i.readBy ?? null,
        why: evidence.get(path) ?? null,
        file: entry?.file ?? ok.find((r) => r.file)?.file ?? null,
        unwired: ok.every((r) => plan!.unwired.has(r.changeId)),
        titleSuffix: plan!.titleSuffix,
      },
    ];
  });

  const files = plan?.files ?? [];
  // a page that only gets a link to another page takes a second to read, so it does not count towards the limit
  const toRead = (list: { path: string; source?: { kind?: string } }[]) => list.filter((r) => r.source?.kind !== 'links').map((r) => r.path);
  const waiting = new Set(toRead(existing.rows as unknown as { path: string }[]));
  const total = new Set([...waiting, ...toRead(rows)]).size;
  let reason: string | null = null;
  const first = left.map((u) => u.reason ?? u.weak?.[0]?.reason).find(Boolean) ?? null;
  if (!plan) reason = left.length === 1 ? first : `Every one of these ${left.length} pages is left alone for now. ${first}`;
  else if (!plan.anyMatch) reason = `No page in ${job.repo} matches these URLs, so this does not look like the repository for ${job.host}. Choose that site's repository above (and add it on GitHub if it is not listed).`;
  else if (!applied) reason = `None of the ${plural(results.length, 'change')} could be applied to the code, so there is nothing to put in a pull request. The reason for each one is listed below.`;
  else if (rows.every((r) => r.unwired)) reason = 'No route file was found for any of the changed pages, so nothing would show on the site. A developer has to say which file renders them first.';
  else if (files.length > MAX_FILES) reason = `These changes touch ${files.length} files and one pull request carries at most ${MAX_FILES}. Accept fewer pages at once.`;
  else if (!files.length && !open) reason = `These changes are already on ${job.base}, so there is nothing to publish.`;
  else if (waiting.size && total > MAX_PAGES_PER_PR) reason = fullText(open!, waiting.size);

  const note = applied ? `${applied} of ${plural(results.length, 'change')} ${applied === 1 ? 'is' : 'are'} applied in ${plural(files.length, 'file')}.${counts.notApplied ? ` ${counts.notApplied} could not be applied and ${counts.notApplied === 1 ? 'is' : 'are'} listed with the reason.` : ''}` : '';
  const touched = [...(plan?.entries ?? [])];
  const overrides = touched.length ? { path: plan!.layout.pagesDir, before: Object.fromEntries(touched.map(([k, e]) => [k, e.before])), after: Object.fromEntries(touched.map(([k, e]) => [k, e.after])) } : null;
  const out: HandoffOutcome = { dryRun: i.dryRun, repo: job.repo, base: job.base, canOpen: !reason, reason, pages, counts, files: reason ? [] : files.map((f) => f.path), ai: plan?.ai ?? null, joins: open ? { number: open.number, url: open.url } : null, pullRequest: null, overrides, titleSuffix: plan?.titleSuffix ?? null, note };
  const notIncluded = pages.flatMap((p) => p.results.filter((r) => r.status !== 'applied').map((r) => ({ pageUrl: p.pageUrl, type: r.type ?? 'change', reason: r.reason ?? 'It could not be applied.' })));
  return { out, plan, existing, rows, notIncluded, previewTag: reason ? null : await findPreviewTag(view.paths, view.read) };
}

const fullText = (open: PrState, pages: number) => `Pull request #${open.number} already holds ${pages} pages, which is as many as one person can read at once. These changes are added once it is merged or closed.`;

interface PrCopy {
  files: FileEdit[];
  title: string;
  message: string;
  body: (branch: string) => string;
}

async function copyOf(job: Job, b: Built, own: boolean): Promise<PrCopy> {
  const files = b.plan!.files;
  const settings = await repoSettings(job.repo);
  const tag = files.length ? await takePreview(job.repo, b.previewTag) : null;
  const rows = mergeRows(b.existing.rows as never[], b.rows as never[]) as unknown as LeanDoc[];
  const layout = b.plan!.layout;
  const usesPages = rows.some((r) => String(r.file ?? '').startsWith(layout.pagesDir));
  return {
    files,
    title: pullRequestTitle(rows as never),
    message: commitMessage(b.rows as never, tag),
    body: (branch) =>
      pullRequestBody({
        repo: job.repo,
        branch,
        host: job.host,
        rows: rows as never,
        notIncluded: b.notIncluded,
        pagesDir: usesPages ? layout.pagesDir : null,
        helperPath: usesPages ? layout.helperPath : null,
        indexNow: b.plan!.indexNow,
        preview: previewSentence(settings, b.previewTag),
        kind: own ? (job.i.autoMerge ? 'loop-auto' : 'loop') : 'rolling',
      }),
  };
}

async function finish(job: Job, b: Built, pr: PullRequestResult, joined: boolean): Promise<HandoffOutcome> {
  await recordOpened(b.rows, { number: pr.number, url: pr.url, branch: pr.branch }, b.existing);
  await GithubPublishDoc.create({ userId: job.i.userId, handoffId: job.i.handoffId, pageUrl: `${plural(b.rows.length, 'page')} on ${job.host}`, repo: job.repo, pullRequestUrl: pr.url, pullRequestNumber: pr.number, branch: pr.branch, results: b.out.pages.flatMap((p) => p.results) });
  return { ...b.out, pullRequest: pr, note: `${b.out.note} ${joined ? `Added to pull request #${pr.number}, which was already open.` : 'The pull request is open.'} Review and merge it on GitHub.` };
}

/** One attempt at adding a batch to the site's open pull request (or opening it). */
async function publishInto(job: Job, lane: LaneRef, found: PrState | null): Promise<HandoffOutcome> {
  let open = found;
  if (open?.mergeable === false && (await repairConflict(lane, open)).status === 'repaired') open = await getPullRequest(lane.installationId, lane.repo, open.number);
  const b = await build(job, open);
  if (b.out.reason) {
    if (open && b.out.reason === fullText(open, new Set(b.existing.rows.filter((r) => r.source?.kind !== 'links').map((r) => r.path)).size)) throw new AppError(409, 'PR_FULL', b.out.reason);
    return b.out;
  }
  const pr = await pushToLane(lane, open, await copyOf(job, b, false));
  return finish(job, b, pr, Boolean(open));
}

/**
 * Publishes the accepted changes of a hand-off pack: they are added to the one pull request RankPilot keeps open for the
 * site, or to a new one when there is none (see rollingService). Titles, descriptions, added text, tables and links go
 * into one small file per page; anything else through literal edits made by the AI editor. A change that can be applied
 * neither way is listed with the reason. When nothing can be applied, nothing is written. The base branch is never written.
 */
export async function publishHandoff(i: HandoffPublishInput): Promise<HandoffOutcome> {
  return publishChanges(i, await usableChanges(i));
}

/**
 * RankPilot's own second look at what waits in its pull request: changes nobody has read and that today's rules would not
 * propose any more (verification/better.ts) are taken out again. The page keeps its other changes; its file goes when none
 * is left. Words a person read or wrote stay. Runs once for each new version of the rules.
 */
export async function takeBack(lane: LaneRef, open: PrState, now = new Date()): Promise<{ changes: number; pages: number }> {
  const view = await repoView(lane.installationId, lane.repo, open.headSha);
  const { rows } = await refreshRows(await rowsOfPr(lane.repo, open.number, ['in_pr']), view);
  const due = rows.filter((r) => !r.readBy && isPageFile(r.file) && (r.rules ?? 0) < RULES);
  const searches = await searchesOf(due.map((r) => r.pageUrl));
  const weak = due.flatMap((row) =>
    (row.changes as ChangeRow[]).flatMap((c) => {
      const w = c.edited ? null : notBetter({ type: c.type, before: c.before, after: c.after, url: row.pageUrl, searches: [...(c.searches ?? []), ...searches(row.pageUrl)] });
      return w ? [{ row, c, reason: `${w.title}. ${w.detail}` }] : [];
    }),
  );
  const rest = (r: LeanDoc) => (r.changes as ChangeRow[]).filter((c) => !weak.some((w) => w.row === r && w.c === c));
  if (weak.length) {
    const files = new Map<string, { path: string; entry: OverrideEntry }>();
    for (const { row, c } of weak) {
      let f = files.get(row.file);
      if (!f) {
        const at = readPageFile(await view.read(row.file));
        if (!at) continue;
        files.set(row.file, (f = { path: at.path, entry: structuredClone(at.entry) }));
      }
      dropChange(f.entry, row.handoffId ?? null, c);
    }
    const kept: LeanDoc[] = rows.flatMap((r) => (rest(r).length ? [{ ...r, changes: rest(r) } as LeanDoc] : []));
    const layout = siteLayout(view.paths);
    const usesPages = kept.some((r) => String(r.file ?? '').startsWith(layout.pagesDir));
    const [settings, tag] = await Promise.all([repoSettings(lane.repo), findPreviewTag(view.paths, view.read)]);
    await pushToLane(lane, open, {
      files: [...files].map(([path, f]) => ({ path, content: isEmptyEntry(f.entry) ? null : serializePage(f.path, f.entry) })),
      message: [`SEO: take back ${plural(weak.length, 'change')}`, '', ...new Set(weak.map((w) => `- ${w.row.path}`))].join('\n'),
      title: pullRequestTitle(kept as never),
      body: (branch) =>
        pullRequestBody({
          repo: lane.repo,
          branch,
          host: hostKey(rows[0]!.pageUrl),
          rows: kept as never,
          notIncluded: weak.map((w) => ({ pageUrl: w.row.pageUrl, type: w.c.type, reason: `RankPilot took it back. ${w.reason}` })),
          pagesDir: usesPages ? layout.pagesDir : null,
          helperPath: usesPages ? layout.helperPath : null,
          indexNow: view.paths.find((p) => p.endsWith(INDEXNOW_FILE)) ?? null,
          preview: previewSentence(settings, tag),
          kind: 'rolling',
        }),
    });
  }
  for (const r of due) {
    const why = weak.filter((w) => w.row === r).map((w) => w.reason);
    await SeoChange.updateOne({ _id: r._id, status: 'in_pr' }, { $set: { rules: RULES, ...(rest(r).length ? { changes: rest(r) } : { status: 'withdrawn', closedAt: now, note: why.join(' ') }) } });
  }
  for (const id of new Set(weak.map((w) => w.row.handoffId as string | null))) {
    if (!id) continue;
    const mine = weak.filter((w) => w.row.handoffId === id);
    await decideMany(id, mine.map((w) => w.c.changeId), 'skipped', `RankPilot took this back from pull request #${open.number}. ${mine[0]!.reason}`, now).catch((e: Error) => logger.warn({ err: e.message, handoffId: id }, 'change pack not updated'));
  }
  return { changes: weak.length, pages: new Set(weak.map((w) => w.row.path)).size };
}

/**
 * Adds links from pages of the site to other pages of it, to the same pull request. `text` is what the reader sees. The
 * links join the list of related pages after the text; no sentence of the page is touched.
 */
export async function publishLinks(i: { userId: string; installationId: number; repo: string; base?: string; dryRun?: boolean; links: { from: string; to: string; text: string }[] }): Promise<HandoffOutcome> {
  const by = new Map<string, HandoffChange[]>();
  for (const l of i.links) {
    const change = { changeId: `LNK-${createHash('sha1').update(`${l.from}\n${l.to}`).digest('hex').slice(0, 10)}`, type: 'insert_link', before: null, after: `[${l.text.replace(/[[\]]/g, '').slice(0, 110)}](${l.to})` };
    by.set(l.from, [...(by.get(l.from) ?? []), change as unknown as HandoffChange]);
  }
  if (!by.size) throw new AppError(409, 'NOTHING_TO_PUBLISH', 'There is no link to add.');
  const usable = [...by].map(([pageUrl, changes]) => ({ page: { pageUrl, changes } as unknown as HandoffPage, changes }));
  return publishChanges({ userId: i.userId, installationId: i.installationId, repo: i.repo, base: i.base, dryRun: i.dryRun ?? false, handoffId: 'links', source: { kind: 'links', id: null }, readBy: null }, usable);
}

async function publishChanges(i: HandoffPublishInput, usable: Usable[]): Promise<HandoffOutcome> {
  const repo = await grantedRepo(i.installationId, i.repo);
  const first = usable[0]!.page.pageUrl;
  const job: Job = { i, usable, repo: repo.fullName, base: i.base ?? repo.defaultBranch, host: hostKey(first), siteUrl: await propertyFor(first) };
  if (i.branch) {
    const b = await build(job, null);
    if (b.out.reason || i.dryRun) return b.out;
    const pr = await openPullRequest({ installationId: i.installationId, repo: job.repo, base: job.base, branch: i.branch, ...(await copyOf(job, b, true)) });
    return finish(job, b, pr, false);
  }
  const lane: LaneRef = { installationId: i.installationId, repo: job.repo, base: job.base, lane: 'pages' };
  if (i.dryRun) return (await build(job, await peekLane(lane))).out;
  return inLane(lane, (open) => publishInto(job, lane, open));
}

export interface PublishInput { userId: string; handoffId: string; pageUrl: string; installationId: number; repo: string; base?: string; dryRun: boolean; readBy?: string | null }
export interface PublishOutcome extends Omit<HandoffOutcome, 'pages'> {
  pageUrl: string;
  matchedFile: string | null;
  results: PagePlan['results'];
  hunks: PageEdit['hunks'];
  needsAPerson: PagePlan['needsAPerson'];
}

/** The same for one page of a pack. */
export async function publishPage(i: PublishInput): Promise<PublishOutcome> {
  const pack = (await getHandoff(i.handoffId)).report as HandoffPack;
  if (!pack.pages.some((p) => p.pageUrl === i.pageUrl)) throw new NotFoundError('That page in the hand-off');
  const { pages, ...rest } = await publishHandoff({ userId: i.userId, handoffId: i.handoffId, installationId: i.installationId, repo: i.repo, base: i.base, dryRun: i.dryRun, readBy: i.readBy, pageUrls: [i.pageUrl] });
  const page = pages[0]!;
  return { ...rest, pageUrl: page.pageUrl, matchedFile: page.matchedFile, results: page.results, hunks: page.hunks, needsAPerson: page.needsAPerson };
}
