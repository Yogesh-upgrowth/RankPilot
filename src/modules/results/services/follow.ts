import { defineJob } from '../../../shared/jobs/queue';
import { logger } from '../../../shared/logger';
import { hasTime } from '../../../shared/runtime/background';
import { pingIndexNow, resubmitSitemaps, type StepResult } from '../../campaigns/notify';
import { readPageFile } from '../../github/editor/pageChanges';
import { pathKey } from '../../github/editor/overrides';
import { findProduction } from '../../github/services/previewService';
import { getPullRequest, type PrState } from '../../github/services/prService';
import { repoView, takeBack } from '../../github/services/publishService';
import { RULES } from '../../verification/better';
import { openLanes, repairConflict, saveLaneState, withLane, type Lane } from '../../github/services/rollingService';
import { decideMany } from '../../handoff/services/handoffService';
import { ImpactDoc } from '../../impact-tracker/models';
import { createImpact } from '../../impact-tracker/services/impactService';
import { templatePattern } from '../../search-gaps/services/templates';
import { gscRuntime } from '../../search-console/client/googleClient';
import { getAccessToken, pagesInRange, type RangeMetrics } from '../../search-console/services/gscService';
import { InventoryPage } from '../../url-inventory/models';
import { expectFrom, markEdited, type ChangeRow } from '../engine/entry';
import { readResult, sum, type Comparison, type Reading } from '../engine/measure';
import { SeoChange, type LeanDoc } from '../models';
import { DAY, hostKey, isPageFile, refreshRows, rowsOfPr } from './ledger';
import { checkLivePage } from './livePage';

/**
 * Follows every change after its pull request was opened, so that nobody has to ask what happened to it:
 *
 *   1. pull requests   merged: what really landed is read from the site's repository; closed: the pages rest for 28 days;
 *                      open: pages a person took out are noted, a conflict with the base branch is cleared, and changes
 *                      RankPilot itself would no longer propose are taken back
 *   2. the live page   minutes after the merge: does the page show the new words? Then search engines are told
 *   3. Google's visit  when did Google read the new version
 *   4. results         after 7, 14 and 28 days: clicks and views next to similar pages nobody changed
 *
 * Every step reads its work from the change ledger and can stop anywhere: the next run goes on where it left off.
 */

export const followDeps = {
  now: () => Date.now(),
  /** pages opened per run */
  livePerRun: 25,
};

/** Called after a pull request was merged or closed (campaigns add the batches that were waiting for room). */
export const followHooks: { settled: ((e: { repo: string; number: number; merged: boolean; mergedAt: Date | null }) => Promise<void>)[] } = { settled: [] };

export interface FollowSummary {
  pullRequests: number;
  merged: number;
  closed: number;
  repaired: number;
  live: number;
  notLive: number;
  readByGoogle: number;
  measured: number;
  notes: string[];
}

export const CHECKPOINTS = [7, 14, 28] as const;
/** Search Console numbers are complete about three days later. */
const LAG_DAYS = 3;
const MIN = 60_000;
/** how long to wait before looking at the live page again; after the last one a person has to look */
const LOOK_AGAIN = [5 * MIN, 10 * MIN, 30 * MIN, 2 * 60 * MIN, 6 * 60 * MIN, DAY, 2 * DAY];

const iso = (t: number): string => new Date(t).toISOString().slice(0, 10);
const midnight = (d: Date | number): number => Math.floor(new Date(d).getTime() / DAY) * DAY;
/** When a checkpoint can be read: the day after its last full day of data. */
export const dueAt = (liveAt: Date, days: number): Date => new Date(midnight(liveAt) + (days + LAG_DAYS + 1) * DAY);

const groupBy = <T,>(rows: T[], key: (r: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return m;
};
const idsOf = (rows: LeanDoc[]) => [...new Set(rows.flatMap((r) => (r.changes as ChangeRow[]).map((c) => c.changeId)))];

// ----------------------------------------------------------------------------------------------- 1. pull requests

/** The change packs learn what became of their changes. The closed loop keeps its own packs up to date. */
async function tellPacks(rows: LeanDoc[], decision: 'published' | 'skipped', note: string, at: Date): Promise<void> {
  for (const [handoffId, own] of groupBy(rows.filter((r) => r.handoffId && r.source?.kind !== 'loop'), (r) => r.handoffId as string)) {
    await decideMany(handoffId, idsOf(own), decision, note, at).catch((e: Error) => logger.warn({ err: e.message, handoffId }, 'change pack not updated'));
  }
}

async function settleMerged(rows: LeanDoc[], st: PrState, g: { installationId: number; repo: string; base: string }): Promise<void> {
  const now = new Date(followDeps.now());
  const mergedAt = new Date(st.mergedAt ?? now);
  const view = await repoView(g.installationId, g.repo, st.mergeCommitSha ?? g.base);
  const { rows: landed, gone } = await refreshRows(rows, view);
  await tellPacks(landed, 'published', `Merged in pull request #${st.number}.`, mergedAt);
  await tellPacks(gone, 'skipped', `A person left this page out of pull request #${st.number}.`, now);
  // the older per-pack tracking, from the day of the merge
  for (const [handoffId, own] of groupBy(landed.filter((r) => r.handoffId && r.source?.kind !== 'loop' && !(r.source?.skip ?? []).includes('track')), (r) => r.handoffId as string)) {
    if (await ImpactDoc.exists({ handoffId, publishedAt: iso(mergedAt.getTime()) })) continue;
    await createImpact({ handoffId, siteUrl: own[0]!.siteUrl, publishedAt: iso(mergedAt.getTime()), windowDays: 28, changeIds: idsOf(own) }).catch((e: Error) => logger.warn({ err: e.message, handoffId }, 'impact tracking not started'));
  }
  for (const r of gone) await SeoChange.updateOne({ _id: r._id, status: 'in_pr' }, { $set: { status: 'left_out', closedAt: now, note: 'A person left this page out of the pull request.', 'pr.mergeSha': st.mergeCommitSha } });
  for (const r of landed) {
    const entry = isPageFile(r.file) ? (readPageFile(await view.read(r.file))?.entry ?? null) : null;
    const set = r.unwired
      ? { status: 'not_live', note: 'The words are in the site’s code, but no page file shows them yet. A developer has to connect this page.', nextCheckAt: null }
      : { status: 'merged', nextCheckAt: new Date(Math.max(now.getTime(), mergedAt.getTime() + LOOK_AGAIN[0]!)), note: null };
    await SeoChange.updateOne({ _id: r._id, status: 'in_pr' }, { $set: { ...set, changes: r.changes, expect: expectFrom(entry, r.changes as ChangeRow[], r.titleSuffix ?? null), mergedAt, tries: 0, 'pr.mergeSha': st.mergeCommitSha } });
  }
}

async function settleClosed(rows: LeanDoc[], st: PrState): Promise<void> {
  const now = new Date(followDeps.now());
  await tellPacks(rows, 'skipped', `Pull request #${st.number} was closed without merging.`, now);
  await SeoChange.updateMany({ _id: { $in: rows.map((r) => r._id) }, status: 'in_pr' }, { $set: { status: 'closed', closedAt: now, nextCheckAt: null, note: 'The pull request was closed without merging.' } });
}

interface PrGroup {
  installationId: number;
  repo: string;
  base: string;
  number: number;
}

async function onePullRequest(g: PrGroup, lane: LeanDoc | undefined, out: FollowSummary): Promise<void> {
  const st = await getPullRequest(g.installationId, g.repo, g.number);
  const rows = await rowsOfPr(g.repo, g.number, ['in_pr']);
  if (st.merged) {
    await settleMerged(rows, st, g);
    out.merged++;
  } else if (st.state === 'closed') {
    await settleClosed(rows, st);
    out.closed++;
  } else {
    let note = st.mergeable === false ? `It conflicts with ${g.base}.` : null;
    if (st.mergeable === false && lane) {
      const ref = { installationId: g.installationId, repo: g.repo, base: g.base, lane: lane.lane as Lane };
      const fixed = await withLane(ref, async (open) => (open && open.number === g.number ? repairConflict(ref, open) : null));
      if (fixed?.status === 'repaired') out.repaired++;
      note = fixed && fixed.status !== 'clean' ? fixed.note : note;
    }
    if (lane?.state?.headSha !== st.headSha) {
      const fresh = await refreshRows(rows, await repoView(g.installationId, g.repo, st.headSha));
      const now = new Date(followDeps.now());
      for (const r of fresh.gone) await SeoChange.updateOne({ _id: r._id, status: 'in_pr' }, { $set: { status: 'left_out', closedAt: now, note: 'A person took this page out of the pull request.' } });
      await tellPacks(fresh.gone, 'skipped', `A person took this page out of pull request #${g.number}.`, now);
      for (const r of fresh.rows) await SeoChange.updateOne({ _id: r._id, status: 'in_pr' }, { $set: { changes: markEdited((rows.find((x) => x._id === r._id)?.changes ?? []) as ChangeRow[], r.changes as ChangeRow[]) } });
    }
    if (lane && rows.some((r) => !r.readBy && isPageFile(r.file) && (r.rules ?? 0) < RULES)) {
      const ref = { installationId: g.installationId, repo: g.repo, base: g.base, lane: lane.lane as Lane };
      const back = await withLane(ref, async (open) => (open && open.number === g.number ? takeBack(ref, open, new Date(followDeps.now())) : null));
      if (back?.changes) out.notes.push(`${back.changes} change${back.changes === 1 ? '' : 's'} on ${back.pages} page${back.pages === 1 ? '' : 's'} taken back from pull request #${g.number}: no better than what the pages have now.`);
    }
    if (lane) await saveLaneState(lane._id, { at: new Date(followDeps.now()).toISOString(), headSha: st.headSha, mergeable: st.mergeable, note });
    return;
  }
  for (const h of followHooks.settled) await h({ repo: g.repo, number: g.number, merged: st.merged, mergedAt: st.mergedAt ? new Date(st.mergedAt) : null }).catch((e: Error) => out.notes.push(`After pull request #${g.number}: ${e.message}`));
}

async function pullRequests(out: FollowSummary, deadline: number): Promise<void> {
  const groups = (await SeoChange.aggregate([{ $match: { status: 'in_pr' } }, { $group: { _id: { repo: '$repo', number: '$pr.number' }, installationId: { $last: '$installationId' }, base: { $last: '$base' } } }, { $sort: { '_id.number': 1 } }])) as { _id: { repo: string; number: number }; installationId: number; base: string }[];
  const lanes = new Map((await openLanes()).map((l) => [`${l.repo}#${l.pr.number}`, l]));
  for (const x of groups) {
    if (!hasTime(deadline, 25_000)) return void out.notes.push('Out of time: the other pull requests are read in the next run.');
    const g: PrGroup = { installationId: x.installationId, repo: x._id.repo, base: x.base, number: x._id.number };
    out.pullRequests++;
    await onePullRequest(g, lanes.get(`${g.repo}#${g.number}`), out).catch((e: Error) => out.notes.push(`Pull request #${g.number} on ${g.repo} could not be read: ${e.message}`));
  }
}

// ----------------------------------------------------------------------------------------------- 2. the live page

const failed = (e: Error): StepResult => ({ status: 'failed', detail: e.message });

/** Search engines hear about pages once they really show the new words, never before. */
async function tell(siteUrl: string, rows: LeanDoc[]): Promise<void> {
  const wanted = (step: string) => [...new Set(rows.filter((r) => !(r.source?.skip ?? []).includes(step)).map((r) => r.pageUrl as string))];
  const off: StepResult = { status: 'skipped', detail: 'Switched off.' };
  const [ping, maps, watch] = [wanted('indexnow'), wanted('sitemap'), wanted('inspect')];
  const again = await InventoryPage.updateMany({ siteUrl, url: { $in: watch } }, { $set: { inspectedAt: null } }).catch(() => ({ modifiedCount: 0 }));
  const steps = [
    { id: 'indexnow', name: 'Bing and others (IndexNow)', ...(ping.length ? await pingIndexNow(ping).catch(failed) : off) },
    { id: 'sitemap', name: 'Google: read the sitemaps again', ...(maps.length ? await resubmitSitemaps(siteUrl).catch(failed) : off) },
    { id: 'inspect', name: 'Watch for Google’s next visit', ...(watch.length ? { status: 'done' as const, detail: `${again.modifiedCount} page${again.modifiedCount === 1 ? '' : 's'} checked first in the daily URL Inspection.` } : off) },
  ];
  await SeoChange.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $set: { told: { at: new Date(followDeps.now()).toISOString(), steps } } });
}

async function livePages(out: FollowSummary, deadline: number): Promise<void> {
  const now = followDeps.now();
  const rows = (await SeoChange.find({ status: 'merged', nextCheckAt: { $lte: new Date(now) } }).sort({ nextCheckAt: 1 }).limit(followDeps.livePerRun).lean()) as LeanDoc[];
  const live: LeanDoc[] = [];
  const deployed = new Map<string, Promise<string>>();
  const look = async (r: LeanDoc): Promise<void> => {
    const c = await checkLivePage(r.pageUrl, r.expect ?? {});
    let ok = c.ok;
    let note: string | null = null;
    if (!ok && c.blocked && r.pr?.mergeSha) {
      // the site does not let RankPilot in: the finished deployment of this very commit is the next best evidence
      const key = `${r.repo}@${r.pr.mergeSha}`;
      if (!deployed.has(key)) deployed.set(key, findProduction(r.installationId, r.repo, r.pr.mergeSha).catch(() => 'none'));
      if ((await deployed.get(key)) === 'ready') {
        ok = true;
        note = `${c.problems[0]} The site finished deploying this change, so it is counted as live.`;
      }
    }
    const at = new Date(followDeps.now());
    const days = Math.round((at.getTime() - new Date(r.mergedAt).getTime()) / DAY);
    const wait = LOOK_AGAIN[(r.tries as number) + 1];
    if (!ok && !wait && [401, 403, 429].includes(c.status ?? 0)) {
      // no look and no word from the host: a page nobody showed us is not a page without the change
      ok = true;
      note = `${c.problems[0]} The change was merged ${days} days ago, so it is counted as live.`;
    }
    const seen = { at: at.toISOString(), status: c.status, ok: c.ok, title: c.title, problems: c.problems };
    if (ok) {
      const res = await SeoChange.updateOne({ _id: r._id, status: 'merged' }, { $set: { status: 'live', liveAt: at, live: seen, note, tries: 0, nextCheckAt: dueAt(at, CHECKPOINTS[0]) } });
      if (res.modifiedCount) live.push(r);
      return;
    }
    if (wait) await SeoChange.updateOne({ _id: r._id, status: 'merged' }, { $set: { live: seen, nextCheckAt: new Date(at.getTime() + wait) }, $inc: { tries: 1 } });
    else {
      await SeoChange.updateOne({ _id: r._id, status: 'merged' }, { $set: { status: 'not_live', live: seen, nextCheckAt: null, note: `The page does not show the change ${days} days after the merge. ${c.problems[0] ?? ''}`.trim() } });
      out.notLive++;
    }
  };
  // four at a time: quick, and no burst on the website
  for (let i = 0; i < rows.length && hasTime(deadline, 30_000); i += 4) await Promise.all(rows.slice(i, i + 4).map(look));
  out.live += live.length;
  for (const [siteUrl, own] of groupBy(live, (r) => r.siteUrl as string)) await tell(siteUrl, own);
}

// ----------------------------------------------------------------------------------------------- 3. Google's visit

/** Google is asked about a page twice a day until it has read the new version. */
const ASK_GOOGLE_AGAIN = 12 * 3600_000;

async function googleVisits(out: FollowSummary, deadline: number): Promise<void> {
  const now = followDeps.now();
  const due = { $or: [{ googleAskedAt: null }, { googleAskedAt: { $lte: new Date(now - ASK_GOOGLE_AGAIN) } }] };
  const rows = (await SeoChange.find({ status: { $in: ['live', 'measured'] }, crawledAt: null, liveAt: { $gte: new Date(now - 60 * DAY) }, ...due }, { siteUrl: 1, pageUrl: 1, liveAt: 1 }).sort({ googleAskedAt: 1, liveAt: 1 }).limit(60).lean()) as LeanDoc[];
  for (const [siteUrl, own] of groupBy(rows, (r) => r.siteUrl as string)) {
    // the daily inventory may have asked already
    const pages = (await InventoryPage.find({ siteUrl, url: { $in: own.map((r) => r.pageUrl) } }, { url: 1, lastCrawlTime: 1 }).lean()) as LeanDoc[];
    const known = new Map(pages.map((p) => [p.url as string, p.lastCrawlTime as string | null]));
    let token: string | null = null;
    for (const r of own) {
      if (!hasTime(deadline, 15_000)) return;
      const after = (t: string | null | undefined): Date | null => (t && new Date(t) > new Date(r.liveAt) ? new Date(t) : null);
      let read = after(known.get(r.pageUrl));
      if (!read) {
        token ??= await getAccessToken();
        const seen = await gscRuntime.client.inspectUrl(token, siteUrl, r.pageUrl);
        read = after(seen.lastCrawlTime);
        await SeoChange.updateOne({ _id: r._id }, { $set: { googleAskedAt: new Date(now), google: { at: new Date(now).toISOString(), state: seen.coverageState, lastCrawlTime: seen.lastCrawlTime } } });
      }
      if (!read) continue;
      await SeoChange.updateOne({ _id: r._id }, { $set: { crawledAt: read } });
      out.readByGoogle++;
    }
  }
}

// ----------------------------------------------------------------------------------------------- 4. results

interface Windows {
  before: [string, string];
  after: [string, string];
}
/** The same number of days before and after; the day it went live belongs to neither. */
export const windowsFor = (liveAt: Date, days: number): Windows => {
  const d = midnight(liveAt);
  return { before: [iso(d - days * DAY), iso(d - DAY)], after: [iso(d + DAY), iso(d + days * DAY)] };
};

/** Pages nobody changed around these days: the same kind of page when there are enough, else the whole site. */
function compareWith(url: string, before: RangeMetrics[], after: Map<string, RangeMetrics>, changed: Set<string>): Comparison | null {
  const free = before.filter((p) => !changed.has(pathKey(p.url)));
  const kind = templatePattern(url);
  const same = free.filter((p) => templatePattern(p.url) === kind);
  const views = (rows: RangeMetrics[]) => rows.reduce((t, r) => t + r.impressions, 0);
  const group = same.length >= 5 && views(same) >= 200 ? same : free;
  if (!group.length) return null;
  return { pages: group.length, before: sum(group), after: sum(group.map((p) => after.get(p.url) ?? { clicks: 0, impressions: 0 })) };
}

async function results(out: FollowSummary, deadline: number): Promise<void> {
  const now = new Date(followDeps.now());
  const due = (await SeoChange.find({ status: 'live', nextCheckAt: { $lte: now } }).sort({ nextCheckAt: 1 }).limit(200).lean()) as LeanDoc[];
  const nextOf = (r: LeanDoc) => CHECKPOINTS.find((d) => !(r.checkpoints ?? []).some((c: { days: number }) => c.days === d)) ?? null;
  for (const [, group] of groupBy(due, (r) => `${r.siteUrl}|${iso(midnight(r.liveAt))}|${nextOf(r)}`)) {
    const days = nextOf(group[0]!);
    if (!days) {
      await SeoChange.updateMany({ _id: { $in: group.map((r) => r._id) } }, { $set: { status: 'measured', nextCheckAt: null } });
      continue;
    }
    if (!hasTime(deadline, 25_000)) return void out.notes.push('Out of time: the other results are read in the next run.');
    const siteUrl = group[0]!.siteUrl as string;
    const w = windowsFor(group[0]!.liveAt, days);
    let before: RangeMetrics[];
    let after: RangeMetrics[];
    try {
      [before, after] = await Promise.all([pagesInRange(siteUrl, ...w.before), pagesInRange(siteUrl, ...w.after)]);
    } catch (e) {
      out.notes.push(`Results of ${siteUrl} could not be read: ${(e as Error).message}`);
      await SeoChange.updateMany({ _id: { $in: group.map((r) => r._id) } }, { $set: { nextCheckAt: new Date(now.getTime() + DAY / 2) } });
      continue;
    }
    const start = new Date(`${w.before[0]}T00:00:00Z`);
    const changed = new Set(((await SeoChange.find({ host: hostKey(siteUrl), mergedAt: { $gte: start } }, { path: 1 }).lean()) as LeanDoc[]).map((r) => r.path as string));
    const beforeBy = new Map(before.map((p) => [pathKey(p.url), p]));
    const afterBy = new Map(after.map((p) => [pathKey(p.url), p]));
    const afterUrl = new Map(after.map((p) => [p.url, p]));
    const none = { clicks: 0, impressions: 0, position: null };
    for (const r of group) {
      const reading: Reading = readResult({ days, before: sum([beforeBy.get(r.path) ?? none]), after: sum([afterBy.get(r.path) ?? none]), comparison: compareWith(r.pageUrl, before, afterUrl, changed) });
      // Google has to read the new version before it can change anything (known only when Google was asked since)
      const asked = r.googleAskedAt && new Date(r.googleAskedAt).getTime() > midnight(r.liveAt) + days * DAY;
      const checkpoint = { ...reading, at: now.toISOString(), windows: w, ...(asked && !r.crawledAt ? { verdict: 'not_read_yet' as const, text: `Google had not read the new version of this page after ${days} days, so it cannot have had an effect yet.` } : {}) };
      const next = CHECKPOINTS[CHECKPOINTS.indexOf(days as (typeof CHECKPOINTS)[number]) + 1];
      await SeoChange.updateOne({ _id: r._id, 'checkpoints.days': { $ne: days } }, { $push: { checkpoints: checkpoint }, $set: next ? { nextCheckAt: dueAt(r.liveAt, next) } : { status: 'measured', nextCheckAt: null } });
      out.measured++;
    }
  }
}

/** One pass over everything that is due. Never throws: what failed is in the notes and is tried again next time. */
export async function followChanges(deadline = Number.POSITIVE_INFINITY): Promise<FollowSummary> {
  const out: FollowSummary = { pullRequests: 0, merged: 0, closed: 0, repaired: 0, live: 0, notLive: 0, readByGoogle: 0, measured: 0, notes: [] };
  const step = async (name: string, f: () => Promise<void>) => {
    await f().catch((e: Error) => {
      logger.warn({ err: e.message, step: name }, 'following changes: a step failed');
      out.notes.push(`${name}: ${e.message}`);
    });
  };
  await step('Pull requests', () => pullRequests(out, deadline));
  await step('Live pages', () => livePages(out, deadline));
  await step('Google’s visits', () => googleVisits(out, deadline));
  await step('Results', () => results(out, deadline));
  return out;
}

defineJob({ kind: 'results.follow', reserveMs: 90_000, maxAttempts: 2, run: async (_p, ctx) => followChanges(ctx.deadline) });
