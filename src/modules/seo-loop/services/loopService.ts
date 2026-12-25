import { picks } from '../../expert/services/act';
import { AppError, NotFoundError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { hasTime, runInBackground, sleep, workDeadline } from '../../../shared/runtime/background';
import { requestContinuation } from '../../../shared/runtime/continuation';
import { claim, isUnheld, leaseKeeper, releaseLease, unheldClause } from '../../../shared/runtime/lease';
import { verifyHandoff } from '../../verification/service';
import { approvalHooks, approvers, holdSensitiveChanges, markPublished, pagesAwaitingApproval, unapprovedChanges } from '../../approvals/services/approvalService';
import { autopilotHooks, getRun, resumeAutopilot, startAutopilot } from '../../autopilot/services/autopilotService';
import { scoreSiteAudit } from '../../content-intel/services/qualityService';
import { pathKey, type OverrideEntry } from '../../github/editor/overrides';
import { expectationsFromOverrides, findPreview, verifyPreview, type PageExpectation, type PreviewResult } from '../../github/services/previewService';
import { findPullRequestByBranch, getCommitChecks, getPullRequest, mergePullRequest, revertOverrides } from '../../github/services/prService';
import { publishHandoff } from '../../github/services/publishService';
import { listRepos } from '../../github/services/repoService';
import { createHandoff, decideMany, getHandoff } from '../../handoff/services/handoffService';
import type { HandoffPack } from '../../handoff/types';
import { createImpact, measureImpact } from '../../impact-tracker/services/impactService';
import type { PageImpact } from '../../impact-tracker/types';
import { markUndone, restingPages } from '../../results/services/ledger';
import { AUTO_MERGE_TYPES, DAY_MS, NO_CHECK_GRACE_MS, decideMerge, nextRunAfter, summarizeVerdicts, type MergeDecision, type PageVerdict } from '../engine/policy';
import { SeoLoop, SeoLoopCycle, type LeanDoc } from '../models';
import { CYCLE_STAGES, STAGE_LABELS, type CycleStage, type UpsertLoopBody } from '../types';

/**
 * The closed SEO loop. A cycle moves through CYCLE_STAGES; each call to `advanceCycle` claims the cycle (lease), runs
 * as many stages as it can and records when to look again (`nextCheckAt`). Cycles are advanced by the cron tick, by
 * a continuation request when a stage needs a fresh invocation, and immediately when their autopilot run finishes.
 * Every stage is idempotent, so a cycle interrupted anywhere simply carries on the next time it is advanced.
 */

/** Replaceable in tests. */
export const loopDeps = {
  /** pause between two looks at a pull request's checks within one invocation */
  checkPollMs: 20_000,
  /** looks per invocation, and invocations, spent waiting for a build before leaving it to the next tick */
  pollsPerInvocation: 12,
  maxCheckInvocations: 6,
  /** a pull request still open after this long is left for a person and the cycle stops following it */
  staleAfterMs: 30 * DAY_MS,
};

const STAGE_RESERVE_MS: Record<CycleStage, number> = { autopilot: 20_000, handoff: 20_000, publish: 90_000, merge: 45_000, track: 45_000, measure: 45_000, revert: 90_000, done: 0 };
const MAX_STAGE_ATTEMPTS = 5;
const PR_STAGES = ['merge', 'revert'];

class YieldCycle extends Error {}
class LostLease extends Error {}

type Outcome =
  | { next: CycleStage; set?: Record<string, unknown>; at?: number; log?: string }
  | { wait: number; set?: Record<string, unknown>; log?: string; continueSoon?: boolean }
  | { done: string; status?: 'completed' | 'failed'; set?: Record<string, unknown> };

const iso = () => new Date().toISOString();

// ------------------------------------------------------------------------------------------------------- loops (CRUD)

export async function upsertLoop(body: UpsertLoopBody, actor: string) {
  let github: { installationId: number; repo: string; base: string } | null = null;
  if (body.github) {
    // the GitHub App itself must be able to reach the repository (it is what opens and merges the pull requests)
    const r = (await listRepos(body.github.installationId)).find((x) => x.fullName.toLowerCase() === body.github!.repo.toLowerCase());
    if (!r) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it to the GitHub App installation, then try again.');
    github = { installationId: body.github.installationId, repo: r.fullName, base: body.github.base ?? r.defaultBranch };
  }
  const existing = (await SeoLoop.findOne({ siteUrl: body.siteUrl }).lean()) as LeanDoc | null;
  const now = new Date();
  // a new loop, or one switched back on, starts its first cycle now; otherwise the schedule follows the last cycle
  const nextRunAt = !existing || (!existing.enabled && body.enabled) ? now : existing.lastCycleAt ? nextRunAfter(existing.lastCycleAt, body.cadenceDays) : (existing.nextRunAt ?? now);
  const doc = (await SeoLoop.findOneAndUpdate(
    { siteUrl: body.siteUrl },
    { $set: { enabled: body.enabled, cadenceDays: body.cadenceDays, autopilot: body.autopilot, github, autoMerge: body.autoMerge, autoRevert: body.autoRevert, impactWindowDays: body.impactWindowDays, requiredCheck: body.requiredCheck, previewCheck: body.previewCheck, discovery: body.discovery, nextRunAt, updatedBy: actor, note: null } },
    { upsert: true, new: true },
  ).lean()) as LeanDoc;
  if (doc.enabled && doc.nextRunAt && doc.nextRunAt.getTime() <= Date.now()) void runInBackground('loop-start', () => startDueCycles(workDeadline()));
  return serializeLoop(doc);
}

export async function listLoops() {
  const loops = (await SeoLoop.find({}).sort({ createdAt: 1 }).lean()) as LeanDoc[];
  const out = [];
  for (const l of loops) {
    const cycles = (await SeoLoopCycle.find({ loopId: String(l._id) }).sort({ createdAt: -1 }).limit(10).lean()) as LeanDoc[];
    out.push({ ...serializeLoop(l), cycles: cycles.map(serializeCycle) });
  }
  // looking at the loop is also a chance to move it along (cheap; nothing happens unless something is due)
  void runInBackground('loop-catch-up', () => advanceDueCycles(workDeadline()).then(() => undefined));
  return { loops: out };
}

export async function getCycle(id: string) {
  const c = (await SeoLoopCycle.findById(id).lean()) as LeanDoc | null;
  if (!c) throw new NotFoundError('Loop cycle');
  return serializeCycle(c);
}

/** Starts a cycle now (the schedule then counts from now). Refused while another cycle still has work before its merge. */
export async function runLoopNow(loopId: string, actor: string) {
  const loop = (await SeoLoop.findById(loopId).lean()) as LeanDoc | null;
  if (!loop) throw new NotFoundError('Loop');
  const busy = await busyCycle(loopId);
  if (busy) throw new AppError(409, 'LOOP_BUSY', `Cycle ${busy._id} is still at "${STAGE_LABELS[busy.stage as CycleStage] ?? busy.stage}". Wait for it to reach the merge, or cancel it.`);
  const now = new Date();
  await SeoLoop.updateOne({ _id: loopId }, { $set: { lastCycleAt: now, nextRunAt: nextRunAfter(now, loop.cadenceDays), note: null } });
  const cycle = await SeoLoopCycle.create({ loopId, siteUrl: loop.siteUrl, status: 'active', stage: 'autopilot', nextCheckAt: now, actor, log: [{ at: iso(), stage: 'autopilot', text: `Cycle started by ${actor}.` }] });
  const id = String(cycle._id);
  void runInBackground('loop-cycle', () => advanceCycle(id, workDeadline()).then(() => undefined));
  return serializeCycle(cycle.toObject() as LeanDoc);
}

/** Stops following a cycle. An open pull request is left on GitHub as it is, for a person. */
export async function cancelCycle(id: string, actor: string) {
  const c = (await SeoLoopCycle.findOneAndUpdate({ _id: id, status: 'active', ...unheldClause() }, { $set: { status: 'cancelled', stage: 'done', nextCheckAt: null, finishedAt: new Date(), outcome: `Cancelled by ${actor}. Anything already on GitHub was left as it is.` } }, { new: true }).lean()) as LeanDoc | null;
  if (!c) throw new AppError(409, 'CYCLE_BUSY', 'The cycle is finished or is being worked on right now. Try again in a minute.');
  return serializeCycle(c);
}

// ------------------------------------------------------------------------------------------------------- scheduling

/** A cycle of this loop that has not reached a merged pull request yet: only one at a time, so pull requests never conflict. */
async function busyCycle(loopId: string, except?: string): Promise<LeanDoc | null> {
  return (await SeoLoopCycle.findOne({ loopId, status: 'active', ...(except ? { _id: { $ne: except } } : {}), $or: [{ stage: { $in: ['autopilot', 'handoff', 'publish', 'merge'] } }, { stage: 'revert', 'revert.pullRequest': { $ne: null } }] }).lean()) as LeanDoc | null;
}

/** Pages whose change is published (or about to be) and still being measured: autopilot leaves them alone. */
async function pagesUnderMeasurement(loopId: string): Promise<string[]> {
  const cycles = (await SeoLoopCycle.find({ loopId, status: 'active', stage: { $in: ['merge', 'track', 'measure', 'revert'] } }, { applied: 1 }).lean()) as LeanDoc[];
  return [...new Set(cycles.flatMap((c) => ((c.applied ?? []) as { pageUrl: string }[]).map((a) => a.pageUrl)))];
}

/** Starts the cycles that are due. Each due slot is claimed atomically, so concurrent ticks start it once. */
export async function startDueCycles(deadline: number): Promise<string[]> {
  const now = new Date();
  const due = (await SeoLoop.find({ enabled: true, nextRunAt: { $lte: now } }).lean()) as LeanDoc[];
  const started: string[] = [];
  for (const loop of due) {
    const busy = await busyCycle(String(loop._id));
    if (busy) {
      await SeoLoop.updateOne({ _id: loop._id, nextRunAt: loop.nextRunAt }, { $set: { nextRunAt: new Date(now.getTime() + DAY_MS), note: `Postponed by a day: cycle ${busy._id} is still at "${STAGE_LABELS[busy.stage as CycleStage] ?? busy.stage}".` } });
      continue;
    }
    const claimed = await SeoLoop.findOneAndUpdate({ _id: loop._id, enabled: true, nextRunAt: loop.nextRunAt }, { $set: { nextRunAt: nextRunAfter(now, loop.cadenceDays), lastCycleAt: now, note: null } }, { new: true }).lean();
    if (!claimed) continue;
    const cycle = await SeoLoopCycle.create({ loopId: String(loop._id), siteUrl: loop.siteUrl, status: 'active', stage: 'autopilot', nextCheckAt: now, actor: 'schedule', log: [{ at: iso(), stage: 'autopilot', text: 'Cycle started by the schedule.' }] });
    started.push(String(cycle._id));
    if (hasTime(deadline, 60_000)) await advanceCycle(String(cycle._id), deadline).catch((err) => logger.warn({ err: (err as Error).message }, 'loop cycle start failed'));
  }
  return started;
}

/** Advances every active cycle that is due and not being worked on. */
export async function advanceDueCycles(deadline: number): Promise<number> {
  const due = (await SeoLoopCycle.find({ status: 'active', nextCheckAt: { $lte: new Date() }, ...unheldClause() }, { _id: 1 }).sort({ nextCheckAt: 1 }).limit(20).lean()) as LeanDoc[];
  let n = 0;
  for (const c of due) {
    if (!hasTime(deadline, 60_000)) break;
    const r = await advanceCycle(String(c._id), deadline).catch((err) => {
      logger.warn({ err: (err as Error).message }, 'loop cycle advance failed');
      return 'busy' as const;
    });
    if (r !== 'busy') n++;
  }
  return n;
}

/** When an autopilot run of a cycle finishes, the cycle carries on at once (in the same invocation, if time allows). */
async function onRunFinished(runId: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const c = (await SeoLoopCycle.findOne({ runId, status: 'active', stage: 'autopilot' }, { _id: 1 }).lean()) as LeanDoc | null;
    if (!c) return;
    if ((await advanceCycle(String(c._id), workDeadline(), { force: true })) !== 'busy') return;
    await sleep(3000); // the cycle is being saved right now (it has just started this run): look again shortly
  }
}
autopilotHooks.onFinished = onRunFinished;

/** Approvals given within this window go into one pull request. */
const APPROVED_BATCH_MS = 3 * 60_000;

/**
 * A person approved a change in the inbox: publish it through an "approved" cycle (publish, merge, track, measure and
 * revert, like any other, under the same merge rules). Approvals of the same change pack given close together share
 * one cycle, and so one pull request.
 */
export async function queueApprovedChange(a: { loopId: string; handoffId: string; changeId: string }): Promise<void> {
  const loop = (await SeoLoop.findById(a.loopId).lean()) as LeanDoc | null;
  if (!loop) return;
  const soon = new Date(Date.now() + APPROVED_BATCH_MS);
  const joined = await SeoLoopCycle.findOneAndUpdate(
    { loopId: a.loopId, kind: 'approved', handoffId: a.handoffId, status: 'active', stage: 'publish', pullRequest: null, ...unheldClause() },
    { $addToSet: { changeIds: a.changeId }, $set: { nextCheckAt: soon } },
    { new: true },
  ).lean();
  if (joined) return;
  await SeoLoopCycle.create({ loopId: a.loopId, siteUrl: loop.siteUrl, kind: 'approved', status: 'active', stage: 'publish', handoffId: a.handoffId, changeIds: [a.changeId], nextCheckAt: soon, actor: 'approval', log: [{ at: iso(), stage: 'publish', text: `Approved in the inbox (${a.changeId}); it is published in its own pull request under the usual merge rules.` }] });
}
approvalHooks.onApproved = queueApprovedChange;

// ------------------------------------------------------------------------------------------------------- the cycle

/**
 * Runs a cycle forward as far as it can go now. `force` ignores `nextCheckAt` (used when something it waits for has
 * just happened). Returns what happened; never throws for a stage error (the stage is retried later, with backoff).
 */
export async function advanceCycle(id: string, deadline = workDeadline(), opts: { force?: boolean } = {}): Promise<'busy' | 'waiting' | 'finished' | 'yielded'> {
  const c = await claim<LeanDoc>(SeoLoopCycle, id, { status: 'active', ...(opts.force ? {} : { nextCheckAt: { $lte: new Date() } }) });
  if (!c) return 'busy';
  const lease = c.lease;
  let cycle = c.doc;
  let handedOff = false;
  const save = async (set: Record<string, unknown>, log?: string) => {
    const entry = log ? [...((cycle.log as unknown[]) ?? []), { at: iso(), stage: (set.stage as string) ?? cycle.stage, text: log }].slice(-60) : undefined;
    const r = await SeoLoopCycle.updateOne({ _id: id, 'lease.owner': lease.owner }, { $set: { ...set, ...(entry ? { log: entry } : {}) } });
    if (r.matchedCount === 0) throw new LostLease();
    cycle = { ...cycle, ...set, ...(entry ? { log: entry } : {}) };
  };
  try {
    const loop = (await SeoLoop.findById(cycle.loopId).lean()) as LeanDoc | null;
    if (!loop) {
      await save({ status: 'failed', stage: 'done', nextCheckAt: null, finishedAt: new Date(), outcome: 'The loop this cycle belonged to was deleted.' });
      return 'finished';
    }
    for (let guard = 0; guard < CYCLE_STAGES.length + 4; guard++) {
      const stage = cycle.stage as CycleStage;
      if (!hasTime(deadline, STAGE_RESERVE_MS[stage])) throw new YieldCycle();
      let out: Outcome;
      try {
        out = await runStage(stage, cycle, loop, deadline);
      } catch (e) {
        if (e instanceof YieldCycle || e instanceof LostLease) throw e;
        const attempts = (cycle.stageAttempts ?? 0) + 1;
        const why = e instanceof AppError ? e.message : 'An unexpected error occurred. Check the server logs.';
        logger.warn({ err: (e as Error).message, cycleId: id, stage }, 'loop stage failed');
        if (attempts >= MAX_STAGE_ATTEMPTS) {
          await save({ status: 'failed', stage: 'done', nextCheckAt: null, finishedAt: new Date(), stageAttempts: attempts, error: { code: e instanceof AppError ? e.code : 'LOOP_STAGE_FAILED', message: why, stage }, outcome: `Stopped at "${STAGE_LABELS[stage]}" after ${attempts} attempts: ${why}` }, `Failed ${attempts} times; the cycle stopped: ${why}`);
          return 'finished';
        }
        // back off: 10 minutes, 40 minutes, 2.5 hours, 10 hours
        await save({ stageAttempts: attempts, nextCheckAt: new Date(Date.now() + 10 * 60_000 * 4 ** (attempts - 1)), error: { code: e instanceof AppError ? e.code : 'LOOP_STAGE_FAILED', message: why, stage } }, `Attempt ${attempts} failed (${why}); trying again later.`);
        return 'waiting';
      }
      if ('done' in out) {
        await save({ ...(out.set ?? {}), status: out.status ?? 'completed', stage: 'done', nextCheckAt: null, finishedAt: new Date(), outcome: out.done, error: null }, out.done);
        return 'finished';
      }
      if ('next' in out) {
        await save({ ...(out.set ?? {}), stage: out.next, stageAttempts: 0, checkPolls: 0, error: null, nextCheckAt: new Date(out.at ?? Date.now()) }, out.log);
        if (out.at && out.at > Date.now()) return 'waiting';
        continue;
      }
      await save({ ...(out.set ?? {}), nextCheckAt: new Date(Date.now() + out.wait), error: null }, out.log);
      if (out.continueSoon && (cycle.checkPolls ?? 0) < loopDeps.maxCheckInvocations) {
        await save({ checkPolls: (cycle.checkPolls ?? 0) + 1, nextCheckAt: new Date() });
        throw new YieldCycle();
      }
      return 'waiting';
    }
    return 'waiting';
  } catch (e) {
    if (e instanceof LostLease) return 'busy';
    if (e instanceof YieldCycle) {
      handedOff = true;
      await releaseLease(SeoLoopCycle, id, lease, true);
      await requestContinuation('cycle', id);
      return 'yielded';
    }
    throw e;
  } finally {
    if (!handedOff) await releaseLease(SeoLoopCycle, id, lease);
    leaseKeeper.drop(SeoLoopCycle, id);
  }
}

async function runStage(stage: CycleStage, cycle: LeanDoc, loop: LeanDoc, deadline: number): Promise<Outcome> {
  switch (stage) {
    case 'autopilot':
      return stageAutopilot(cycle, loop);
    case 'handoff':
      return stageHandoff(cycle, loop);
    case 'publish':
      return stagePublish(cycle, loop);
    case 'merge':
      return stageMerge(cycle, loop, deadline);
    case 'track':
      return stageTrack(cycle, loop);
    case 'measure':
      return stageMeasure(cycle, loop);
    case 'revert':
      return stageRevert(cycle, loop, deadline);
    default:
      return { done: cycle.outcome ?? 'Done.' };
  }
}

async function stageAutopilot(cycle: LeanDoc, loop: LeanDoc): Promise<Outcome> {
  const a = loop.autopilot ?? {};
  if (!cycle.runId) {
    const excludeUrls = [...new Set([...(await pagesUnderMeasurement(String(loop._id))), ...(await pagesAwaitingApproval(String(loop._id))), ...[...(await restingPages(loop.siteUrl)).values()].map((r) => r.pageUrl)])];
    const next = await picks(loop.siteUrl, a.top ?? 5, new Set(excludeUrls.map(pathKey))).catch(() => null);
    const chosen = next?.pages.length ? { urls: next.pages.map((p) => p.url), pageFocus: next.pages.map(({ verdict: _v, gain: _g, type: _t, linkTo: _l, ...p }) => p) } : {};
    const runId = await startAutopilot({ ...chosen, siteUrl: loop.siteUrl, days: a.days ?? 28, top: a.top ?? 5, minImpressions: a.minImpressions ?? 15, useAi: Boolean(a.useAi), autoApprove: true, excludeUrls, cycleId: String(cycle._id) }, 'loop');
    return { next: 'autopilot', set: { runId }, log: `Autopilot started (run ${runId})${excludeUrls.length ? `; ${excludeUrls.length} page${excludeUrls.length === 1 ? ' is' : 's are'} left out while an earlier change waits, is measured or was declined` : ''}.` };
  }
  const run = await getRun(cycle.runId);
  if (run.status === 'queued' || run.status === 'running') return { wait: 15 * 60_000 };
  if (run.status === 'failed') return { done: `Autopilot stopped: ${(run.error as { message?: string } | null)?.message ?? 'see the run'}. The next cycle will try again.`, status: 'failed' };
  const reaudit = (run.steps as { name: string; status: string }[]).find((s) => s.name === 'reaudit');
  if (reaudit?.status === 'failed') {
    if ((cycle.reauditRetries ?? 0) < 2) {
      await resumeAutopilot(cycle.runId);
      return { wait: 15 * 60_000, set: { reauditRetries: (cycle.reauditRetries ?? 0) + 1 }, log: 'The site did not answer the re-audit; trying the re-audit again.' };
    }
    return { done: 'The site did not answer the re-audit, even after two more tries, so nothing was published this time.' };
  }
  if (!run.reauditId) {
    const last = [...((run.steps as { status: string; detail: string | null }[]) ?? [])].reverse().find((s) => s.status === 'done' && s.detail);
    return { done: `Nothing to publish this time. ${(run.summary as { note?: string })?.note ?? last?.detail ?? ''}`.trim() };
  }
  return { next: 'handoff', set: { reauditId: run.reauditId }, log: 'Autopilot finished: drafts accepted and re-audited.' };
}

async function stageHandoff(cycle: LeanDoc, loop: LeanDoc): Promise<Outcome> {
  let handoffId = cycle.handoffId as string | null;
  let log: string | undefined;
  if (!handoffId) {
    try {
      handoffId = String((await createHandoff({ reauditId: cycle.reauditId, onlyVerified: false }, 'loop'))._id);
      log = `Change pack ${handoffId} created.`;
    } catch (e) {
      if (e instanceof AppError && e.code === 'REAUDIT_NOT_READY') return { done: 'The re-audit could not check any page, so there was nothing to hand off.' };
      throw e;
    }
  }
  // the pages this cycle worked on get a quality score (no network; compared with each other)
  const run = cycle.runId ? await getRun(cycle.runId).catch(() => null) : null;
  const siteAuditId = (run as { siteAuditId?: string | null } | null)?.siteAuditId;
  if (siteAuditId) await scoreSiteAudit(siteAuditId).catch((err) => logger.warn({ err: (err as Error).message }, 'quality scoring skipped'));
  // text with a price, a listing count, a RERA number or status, a distance, a return or a possession date waits for a person
  const hold = await holdSensitiveChanges(handoffId, { loopId: String(loop._id), cycleId: String(cycle._id), siteUrl: loop.siteUrl, types: [...AUTO_MERGE_TYPES] });
  const n = hold.held.length;
  const heldLog = n ? ` ${n} title/description change${n === 1 ? ' states' : 's state'} a price, RERA number, distance, return or possession date and wait${n === 1 ? 's' : ''} for approval in the inbox.` : '';
  // every change is checked (page read properly, figures on the page, on topic, no stuffing, not a duplicate, the
  // re-audit's verdict); one that fails is never published. If the checks cannot run, nothing is published.
  let blocked: string[];
  let checkLog: string;
  try {
    const v = await verifyHandoff(handoffId, { cycleId: String(cycle._id), siteUrl: loop.siteUrl });
    const auto = v.problems.filter((p) => AUTO_MERGE_TYPES.has(p.type) && p.failed.length);
    blocked = auto.map((p) => p.changeId);
    checkLog = auto.length
      ? ` ${auto.length} title/description change${auto.length === 1 ? '' : 's'} failed a check and will not be published: ${auto.slice(0, 5).map((p) => `${p.pageUrl} (${p.failed.join('; ')})`).join(', ')}${auto.length > 5 ? ', ...' : ''}. Details: Checks.`
      : ` Every title/description change passed the checks (${v.counts.pass} passed, ${v.counts.warn} warnings).`;
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'checks could not run');
    const pack = (await getHandoff(handoffId)).report as HandoffPack;
    blocked = pack.pages.flatMap((p) => p.changes.filter((c) => AUTO_MERGE_TYPES.has(c.type)).map((c) => c.changeId));
    checkLog = ` The checks could not run (${(e as Error).message}), so nothing is published this cycle.`;
  }
  return { next: 'publish', set: { handoffId, held: hold.held, blocked }, log: `${log ?? 'Change pack ready.'}${heldLog}${checkLog}` };
}

const branchFor = (cycleId: string, kind: 'publish' | 'revert') => `rankpilot/seo-loop-${kind === 'revert' ? 'revert-' : ''}${cycleId.slice(-8)}`;

async function stagePublish(cycle: LeanDoc, loop: LeanDoc): Promise<Outcome> {
  const gh = loop.github as { installationId: number; repo: string; base: string } | null;
  if (!gh) return { done: 'No repository is connected to this loop, so the changes were not put on GitHub. Open the change pack to apply them by hand.' };
  const busy = await busyCycle(String(loop._id), String(cycle._id));
  if (busy && PR_STAGES.includes(busy.stage)) return { wait: cycle.kind === 'approved' ? 2 * 3600_000 : DAY_MS, log: `Waiting: the pull request of cycle ${busy._id} is still open (two at once would conflict).` };
  const branch = branchFor(String(cycle._id), 'publish');
  // an earlier attempt of this step may already have opened the pull request: adopt it, never open a second one
  const existing = await findPullRequestByBranch(gh.installationId, gh.repo, branch);
  if (existing) {
    const st = await getPullRequest(gh.installationId, gh.repo, existing.number);
    return { next: 'merge', set: { pullRequest: { number: st.number, url: st.url, branch, base: st.baseRef, headSha: st.headSha, files: st.files, openedAt: iso() } }, log: `Pull request #${st.number} found from an earlier attempt.` };
  }
  const approvedCycle = cycle.kind === 'approved';
  const pack = (await getHandoff(cycle.handoffId)).report as HandoffPack;
  const textOf = new Map(pack.pages.flatMap((p) => p.changes.map((c) => [c.changeId, { type: c.type, text: c.after }] as const)));
  let only: string[] | undefined;
  if (approvedCycle) {
    // publish only what a person approved, word for word
    const ids = ((cycle.changeIds ?? []) as string[]).filter((id) => textOf.has(id));
    const blocked = new Set(await unapprovedChanges(cycle.handoffId, ids.map((id) => ({ changeId: id, ...textOf.get(id)! }))));
    only = ids.filter((id) => !blocked.has(id));
    if (!only.length) return { done: 'None of the approved changes can be published any more (their approval no longer matches the text).' };
  }
  let out;
  try {
    out = await publishHandoff({ userId: `loop:${loop._id}`, handoffId: cycle.handoffId, installationId: gh.installationId, repo: gh.repo, base: gh.base, dryRun: false, types: [...AUTO_MERGE_TYPES], branch, onlyChangeIds: only, excludeChangeIds: approvedCycle ? [] : [...((cycle.held ?? []) as string[]), ...((cycle.blocked ?? []) as string[])], source: { kind: 'loop', id: String(cycle._id) }, readBy: approvedCycle ? await approvers(cycle.handoffId, only ?? []) : null, autoMerge: Boolean(loop.autoMerge) });
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOTHING_TO_PUBLISH') {
      const held = ((cycle.held ?? []) as string[]).length;
      const failed = ((cycle.blocked ?? []) as string[]).length;
      if (failed && !approvedCycle) return { done: `No title or description change of this cycle can be published: ${failed} failed a check (see Checks)${held ? ` and ${held} wait${held === 1 ? 's' : ''} for approval` : ''}.` };
      if (held) return { done: `Every title or description change of this cycle states a price, RERA number, distance, return or possession date, so none was published yet. ${held} wait${held === 1 ? 's' : ''} in the approval inbox; each one is published in its own pull request once a person approves it.` };
      return { done: approvedCycle ? 'The approved changes were already published or are no longer in the change pack.' : 'No title or description change came out of this cycle, so no pull request was needed. Other drafted changes are in the change pack for a person.' };
    }
    throw e;
  }
  if (!out.pullRequest) return { done: `No pull request was opened: ${out.reason ?? out.note}` };
  const applied = out.pages.flatMap((p) => p.results.filter((r) => r.status === 'applied').map((r) => ({ changeId: r.changeId, pageUrl: p.pageUrl, type: r.type ?? 'change', text: textOf.get(r.changeId)?.text ?? '' })));
  const pr = out.pullRequest;
  if (approvedCycle) await markPublished(cycle.handoffId, applied.map((a) => a.changeId), String(cycle._id));
  const pages = new Set(applied.map((a) => a.pageUrl)).size;
  return {
    next: 'merge',
    set: { pullRequest: { number: pr.number, url: pr.url, branch: pr.branch, base: pr.base, headSha: pr.commitSha, files: pr.files, openedAt: iso() }, applied, overrides: out.overrides, titleSuffix: out.titleSuffix },
    log: `Pull request #${pr.number} opened with ${applied.length} ${approvedCycle ? 'approved ' : ''}title/description change${applied.length === 1 ? '' : 's'} on ${pages} page${pages === 1 ? '' : 's'}.`,
  };
}

type Drive =
  | { state: 'merged'; mergedAt: string; sha: string | null; preview?: PreviewResult }
  | { state: 'closed' }
  | { state: 'waiting'; reason: string; retryMs: number; continueSoon?: boolean; preview?: PreviewResult };

interface MergeContext {
  /** the folder of page files (or an older cycle's single data file): all an automatic merge may change */
  dataPath: string | null;
  changeTypes: string[];
  /** the changes with their text, for the approval rule (none for a revert, which restores earlier text) */
  changes: { changeId: string; type: string; text: string }[];
  handoffId: string | null;
  /** what each changed page should show on the preview */
  expectations: PageExpectation[];
}

/** Looks at the preview deployment of the pull request's head and checks the changed pages; undefined = not ready yet. */
async function checkPreview(loop: LeanDoc, sha: string, openedAt: string, expectations: PageExpectation[]): Promise<PreviewResult | undefined> {
  const gh = loop.github as { installationId: number; repo: string };
  const found = await findPreview(gh.installationId, gh.repo, sha);
  if (found.state === 'ready' && found.url) return { ...(await verifyPreview(found.url, expectations)) };
  if (found.state === 'forbidden') return { status: 'unavailable', url: null, pages: [], note: 'RankPilot cannot read deployments. Give the GitHub App read access to "Deployments" (GitHub, app settings, Permissions) and accept it on the installation, or turn off the preview check for this loop.' };
  if (found.state === 'failed') return { status: 'failed', url: null, pages: [], note: 'The preview deployment of this commit failed.' };
  if (found.state === 'none' && Date.now() - Date.parse(openedAt) > 2 * NO_CHECK_GRACE_MS) return { status: 'unavailable', url: null, pages: [], note: 'No preview deployment of this commit was recorded on GitHub.' };
  return undefined;
}

/** Follows one pull request: merged or closed by anyone, or (auto-merge on) merged here once the policy allows. */
async function driveMerge(loop: LeanDoc, pr: { number: number; headSha: string; openedAt: string; files?: string[] }, ctx: MergeContext, deadline: number): Promise<Drive> {
  const gh = loop.github as { installationId: number; repo: string };
  let preview: PreviewResult | undefined;
  for (let look = 1; ; look++) {
    const st = await getPullRequest(gh.installationId, gh.repo, pr.number);
    if (st.merged) return { state: 'merged', mergedAt: st.mergedAt ?? iso(), sha: st.mergeCommitSha, preview };
    if (st.state === 'closed') return { state: 'closed' };
    if (Date.now() - Date.parse(pr.openedAt) > loopDeps.staleAfterMs) return { state: 'waiting', reason: 'stale', retryMs: DAY_MS };
    if (!loop.autoMerge) return { state: 'waiting', reason: `Waiting for a person to review and merge pull request #${st.number} (auto-merge is off).`, retryMs: DAY_MS };
    const checks = await getCommitChecks(gh.installationId, gh.repo, st.headSha);
    const unapproved = ctx.handoffId && ctx.changes.length ? await unapprovedChanges(ctx.handoffId, ctx.changes) : [];
    const input = { pr: st, expectedHeadSha: pr.headSha, dataPath: ctx.dataPath, changeTypes: ctx.changeTypes, checks, requiredCheck: loop.requiredCheck ?? 'vercel', openedAt: Date.parse(pr.openedAt), now: Date.now(), unapproved, requirePreview: loop.previewCheck !== false };
    let d: MergeDecision = decideMerge({ ...input, preview });
    if (d.action === 'verify_preview') {
      preview = await checkPreview(loop, st.headSha, pr.openedAt, ctx.expectations);
      d = preview ? decideMerge({ ...input, preview }) : { action: 'wait', reason: 'Waiting for the preview deployment of this commit.' };
    }
    if (d.action === 'merged') return { state: 'merged', mergedAt: st.mergedAt ?? iso(), sha: st.mergeCommitSha, preview };
    if (d.action === 'closed') return { state: 'closed' };
    if (d.action === 'merge') {
      const m = await mergePullRequest(gh.installationId, gh.repo, st.number, st.headSha, `SEO: title and description updates (RankPilot loop, #${st.number})`);
      if (m.merged) return { state: 'merged', mergedAt: iso(), sha: m.sha, preview };
      return { state: 'waiting', reason: `GitHub did not merge pull request #${st.number} (${m.message}). A person can merge it instead.`, retryMs: DAY_MS, preview };
    }
    if (d.action === 'blocked') return { state: 'waiting', reason: `Pull request #${st.number} needs a person: ${d.reason}`, retryMs: DAY_MS, preview };
    const reason = d.action === 'wait' ? d.reason : 'Waiting.';
    if (look < loopDeps.pollsPerInvocation && hasTime(deadline, loopDeps.checkPollMs + 30_000)) {
      await sleep(loopDeps.checkPollMs);
      continue;
    }
    return { state: 'waiting', reason, retryMs: 10 * 60_000, continueSoon: true, preview };
  }
}

const previewRecord = (p: PreviewResult | undefined) => (p ? { status: p.status, url: p.url, note: p.note, pages: p.pages.slice(0, 25), checkedAt: iso() } : undefined);

const appliedIds = (cycle: LeanDoc) => ((cycle.applied ?? []) as { changeId: string }[]).map((a) => a.changeId);
const appliedTypes = (cycle: LeanDoc) => ((cycle.applied ?? []) as { type: string }[]).map((a) => a.type);

async function stageMerge(cycle: LeanDoc, loop: LeanDoc, deadline: number): Promise<Outcome> {
  const pr = cycle.pullRequest as { number: number; headSha: string; openedAt: string };
  const ov = cycle.overrides as { path?: string; after?: Record<string, OverrideEntry> } | null;
  const ctx: MergeContext = {
    dataPath: ov?.path ?? null,
    changeTypes: appliedTypes(cycle),
    changes: ((cycle.applied ?? []) as { changeId: string; type: string; text?: string }[]).map((a) => ({ changeId: a.changeId, type: a.type, text: a.text ?? '' })),
    handoffId: cycle.handoffId ?? null,
    expectations: expectationsFromOverrides(ov?.after ?? {}, cycle.titleSuffix ?? null),
  };
  const r = await driveMerge(loop, pr, ctx, deadline);
  const preview = previewRecord('preview' in r ? r.preview : undefined);
  if (r.state === 'merged') return { next: 'track', set: { pullRequest: { ...cycle.pullRequest, mergedAt: r.mergedAt, mergeCommitSha: r.sha }, ...(preview ? { preview } : {}) }, log: `Pull request #${pr.number} merged.${preview?.status === 'passed' ? ` ${preview.note}` : ''}` };
  if (r.state === 'closed') {
    if (cycle.handoffId && appliedIds(cycle).length) await decideMany(cycle.handoffId, appliedIds(cycle), 'skipped', `Pull request #${pr.number} was closed without merging.`);
    return { done: `Pull request #${pr.number} was closed without merging, so nothing was published.` };
  }
  if (r.reason === 'stale') return { done: `Pull request #${pr.number} was still open after 30 days, so the loop stopped following it. Merge or close it on GitHub.` };
  return { wait: r.retryMs, log: r.reason === cycle.lastWaitReason ? undefined : r.reason, set: { lastWaitReason: r.reason, ...(preview ? { preview } : {}) }, continueSoon: r.continueSoon };
}

async function stageTrack(cycle: LeanDoc, loop: LeanDoc): Promise<Outcome> {
  const pr = cycle.pullRequest as { number: number; mergedAt: string };
  const mergedAt = new Date(pr.mergedAt ?? Date.now());
  if (cycle.impactId) return { next: 'measure', at: Date.parse(cycle.measureAfter) };
  if (cycle.handoffId && appliedIds(cycle).length) await decideMany(cycle.handoffId, appliedIds(cycle), 'published', `Merged in pull request #${pr.number} (RankPilot loop).`, mergedAt);
  const impact = await createImpact({ handoffId: cycle.handoffId, siteUrl: loop.siteUrl, publishedAt: mergedAt.toISOString().slice(0, 10), windowDays: loop.impactWindowDays ?? 28, changeIds: appliedIds(cycle) });
  const measureAfter = String(impact.measureAfter);
  return { next: 'measure', at: Date.parse(`${measureAfter}T06:00:00.000Z`), set: { impactId: String(impact._id), measureAfter }, log: `Impact tracking started from ${mergedAt.toISOString().slice(0, 10)}; Search Console will be compared on ${measureAfter}.` };
}

async function stageMeasure(cycle: LeanDoc, loop: LeanDoc): Promise<Outcome> {
  const when = Date.parse(`${cycle.measureAfter}T06:00:00.000Z`);
  if (Date.now() < when) return { wait: when - Date.now() };
  const m = await measureImpact(cycle.impactId);
  const verdicts: PageVerdict[] = ((m.pages ?? []) as PageImpact[]).map((p) => ({ pageUrl: p.pageUrl, verdict: p.verdict, explanation: p.explanation }));
  const summary = summarizeVerdicts(verdicts);
  const worse = verdicts.filter((v) => v.verdict === 'worse');
  if (!worse.length) return { done: `${summary} Nothing needs reverting.`, set: { verdicts } };
  if (!loop.autoRevert) return { done: `${summary} Auto-revert is off: revert the ${worse.length} page${worse.length === 1 ? '' : 's'} by hand if you agree.`, set: { verdicts } };
  if (!cycle.overrides || !loop.github) return { done: `${summary} The worse pages cannot be reverted automatically (their changes were made in page code, not in page files).`, set: { verdicts } };
  return { next: 'revert', set: { verdicts }, log: `${summary} Reverting the ${worse.length} page${worse.length === 1 ? '' : 's'} that got worse.` };
}

async function stageRevert(cycle: LeanDoc, loop: LeanDoc, deadline: number): Promise<Outcome> {
  const gh = loop.github as { installationId: number; repo: string; base: string };
  const ov = cycle.overrides as { path: string; before: Record<string, OverrideEntry | null>; after: Record<string, OverrideEntry> };
  const worse = ((cycle.verdicts ?? []) as PageVerdict[]).filter((v) => v.verdict === 'worse').map((v) => v.pageUrl);
  if (!cycle.revert?.pullRequest) {
    const busy = await busyCycle(String(loop._id), String(cycle._id));
    if (busy) return { wait: DAY_MS, log: `Waiting to revert: cycle ${busy._id} has work in progress on the same file.` };
    const keys = [...new Set(worse.map((u) => pathKey(u)))].filter((k) => k in (ov.after ?? {}));
    const restore = Object.fromEntries(keys.map((k) => [k, ov.before?.[k] ?? null]));
    const expected = Object.fromEntries(keys.map((k) => [k, ov.after[k]!]));
    const res = await revertOverrides({
      installationId: gh.installationId,
      repo: gh.repo,
      base: (cycle.pullRequest?.base as string | undefined) ?? gh.base,
      dataPath: ov.path,
      restore,
      expected,
      branch: branchFor(String(cycle._id), 'revert'),
      title: `SEO: revert ${keys.length} page${keys.length === 1 ? '' : 's'} measured worse (RankPilot loop)`,
      body: [`Search Console showed fewer clicks after pull request #${cycle.pullRequest?.number} on these pages, so their title/description changes are undone:`, '', ...keys.map((k) => `- \`${k}\``), '', 'Only entries still exactly as RankPilot left them are restored. Measurement is an observation, not proof of cause.'].join('\n'),
    });
    if (!res.pullRequest) return { done: `The pages measured worse could not be reverted automatically: ${res.skipped.map((s) => `${s.key}: ${s.reason}`).join('; ') || 'nothing to revert'}.`, set: { revert: { pullRequest: null, pages: [], skipped: res.skipped } } };
    const pr = res.pullRequest;
    cycle.revert = { pullRequest: { number: pr.number, url: pr.url, branch: pr.branch, base: pr.base, headSha: pr.commitSha, files: pr.files, openedAt: iso() }, pages: res.reverted, skipped: res.skipped, restore: Object.fromEntries(res.reverted.map((k) => [k, restore[k] ?? null])) };
    return { next: 'revert', set: { revert: cycle.revert }, log: `Revert pull request #${pr.number} opened for ${res.reverted.length} page${res.reverted.length === 1 ? '' : 's'}.` };
  }
  const r = await driveMerge(loop, cycle.revert.pullRequest, { dataPath: ov.path, changeTypes: appliedTypes(cycle), changes: [], handoffId: null, expectations: expectationsFromOverrides((cycle.revert.restore ?? {}) as Record<string, OverrideEntry | null>, cycle.titleSuffix ?? null) }, deadline);
  const n = (cycle.revert.pages as string[]).length;
  if (r.state === 'merged') {
    await markUndone(gh.repo, cycle.pullRequest?.number, cycle.revert.pages as string[], cycle.revert.pullRequest.number, new Date(r.mergedAt));
    return { done: `Reverted the change on ${n} page${n === 1 ? '' : 's'} that got worse (pull request #${cycle.revert.pullRequest.number}).`, set: { revert: { ...cycle.revert, mergedAt: r.mergedAt } } };
  }
  if (r.state === 'closed') return { done: `The revert pull request #${cycle.revert.pullRequest.number} was closed without merging, so the changes stay.` };
  if (r.reason === 'stale') return { done: `The revert pull request #${cycle.revert.pullRequest.number} was still open after 30 days; merge or close it on GitHub.` };
  return { wait: r.retryMs, log: r.reason === cycle.lastWaitReason ? undefined : r.reason, set: { lastWaitReason: r.reason }, continueSoon: r.continueSoon };
}

// ------------------------------------------------------------------------------------------------------- views

function serializeLoop(l: LeanDoc) {
  return {
    id: String(l._id),
    siteUrl: l.siteUrl,
    enabled: l.enabled,
    cadenceDays: l.cadenceDays,
    autopilot: l.autopilot ?? {},
    github: l.github ?? null,
    autoMerge: l.autoMerge,
    autoRevert: l.autoRevert,
    impactWindowDays: l.impactWindowDays,
    requiredCheck: l.requiredCheck,
    previewCheck: l.previewCheck !== false,
    discovery: l.discovery !== false,
    nextRunAt: l.nextRunAt ?? null,
    lastCycleAt: l.lastCycleAt ?? null,
    note: l.note ?? null,
    updatedAt: l.updatedAt,
  };
}

export function serializeCycle(c: LeanDoc) {
  return {
    id: String(c._id),
    loopId: c.loopId,
    kind: c.kind ?? 'scheduled',
    status: c.status,
    stage: c.stage,
    stageLabel: STAGE_LABELS[c.stage as CycleStage] ?? c.stage,
    stages: CYCLE_STAGES.filter((s) => s !== 'done').map((s) => ({ name: s, label: STAGE_LABELS[s], state: stageState(c, s) })),
    nextCheckAt: c.nextCheckAt ?? null,
    working: c.status === 'active' && !isUnheld(c),
    runId: c.runId ?? null,
    handoffId: c.handoffId ?? null,
    pullRequest: c.pullRequest ? { number: c.pullRequest.number, url: c.pullRequest.url, mergedAt: c.pullRequest.mergedAt ?? null } : null,
    applied: ((c.applied ?? []) as { changeId: string; pageUrl: string; type: string }[]).map((a) => ({ changeId: a.changeId, pageUrl: a.pageUrl, type: a.type })),
    held: c.held ?? [],
    changeIds: c.changeIds ?? null,
    preview: c.preview ?? null,
    impactId: c.impactId ?? null,
    measureAfter: c.measureAfter ?? null,
    verdicts: c.verdicts ?? [],
    revert: c.revert ? { pullRequest: c.revert.pullRequest ? { number: c.revert.pullRequest.number, url: c.revert.pullRequest.url } : null, pages: c.revert.pages ?? [], skipped: c.revert.skipped ?? [] } : null,
    outcome: c.outcome ?? null,
    error: c.error ?? null,
    log: ((c.log ?? []) as unknown[]).slice(-15),
    actor: c.actor,
    createdAt: c.createdAt,
    finishedAt: c.finishedAt ?? null,
  };
}

/** What each stage achieved, read from the cycle's own records (a cycle can finish early at any stage). */
function stageState(c: LeanDoc, s: CycleStage): 'done' | 'current' | 'pending' | 'skipped' {
  const reached: Record<string, boolean> = {
    autopilot: Boolean(c.reauditId),
    handoff: Boolean(c.handoffId),
    publish: Boolean(c.pullRequest),
    merge: Boolean(c.pullRequest?.mergedAt),
    track: Boolean(c.impactId),
    measure: ((c.verdicts ?? []) as unknown[]).length > 0,
    revert: Boolean(c.revert?.mergedAt),
  };
  if (reached[s]) return 'done';
  if (c.status === 'active') return c.stage === s ? 'current' : 'pending';
  return 'skipped';
}

