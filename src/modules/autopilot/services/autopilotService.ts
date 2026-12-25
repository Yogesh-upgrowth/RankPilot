import { AppError, NotFoundError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { OutOfTime, hasTime, runInBackground, sleep, withDeadline, workDeadline } from '../../../shared/runtime/background';
import { requestContinuation } from '../../../shared/runtime/continuation';
import { claim, createLeased, isUnheld, leaseKeeper, orphanFilter, releaseLease, type Lease } from '../../../shared/runtime/lease';
import { createReaudit, REAUDIT_MAX_PAGES as REAUDIT_CEILING } from '../../draft-reauditor/services/reauditService';
import { DraftReaudit } from '../../draft-reauditor/models';
import { getDraftProvider } from '../../page-draft-generator/ai/draftAi';
import { AI_MAX_PAGES, createDraft, setChangeStatuses } from '../../page-draft-generator/services/draftService';
import { PageDraftDoc } from '../../page-draft-generator/models';
import type { DraftReport } from '../../page-draft-generator/types';
import { rankOpportunities, type Opportunity, type PageMetrics } from '../../search-console/engine/opportunities';
import * as gsc from '../../search-console/services/gscService';
import { GoogleSeoAudit, GoogleSeoSiteAudit } from '../../seo-auditor/models';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import { ensureSiteProgress, startSiteAudit } from '../../seo-auditor/services/siteAuditService';
import { normUrl } from '../../seo-improvement-strategist/engine/searchConsole';
import type { PageInput } from '../../seo-improvement-strategist/engine/util';
import { loadSiteAudit } from '../../seo-improvement-strategist/services/inputLoader';
import { addRecommendations, createPlan, getPlanDoc, setStatuses } from '../../seo-improvement-strategist/services/planService';
import { createPlanBody, type ImprovementPlanReport, type Recommendation } from '../../seo-improvement-strategist/types';
import { AutopilotRun, type LeanDoc } from '../models';
import { focusRecommendations, trendRecommendations } from './trendRecs';
import { siteSpread } from '../../expert/searches';
import { STEP_LABELS, STEP_NAMES, type AutopilotBody, type Step, type StepName, type WeakPage } from '../types';

/** Replaceable in tests. */
export const autopilotDeps = { startSiteAudit, pollMs: 1000, auditTimeoutMs: 15 * 60_000, /** pause before retrying pages that timed out in the audit step */ auditRetryPauseMs: 5000, /** pause before the one retry of a re-audit whose page did not answer */ reauditRetryPauseMs: 20_000, /** the AI provider the drafts use */ aiName: (): string => getDraftProvider().name };

/** Told when a run reaches a final state (the closed loop registers here, so this module never imports it). */
export const autopilotHooks: { onFinished: ((runId: string) => Promise<void>) | null; listeners: ((runId: string) => Promise<void>)[] } = { onFinished: null, listeners: [] };

/** Module 3 sends at most this many recommendations of one page to the model per call (it chunks by itself; we cap what we approve). */
const AI_RECS_PER_PAGE = 6;
/** Module 4 checks at most this many pages at a time. */
const REAUDIT_MAX_PAGES = REAUDIT_CEILING;
/** Categories Module 3 can turn into a text change (metadata is drafted from the page; the rest by rules or, with AI, by the model). */
const DRAFTABLE = new Set(['metadata_improvement', 'heading_improvement', 'table_addition', 'content_addition', 'content_update', 'content_rewrite', 'aio_improvement', 'user_experience', 'internal_linking']);
/** Drafted change types that only a person can carry out: never auto-accepted. */
const NOT_ACCEPTED = new Set(['developer_task', 'add_visual_spec']);

/**
 * Serverless hand-offs. Each step declares the most time it may need; a step never starts with less than that left in
 * the current invocation. Instead the run checkpoints and continues in a fresh invocation (see continueAutopilot).
 * Drafting and re-auditing can stop anywhere: AI answers and re-audited pages are kept, so only what is missing is done
 * again. On a long-running server the deadline is infinite and none of this applies.
 */
const STEP_RESERVE_MS: Record<StepName, number> = { sync_gsc: 60_000, rank_pages: 5_000, audit_pages: 40_000, plan: 60_000, approve: 20_000, draft: 90_000, accept: 20_000, reaudit: 60_000 };
/**
 * The free AI services answer about three requests a minute for all runs together. Many runs at once only wait for each
 * other until each is cut off, so the two oldest draft and the others wait for their turn.
 */
const DRAFT_AT_ONCE = 2;
const WAIT_TURN_MS = 2 * 60_000;
/** Runs nobody is working on that one tick takes up, the oldest first. More at once slow each other down. */
const CARRY_ON_AT_ONCE = 6;
/** A run continues in fresh invocations at most this many times (each one is a full serverless time budget). */
export const MAX_CONTINUATIONS = 40;
/** A run whose worker stopped is continued automatically only while it is recent; older ones are marked interrupted. */
const AUTO_CONTINUE_WITHIN_MS = 24 * 3600_000;
const ACTIVE = ['queued', 'running'];

const running = new Map<string, Promise<void>>();
/** Resolves when no autopilot run is active in this process (tests). */
export async function autopilotIdle(): Promise<void> {
  while (running.size) await Promise.allSettled([...running.values()]);
}

const now = () => new Date().toISOString();
const msg = (e: unknown) => (e instanceof AppError ? e.message : e instanceof Error && !/mongo|ECONN/i.test(e.message) ? e.message : 'An unexpected error occurred. Check the server logs.');

type Mode = 'fresh' | 'resume' | 'continue';

/** Runs `execute` in the background, keeping the invocation alive (waitUntil) and noting its deadline now, in the request. */
function launch(id: string, req: AutopilotBody, lease: Lease, mode: Mode): void {
  const deadline = workDeadline();
  const p: Promise<void> = runInBackground('autopilot', () => execute(id, req, lease, mode, deadline)).finally(() => {
    // a continuation of the same run may already be registered: only remove our own entry
    if (running.get(id) === p) running.delete(id);
  });
  running.set(id, p);
}

export async function startAutopilot(body: AutopilotBody, actor = 'anonymous'): Promise<string> {
  const steps: Step[] = STEP_NAMES.map((name) => ({ name, label: STEP_LABELS[name], status: 'pending', detail: null, startedAt: null, finishedAt: null }));
  const { doc, lease } = await createLeased<LeanDoc>(AutopilotRun, { status: 'queued', stage: 'queued', request: body, steps, actor, continuations: 0 });
  const id = String(doc._id);
  launch(id, body, lease, 'fresh');
  return id;
}

/**
 * Continues a failed or interrupted run from the first step that is not done, reusing the stored ids and the ranked pages.
 * A completed run whose re-audit step failed (the site did not answer) can be resumed too, to retry that step.
 */
export async function resumeAutopilot(id: string): Promise<string> {
  const d = (await AutopilotRun.findById(id).lean().catch(() => null)) as LeanDoc | null;
  if (!d) throw new NotFoundError('Autopilot run');
  if (running.has(id) || (ACTIVE.includes(d.status) && !isUnheld(d))) throw new AppError(409, 'RUN_ACTIVE', 'This run is still in progress.');
  const steps = (d.steps ?? []) as Step[];
  const reauditFailed = d.status === 'completed' && steps.find((s) => s.name === 'reaudit')?.status === 'failed';
  if (!(d.status === 'failed' || d.stage === 'interrupted' || reauditFailed || ACTIVE.includes(d.status))) throw new AppError(409, 'NOT_RESUMABLE', 'Only a failed or interrupted run can be resumed.');
  if (!steps.some((s) => s.status !== 'done')) throw new AppError(409, 'NOTHING_TO_RESUME', 'Every step of this run is already done.');
  const c = await claim<LeanDoc>(AutopilotRun, id, {}, { set: { status: 'running', error: null, finishedAt: null } });
  if (!c) throw new AppError(409, 'RUN_ACTIVE', 'This run is still in progress.');
  launch(id, d.request as AutopilotBody, c.lease, 'resume');
  return id;
}

/**
 * Carries on a run nobody is working on: after a hand-off between serverless invocations, or when its worker stopped.
 * Claims the run atomically, so concurrent callers (a continuation, a reader, a cron tick) never run it twice.
 * Returns false when the run is finished, held by a live worker, or was claimed by someone else first.
 */
export async function continueAutopilot(id: string): Promise<boolean> {
  const c = await claim<LeanDoc>(AutopilotRun, id, { status: { $in: ACTIVE } }, { inc: { continuations: 1 } });
  if (!c) return false;
  if ((c.doc.continuations ?? 0) > MAX_CONTINUATIONS) {
    await releaseLease(AutopilotRun, id, c.lease, false, { status: 'failed', stage: 'failed', error: { code: 'RUN_TOO_LONG', message: `The run needed more than ${MAX_CONTINUATIONS} fresh invocations and was stopped. The site may be answering very slowly; resume it later.` }, finishedAt: new Date() });
    return false;
  }
  launch(id, c.doc.request as AutopilotBody, c.lease, 'continue');
  return true;
}

/**
 * Runs whose worker stopped (lease expired: a restart, or a serverless invocation that was cut off) are continued while
 * recent; older ones are marked failed with stage "interrupted" so a person can resume them. Pass `ids` to look only
 * at those runs.
 */
export async function recoverInterruptedRuns(ids?: string[]): Promise<number> {
  const filter = { ...orphanFilter(ACTIVE), ...(ids ? { _id: { $in: ids } } : {}) };
  const orphans = (await AutopilotRun.find(filter, { _id: 1, createdAt: 1, continuations: 1 }).sort({ createdAt: 1 }).limit(CARRY_ON_AT_ONCE).lean()) as LeanDoc[];
  let n = 0;
  for (const o of orphans) {
    const recent = Date.now() - new Date(o.createdAt).getTime() < AUTO_CONTINUE_WITHIN_MS;
    if (recent && (o.continuations ?? 0) < MAX_CONTINUATIONS) {
      if (await continueAutopilot(String(o._id))) n++;
      continue;
    }
    const r = await AutopilotRun.updateOne(
      { _id: o._id, ...orphanFilter(ACTIVE) },
      { $set: { status: 'failed', stage: 'interrupted', lease: null, error: { code: 'INTERRUPTED', message: 'The server stopped while this run was in progress and it was not continued automatically. Resume it to carry on.' }, finishedAt: new Date() } },
    );
    n += r.modifiedCount;
  }
  return n;
}

export async function getRun(id: string) {
  const d = (await AutopilotRun.findById(id).lean().catch(() => null)) as LeanDoc | null;
  if (!d) throw new NotFoundError('Autopilot run');
  // someone is watching a run whose worker is gone: carry it on now rather than at the next cron tick
  if (ACTIVE.includes(d.status) && isUnheld(d) && !running.has(id)) void runInBackground('recover-autopilot', () => recoverInterruptedRuns([id]));
  return {
    id: String(d._id),
    status: d.status,
    stage: d.stage,
    steps: d.steps,
    weakPages: d.weakPages,
    snapshotId: d.snapshotId ?? null,
    siteAuditId: d.siteAuditId ?? null,
    planId: d.planId ?? null,
    draftId: d.draftId ?? null,
    reauditId: d.reauditId ?? null,
    continuations: d.continuations ?? 0,
    summary: d.summary ?? {},
    error: d.error ?? null,
    createdAt: d.createdAt,
    finishedAt: d.finishedAt ?? null,
  };
}

class StopRun extends Error {}
/** The invocation is near its deadline: checkpoint and continue in a fresh one. */
class YieldRun extends Error {}
/** Older runs are using the AI services: the timer looks again in a few minutes. */
class WaitTurn extends YieldRun {}
/** Another worker owns the run now (this one was frozen past its lease): stop without writing anything. */
class LostLease extends Error {}

const TIMEOUT_RE = /time(d)?[ -]?out|did not (respond|answer)|ETIMEDOUT|aborted/i;

async function execute(id: string, req: AutopilotBody, lease: Lease, mode: Mode, deadline: number): Promise<void> {
  let finished = false;
  try {
    await withDeadline(deadline, () => executeSteps(id, req, lease, mode, deadline, () => (finished = true)));
  } finally {
    leaseKeeper.drop(AutopilotRun, id);
  }
  if (finished && autopilotHooks.onFinished) await autopilotHooks.onFinished(id).catch((err) => logger.warn({ err: (err as Error).message, autopilotId: id }, 'autopilot finish hook failed'));
  if (finished) for (const f of autopilotHooks.listeners) await f(id).catch((err) => logger.warn({ err: (err as Error).message, autopilotId: id }, 'autopilot finish listener failed'));
}

async function executeSteps(id: string, req: AutopilotBody, lease: Lease, mode: Mode, deadline: number, markFinished: () => void): Promise<void> {
  const resume = mode !== 'fresh';
  const stored = (await AutopilotRun.findById(id).lean()) as LeanDoc | null;
  if (!stored || stored.lease?.owner !== lease.owner) return;
  const steps = stored.steps as Step[];
  const ids: Record<string, string | null> = { snapshotId: stored.snapshotId ?? null, siteAuditId: stored.siteAuditId ?? null, planId: stored.planId ?? null, draftId: stored.draftId ?? null, reauditId: stored.reauditId ?? null };
  let weakPages: WeakPage[] = resume ? ((stored.weakPages ?? []) as WeakPage[]) : [];
  const summary: Record<string, unknown> = resume && stored.summary?.notes ? { ...stored.summary } : { notes: ['Nothing was published or written to any website. Recommendation statuses were only set to approved; none was marked implemented or verified.'] };
  const notes = summary.notes as string[];
  if (resume) {
    // Steps that are not done start again (a failed step, the steps skipped after it, one interrupted while running).
    // A step that was running when the previous invocation handed off keeps its start time, so its timeout still counts.
    for (const s of steps) if (s.status !== 'done') Object.assign(s, { status: 'pending', detail: null, startedAt: mode === 'continue' && s.status === 'running' ? s.startedAt : null, finishedAt: null });
    const again = mode === 'continue' ? `Continued at ${now()} in a fresh invocation; finished steps were kept.` : `Resumed at ${now()}: steps already done were not repeated.`;
    // one line however often it was carried on
    if (mode === 'continue' && notes.at(-1)?.startsWith('Continued at')) notes[notes.length - 1] = again;
    else notes.push(again);
  }
  const redo = (n: StepName) => steps.find((s) => s.name === n)!.status !== 'done';
  /** Every write is conditional on still holding the lease, so a stale worker can never overwrite newer progress. */
  const save = async (extra: Record<string, unknown> = {}) => {
    const r = await AutopilotRun.updateOne({ _id: id, 'lease.owner': lease.owner }, { $set: { steps, weakPages, summary, ...ids, ...extra } });
    if (r.matchedCount === 0) throw new LostLease();
  };
  const step = (n: StepName) => steps.find((s) => s.name === n)!;
  const begin = async (n: StepName) => {
    if (!hasTime(deadline, STEP_RESERVE_MS[n])) throw new YieldRun();
    const s = step(n);
    s.status = 'running';
    s.detail = null;
    s.startedAt ??= now();
    await save({ status: 'running', stage: n });
  };
  const end = async (n: StepName, status: 'done' | 'skipped', detail: string) => {
    const s = step(n);
    s.status = status;
    s.detail = detail;
    s.finishedAt = now();
    if (status === 'skipped') s.startedAt ??= s.finishedAt;
    else logger.info({ autopilotId: id, step: n, ms: Date.parse(s.finishedAt) - Date.parse(s.startedAt ?? s.finishedAt) }, 'autopilot: step done');
    await save();
  };
  const skipRest = async (reason: string) => {
    for (const s of steps) if (s.status === 'pending') await end(s.name, 'skipped', reason);
  };
  const finish = async (status: 'completed' | 'failed', stage: string, error: unknown = null) => {
    await save({ status, stage, error, finishedAt: new Date(), lease: null });
    markFinished();
  };
  const failStep = async (n: StepName, e: unknown): Promise<never> => {
    if (e instanceof YieldRun || e instanceof OutOfTime || e instanceof LostLease) throw e;
    const s = step(n);
    s.status = 'failed';
    s.detail = msg(e);
    s.finishedAt = now();
    s.startedAt ??= s.finishedAt;
    await skipRest(`Not run because the step "${STEP_LABELS[n]}" failed.`);
    await finish('failed', n, { code: e instanceof AppError ? e.code : 'AUTOPILOT_FAILED', message: msg(e), step: n });
    throw new StopRun();
  };
  const stopCompleted = async (stage: string, why: string): Promise<never> => {
    await skipRest(why);
    await finish('completed', stage);
    throw new StopRun();
  };

  try {
    // ---------------------------------------------------------------- 1. sync
    let pagesData: PageMetrics[] = [];
    if (!redo('sync_gsc')) pagesData = ids.snapshotId ? ((await gsc.getSnapshot(ids.snapshotId)).pages as PageMetrics[]) : [];
    else await begin('sync_gsc');
    if (redo('sync_gsc')) try {
      const snap = await gsc.sync({ siteUrl: req.siteUrl, days: req.days });
      ids.snapshotId = String(snap.id);
      pagesData = (await gsc.getSnapshot(ids.snapshotId)).pages as PageMetrics[];
      await end('sync_gsc', 'done', `Read ${pagesData.length} page${pagesData.length === 1 ? '' : 's'} with search data for the last ${req.days} days (${(snap.totals as any)?.impressions ?? 0} impressions in total).`);
    } catch (e) {
      // chosen pages (a campaign) are worked on even without search figures; a page Google has never shown has none anyway
      if (req.urls?.length) await end('sync_gsc', 'done', `Search Console could not be read (${msg(e)}), so the chosen pages are audited without search figures.`);
      else await failStep('sync_gsc', e);
    }

    // ---------------------------------------------------------------- 2. rank
    // pages the closed loop is still measuring are left alone, so each change can be judged on its own
    const excluded = new Set((req.excludeUrls ?? []).map(normUrl));
    const candidates = excluded.size ? pagesData.filter((p) => !excluded.has(normUrl(p.url))) : pagesData;
    const opps = req.urls?.length ? chosenPages(req.urls, pagesData) : rankOpportunities(candidates, { minImpressions: req.minImpressions, limit: req.top });
    if (redo('rank_pages')) {
    await begin('rank_pages');
    if (!opps.length) {
      await end('rank_pages', 'done', `No page has at least ${req.minImpressions} impressions and a low click rate, a position just off page one, or falling clicks. There is nothing to improve from this data.${excluded.size ? ` (${excluded.size} page${excluded.size === 1 ? ' was' : 's were'} left out because an earlier change is still being measured.)` : ''}`);
      summary.note = 'No page qualified, so nothing was audited or drafted.';
      await stopCompleted('done', 'No page qualified, so there was nothing to do.');
    }
    weakPages = opps.map((o, i) => baseWeak(o, i + 1));
    if (req.urls?.length) await end('rank_pages', 'done', `${opps.length} chosen page${opps.length === 1 ? '' : 's'}; ${opps.filter((o) => o.metrics.impressions > 0).length} of them have Search Console figures.`);
    else await end('rank_pages', 'done', `${opps.length} page${opps.length === 1 ? '' : 's'} chosen out of ${candidates.length}, ordered by estimated extra clicks.${excluded.size ? ` ${excluded.size} page${excluded.size === 1 ? ' was' : 's were'} left out because an earlier change is still being measured.` : ''}`);
    }

    // ---------------------------------------------------------------- 3. audit
    const errors = new Map<string, string>();
    let pages: PageInput[] = [];
    if (!redo('audit_pages')) {
      // resumed: the audits are already stored
      for (const w of weakPages) if (w.score === null) errors.set(normUrl(w.url), w.reasons.find((r) => r.startsWith('Could not be audited: '))?.slice('Could not be audited: '.length) ?? 'The page could not be audited.');
      pages = ids.siteAuditId ? await loadSiteAudit(ids.siteAuditId).then((r) => r.pages).catch(() => []) : [];
    } else {
    await begin('audit_pages');
    const retryNote: string[] = [];
    try {
      const valid: string[] = [];
      for (const o of opps) {
        try {
          valid.push((await validateAuditUrl(o.url)).url);
        } catch (e) {
          errors.set(normUrl(o.url), msg(e));
        }
      }
      if (!valid.length) throw new AppError(400, 'NO_AUDITABLE_PAGES', 'None of the chosen pages is an address that can be audited.');
      // Polls the site audit, moving it forward from here (stopped page audits are re-run, the summary is computed), and
      // hands off to a fresh invocation before this one's deadline. `since` bounds the total wait across invocations.
      const waitFor = async (siteId: string, since: number): Promise<LeanDoc> => {
        for (;;) {
          const d = await ensureSiteProgress(siteId);
          if (!d) throw new AppError(500, 'SITE_AUDIT_MISSING', 'The site audit disappeared.');
          if (d.status === 'completed' || d.status === 'failed') return d;
          if (Date.now() - since > autopilotDeps.auditTimeoutMs) throw new AppError(504, 'AUDIT_TIMEOUT', 'The audits did not finish in time.');
          if (!hasTime(deadline, autopilotDeps.pollMs + 15_000)) throw new YieldRun();
          await sleep(autopilotDeps.pollMs);
        }
      };
      const stepStart = Date.parse(step('audit_pages').startedAt ?? now());
      const reusable = ids.siteAuditId ? ((await GoogleSeoSiteAudit.findById(ids.siteAuditId).lean().catch(() => null)) as LeanDoc | null) : null;
      let doc: LeanDoc;
      // a site audit this run already started is reused unless it failed (a resume after the run failed, or a hand-off)
      if (resume && reusable && reusable.status !== 'failed') doc = reusable.status === 'completed' ? reusable : await waitFor(ids.siteAuditId!, stepStart);
      else {
        const site = await autopilotDeps.startSiteAudit({ urls: valid }, 'autopilot');
        ids.siteAuditId = String(site._id);
        await save();
        doc = await waitFor(ids.siteAuditId, stepStart);
      }
      const entries = (doc.pages ?? []) as { url: string; auditId?: string | null; error?: string }[];
      const kids = (await GoogleSeoAudit.find({ _id: { $in: entries.map((e) => e.auditId).filter(Boolean) } }, { report: 0 }).lean()) as LeanDoc[];
      const kid = new Map(kids.map((k) => [String(k._id), k]));
      const failedEntries: string[] = [];
      for (const e of entries) {
        const k = e.auditId ? kid.get(e.auditId) : undefined;
        if (!k || k.status !== 'completed') {
          errors.set(normUrl(e.url), e.error ?? (k?.error as any)?.message ?? 'The page could not be fetched or audited.');
          failedEntries.push(e.url);
        }
      }
      if (doc.status === 'completed') pages = (await loadSiteAudit(ids.siteAuditId!)).pages;
      else errors.set('*', (doc.error as any)?.message ?? 'None of the pages could be audited.');
      // Some pages timed out while others worked: try those once more, one page at a time, after a short pause.
      // Progress is stored per page, so a hand-off in the middle does not retry a page twice.
      const timedOut = failedEntries.filter((u) => TIMEOUT_RE.test(errors.get(normUrl(u)) ?? ''));
      if (pages.length && timedOut.length) {
        const done = ((summary.auditRetryDone as Record<string, 'recovered' | 'still'> | undefined) ??= {});
        if (timedOut.some((u) => !done[u])) await sleep(autopilotDeps.auditRetryPauseMs);
        for (const u of timedOut) {
          if (done[u]) continue;
          try {
            const one = await waitFor(String((await autopilotDeps.startSiteAudit({ urls: [u] }, 'autopilot'))._id), Date.now());
            done[u] = one.status === 'completed' && ((one.pages ?? []) as { auditId?: string | null }[]).some((x) => x.auditId) ? 'recovered' : 'still';
          } catch (e) {
            if (e instanceof YieldRun || e instanceof OutOfTime || e instanceof LostLease) throw e;
            done[u] = 'still';
          }
          await save();
        }
        const recovered = timedOut.filter((u) => done[u] === 'recovered');
        const still = timedOut.filter((u) => done[u] !== 'recovered');
        summary.auditRetry = { timedOut, recovered, stillFailing: still };
        // The plan is built from one site audit, so a page recovered now is not part of this plan; it keeps its error here and a new run (or resume of a run that stopped earlier) will include it.
        retryNote.push(`${timedOut.length} page${timedOut.length === 1 ? '' : 's'} timed out and ${timedOut.length === 1 ? 'was' : 'were'} retried once${recovered.length ? `; ${recovered.length} answered on retry (${recovered.join(', ')}) but ${recovered.length === 1 ? 'is' : 'are'} not in this plan because the plan is built from the first site audit` : '; none answered'}${still.length ? `; still failing: ${still.join(', ')}` : ''}. Start a new run to include them.`);
      } else if (failedEntries.length && pages.length) retryNote.push(`Failed pages: ${failedEntries.join(', ')} (not timeouts, so not retried).`);
    } catch (e) {
      await failStep('audit_pages', e);
    }
    weakPages = rankWeakPages(opps, pages, errors, null);
    if (!pages.length) {
      step('audit_pages').status = 'failed';
      step('audit_pages').detail = `None of the ${opps.length} pages could be audited. Each is listed with its error. Run /resume to try again.`;
      step('audit_pages').finishedAt = now();
      await skipRest('Not run because no page could be audited.');
      await finish('failed', 'audit_pages', { code: 'NO_PAGES_AUDITED', message: 'None of the chosen pages could be audited.', step: 'audit_pages' });
      throw new StopRun();
    }
    await end('audit_pages', 'done', `${pages.length} of ${opps.length} page${opps.length === 1 ? '' : 's'} audited${errors.size ? `; ${opps.length - pages.length} could not be audited and ${opps.length - pages.length === 1 ? 'is' : 'are'} listed with the error` : ''}.${retryNote.length ? ` ${retryNote.join(' ')}` : ''}`);
    }

    // ---------------------------------------------------------------- 4. plan
    let recs: Recommendation[] = [];
    if (!redo('plan')) recs = (((await getPlanDoc(ids.planId!)).report as ImprovementPlanReport | null)?.recommendations ?? []) as Recommendation[];
    else {
    await begin('plan');
    try {
      // a plan this run already made (before a hand-off) is reused, never made twice
      const existing = resume && ids.planId ? await getPlanDoc(ids.planId).catch(() => null) : null;
      if (existing?.report) recs = ((existing.report as ImprovementPlanReport).recommendations ?? []) as Recommendation[];
      else {
        const { doc } = await createPlan(createPlanBody.parse({ siteAuditId: ids.siteAuditId, gscSnapshotId: ids.snapshotId ?? undefined, regenerate: true }), 'autopilot');
        ids.planId = String(doc._id);
        await save();
        recs = ((doc.report as ImprovementPlanReport).recommendations ?? []) as Recommendation[];
        if (req.pageFocus?.length || req.trendFocus) {
          const present = pages.map((p) => ({ url: p.url, title: p.report.extracted.seo.title ?? null, description: p.report.extracted.seo.metaDescription ?? null }));
          const extra = req.pageFocus?.length ? focusRecommendations(recs, present, req.pageFocus) : trendRecommendations(recs, present, req.trendFocus!, await siteSpread(req.siteUrl, pages.map((p) => p.url)));
          const left = present.length - new Set([...recs, ...extra].filter((r) => r.affectedComponent === '<title>').map((r) => normUrl(r.pageUrl))).size;
          if (left > 0) notes.push(`${left} of ${present.length} pages keep their search title: it already names the page and holds the search it is found for.`);
          await addRecommendations(ids.planId, extra);
          recs = [...recs, ...extra];
        }
      }
    } catch (e) {
      await failStep('plan', e);
    }
    const draftableByPage = (url: string) => recs.filter((r) => isDraftable(r) && normUrl(r.pageUrl) === normUrl(url)).length;
    weakPages = rankWeakPages(opps, pages, errors, { draftableByPage });
    summary.recommendations = recs.length;
    await end('plan', 'done', `${recs.length} recommendation${recs.length === 1 ? '' : 's'} made using the Search Console numbers; ${recs.filter(isDraftable).length} of them can be drafted. Pages were re-ranked with that count.`);
    }

    if (!req.autoApprove) {
      await end('approve', 'skipped', 'Auto-approve is off. Review the plan and approve the recommendations you want drafted.');
      await stopCompleted('awaiting_approval', 'Waiting for a person to approve recommendations.');
    }

    // ---------------------------------------------------------------- 5. approve
    const rankOf = new Map(weakPages.map((w) => [normUrl(w.url), w.rank]));
    let approved: string[] = Array.isArray(summary.approvedRecommendationIds) ? (summary.approvedRecommendationIds as string[]) : [];
    if (redo('approve')) {
    await begin('approve');
    // on resume, recommendations an interrupted run had already approved are kept
    let chosen = recs.filter((r) => (r.status === 'pending' || (resume && r.status === 'approved')) && isDraftable(r) && rankOf.has(normUrl(r.pageUrl)) && pages.some((p) => normUrl(p.url) === normUrl(r.pageUrl)));
    chosen.sort((a, b) => rankOf.get(normUrl(a.pageUrl))! - rankOf.get(normUrl(b.pageUrl))!);
    const capNotes: string[] = [];
    if (req.useAi) {
      const pageOrder = [...new Set(chosen.map((r) => normUrl(r.pageUrl)))];
      const keepPages = new Set(pageOrder.slice(0, AI_MAX_PAGES));
      if (pageOrder.length > AI_MAX_PAGES) capNotes.push(`AI drafting is limited to ${AI_MAX_PAGES} pages per run, so only the ${AI_MAX_PAGES} weakest pages were approved`);
      const per = new Map<string, number>();
      let dropped = 0;
      chosen = chosen.filter((r) => {
        if (!keepPages.has(normUrl(r.pageUrl))) return false;
        const n = (per.get(normUrl(r.pageUrl)) ?? 0) + 1;
        per.set(normUrl(r.pageUrl), n);
        if (n > AI_RECS_PER_PAGE) { dropped++; return false; }
        return true;
      });
      if (dropped) capNotes.push(`at most ${AI_RECS_PER_PAGE} recommendations per page go to one AI call, so ${dropped} lower-priority one${dropped === 1 ? ' was' : 's were'} left pending`);
    }
    approved = [];
    try {
      await setStatuses(ids.planId!, chosen.filter((r) => r.status !== 'approved').map((r) => r.id), 'approved', 'Approved automatically by autopilot (a draftable, non-research recommendation on a weak page).', 'autopilot');
      approved = chosen.map((r) => r.id);
    } catch (e) {
      await failStep('approve', e);
    }
    summary.approvedRecommendationIds = approved;
    notes.push(...capNotes.map((c) => `${c[0]!.toUpperCase()}${c.slice(1)}.`));
    if (!approved.length) {
      await end('approve', 'done', 'No recommendation qualified for automatic approval (it must be a draftable, non-research item on one of the weak pages).');
      await stopCompleted('done', 'Nothing was approved, so there was nothing to draft.');
    }
    await end('approve', 'done', `Approved ${approved.length}: ${approved.join(', ')}.${capNotes.length ? ` Note: ${capNotes.join('; ')}.` : ''}`);
    }

    // ---------------------------------------------------------------- 6. draft
    let draftReport: DraftReport | null = null;
    if (!redo('draft')) draftReport = ((await PageDraftDoc.findById(ids.draftId).lean()) as LeanDoc | null)?.report as DraftReport;
    else {
    if (req.useAi && !(await itsTurn(id, stored.createdAt))) {
      Object.assign(step('draft'), { status: 'running', startedAt: step('draft').startedAt ?? now(), detail: `Waits for its turn: the free AI services answer a few requests a minute, so ${DRAFT_AT_ONCE} runs use them at a time.` });
      await save({ status: 'running', stage: 'draft' });
      throw new WaitTurn();
    }
    await begin('draft');
    try {
      // a draft this run already made (before a hand-off) is reused, never made twice
      const existing = resume && ids.draftId ? ((await PageDraftDoc.findById(ids.draftId).lean().catch(() => null)) as LeanDoc | null) : null;
      if (existing?.report) draftReport = existing.report as DraftReport;
      else {
        const d = await createDraft({ planId: ids.planId!, recommendationIds: approved, useAi: req.useAi, competitorBrief: req.competitorBrief, leaveSensitiveAlone: req.leaveSensitiveAlone ?? false }, 'autopilot');
        ids.draftId = String(d._id);
        await save();
        draftReport = d.report as DraftReport;
      }
    } catch (e) {
      await failStep('draft', e);
    }
    const drafted = draftReport!.pages.flatMap((p) => p.changes);
    summary.changesDrafted = drafted.length;
    summary.notDrafted = draftReport!.notDrafted.length;
    await end('draft', 'done', `${drafted.length} change${drafted.length === 1 ? '' : 's'} drafted for ${draftReport!.coverage.drafted} recommendation${draftReport!.coverage.drafted === 1 ? '' : 's'}; ${draftReport!.notDrafted.length} could not be drafted safely${req.useAi ? '' : ' without AI'}.${req.useAi ? ` AI ${draftReport!.ai.ran ? 'ran' : 'did not run'}.` : ''}`);
    }
    // re-read so changes accepted before a hand-off show as accepted
    if (resume && ids.draftId) draftReport = (((await PageDraftDoc.findById(ids.draftId).lean()) as LeanDoc | null)?.report as DraftReport) ?? draftReport;
    const all = draftReport!.pages.flatMap((p) => p.changes);

    // ---------------------------------------------------------------- 7. accept
    let accepted: string[] = Array.isArray(summary.acceptedChangeIds) ? (summary.acceptedChangeIds as string[]) : [];
    if (redo('accept')) {
    await begin('accept');
    // on resume, changes an interrupted run had already accepted are kept
    const acceptable = draftReport!.pages.map((p) => ({ url: p.pageUrl, changes: p.changes.filter((c) => (c.status === 'proposed' || (resume && c.status === 'accepted')) && !NOT_ACCEPTED.has(c.type) && (!req.changeTypes || req.changeTypes.includes(c.type)) && !c.unconfirmedFacts?.length) })).filter((p) => p.changes.length);
    const rankIn = (u: string) => rankOf.get(normUrl(u)) ?? 99;
    acceptable.sort((a, b) => rankIn(a.url) - rankIn(b.url));
    const accPages = acceptable.slice(0, REAUDIT_MAX_PAGES);
    accepted = [];
    try {
      const wanted = accPages.flatMap((p) => p.changes);
      // figures a person must confirm come back as refused: they are never accepted automatically
      const refused = await setChangeStatuses(ids.draftId!, wanted.filter((c) => c.status !== 'accepted').map((c) => ({ changeId: c.id, status: 'accepted' as const, note: 'Accepted automatically by autopilot.' })));
      accepted = wanted.filter((c) => !refused.has(c.id)).map((c) => c.id);
    } catch (e) {
      await failStep('accept', e);
    }
    const left = all.length - accepted.length;
    summary.acceptedChangeIds = accepted;
    summary.changesLeftForAPerson = left;
    const capAcc = acceptable.length > REAUDIT_MAX_PAGES ? ` Re-audit checks ${REAUDIT_MAX_PAGES} pages at a time, so only the ${REAUDIT_MAX_PAGES} weakest pages' changes were accepted.` : '';
    await end('accept', 'done', `Accepted ${accepted.length} change${accepted.length === 1 ? '' : 's'}. ${left} left for a person (developer tasks, visual specifications, figures to confirm${capAcc ? ', page cap' : ''}).${capAcc}`);
    }

    // ---------------------------------------------------------------- 8. reaudit
    if (!accepted.length) {
      await end('reaudit', 'skipped', 'No change was accepted, so there is nothing to re-audit.');
      await finish('completed', 'done');
      return;
    }
    if (!redo('reaudit')) {
      await finish('completed', 'done');
      return;
    }
    await begin('reaudit');
    try {
      const didNotAnswer = (r: LeanDoc) => ((r.report?.pages ?? []) as { status: string; error?: string | null }[]).some((p) => p.status !== 'completed' && TIMEOUT_RE.test(p.error ?? ''));
      // a re-audit this run already completed (before a hand-off) is reused; a failed one is made again
      const existing = resume && ids.reauditId ? ((await DraftReaudit.findById(ids.reauditId).lean().catch(() => null)) as LeanDoc | null) : null;
      let r = existing && existing.status === 'completed' && !didNotAnswer(existing) ? existing : await createReaudit({ draftId: ids.draftId!, include: 'accepted', aiAssist: false }, 'autopilot');
      let retried = false;
      // one retry after a pause, only if this invocation still has the time for it (otherwise resume retries later)
      if (didNotAnswer(r) && hasTime(deadline, autopilotDeps.reauditRetryPauseMs + STEP_RESERVE_MS.reaudit)) {
        retried = true;
        await sleep(autopilotDeps.reauditRetryPauseMs);
        r = await createReaudit({ draftId: ids.draftId!, include: 'accepted', aiAssist: false }, 'autopilot');
      }
      ids.reauditId = String(r._id);
      summary.reaudit = { status: r.status, ...(r.counts ?? {}) };
      const counts = r.counts as any;
      const missed = didNotAnswer(r);
      if (r.status !== 'completed' && missed) {
        // not a failure of the run: the changes and the plan are fine, only the check could not be made
        const s8 = step('reaudit');
        s8.status = 'failed';
        s8.detail = `The site did not answer; run resume later to retry the re-audit${retried ? ' (already tried twice, 20 seconds apart)' : ''}.`;
        s8.finishedAt = now();
        await save();
      } else {
        await end('reaudit', 'done', r.status === 'completed' ? `Re-audited ${counts?.pages ?? 0} page${counts?.pages === 1 ? '' : 's'} with the accepted changes applied to a copy: ${counts?.improvedRules ?? 0} rule${counts?.improvedRules === 1 ? '' : 's'} improved, ${counts?.regressedRules ?? 0} regressed. Nothing was published.${missed ? ' Some pages did not answer and were not checked; run resume later to retry.' : ''}` : 'The re-audit could not read the pages; see its report.');
      }
    } catch (e) {
      await failStep('reaudit', e);
    }
    await finish('completed', 'done');
  } catch (e) {
    if (e instanceof StopRun || e instanceof LostLease) return;
    if (e instanceof YieldRun || e instanceof OutOfTime) {
      // checkpoint: the current step stays "running" with its start time; a fresh invocation carries on from it
      await save({ status: 'running' }).catch(() => undefined);
      // waiting is no progress and no attempt either
      if (e instanceof WaitTurn) await AutopilotRun.updateOne({ _id: id, continuations: { $gt: 0 } }, { $inc: { continuations: -1 } }).catch(() => undefined);
      // a waiting run is left alone for a moment, or every look at it would start it for nothing
      await releaseLease(AutopilotRun, id, lease, true, e instanceof WaitTurn ? { lease: { owner: 'waiting', until: new Date(Date.now() + WAIT_TURN_MS) } } : {});
      if (e instanceof WaitTurn) return;
      if (!(await requestContinuation('autopilot', id))) logger.warn({ autopilotId: id }, 'autopilot handed off without a continuation; the next reader or cron tick carries it on');
      return;
    }
    logger.error({ err: e, autopilotId: id }, 'autopilot failed');
    await finish('failed', 'failed', { code: e instanceof AppError ? e.code : 'AUTOPILOT_FAILED', message: msg(e) }).catch(() => undefined);
  }
}

/** True when fewer than DRAFT_AT_ONCE older runs are at the drafting step. Only the free chain has to be shared like this. */
async function itsTurn(id: string, createdAt: Date): Promise<boolean> {
  if (autopilotDeps.aiName() !== 'chain') return true;
  const older = await AutopilotRun.countDocuments({ _id: { $ne: id }, status: 'running', stage: 'draft', createdAt: { $lt: createdAt, $gt: new Date(Date.now() - AUTO_CONTINUE_WITHIN_MS) } });
  return older < DRAFT_AT_ONCE;
}

const isDraftable = (r: Recommendation) => r.scope === 'page' && !r.requiresResearch && !r.developerAction && DRAFTABLE.has(r.category);

const f1 = (n: number) => (Math.round(n * 10) / 10).toString();

/** The pages a person chose, in their order, with Search Console figures where Google has any (zero otherwise). */
export function chosenPages(urls: string[], pagesData: PageMetrics[]): Opportunity[] {
  const byUrl = new Map(pagesData.map((p) => [normUrl(p.url), p]));
  const seen = new Set<string>();
  const out: Opportunity[] = [];
  for (const u of urls) {
    const k = normUrl(u);
    if (seen.has(k)) continue;
    seen.add(k);
    const p = byUrl.get(k);
    out.push({
      url: p?.url ?? u,
      kinds: [],
      estimatedExtraClicks: 0,
      reasons: [p ? 'Chosen for a campaign.' : 'Chosen for a campaign; Google shows no search figures for it yet.'],
      metrics: { clicks: p?.clicks ?? 0, impressions: p?.impressions ?? 0, ctr: p?.ctr ?? 0, position: p?.position ?? 0, prev: p?.prev ?? null },
      topQueries: [...(p?.queries ?? [])].sort((a, b) => b.impressions - a.impressions).slice(0, 5),
    });
  }
  return out;
}

function baseWeak(o: Opportunity, rank: number): WeakPage {
  const m = o.metrics;
  return { url: o.url, reasons: o.reasons, score: null, impressions: m.impressions, clicks: m.clicks, position: Math.round(m.position * 10) / 10, rank, whyWeak: `${m.impressions} impressions and ${m.clicks} clicks at average position ${f1(m.position)}; the audit has not run yet.` };
}

/**
 * Combines the Search Console opportunity (estimated extra clicks, kinds) with what the audit found (low score, critical/high
 * findings, draftable recommendations). Weights are fixed and only order the pages. A page that could not be audited stays in the list
 * with score null and its error, ranked after every audited page.
 */
function rankWeakPages(opps: Opportunity[], pages: PageInput[], errors: Map<string, string>, plan: { draftableByPage: (url: string) => number } | null): WeakPage[] {
  const maxExtra = Math.max(1, ...opps.map((o) => o.estimatedExtraClicks));
  const rows = opps.map((o) => {
    const key = normUrl(o.url);
    const page = pages.find((p) => normUrl(p.url) === key);
    const m = o.metrics;
    const reasons = [...o.reasons];
    if (!page) {
      const why = errors.get(key) ?? errors.get('*') ?? 'The page could not be audited.';
      return { o, score: -1, w: { url: o.url, reasons: [...reasons, `Could not be audited: ${why}`], score: null, impressions: m.impressions, clicks: m.clicks, position: Math.round(m.position * 10) / 10, rank: 0, whyWeak: `It had ${m.impressions} impressions and ${m.clicks} clicks at average position ${f1(m.position)}, but the page could not be audited (${why.replace(/\.$/, '')}).` } as WeakPage };
    }
    const seo = page.report.overview.overallSeoScore;
    const sev = page.report.ruleResults.filter((r) => !r.synthetic && (r.status === 'failed' || r.status === 'warning') && (r.severity === 'critical' || r.severity === 'high')).length;
    const draftable = plan ? plan.draftableByPage(o.url) : null;
    const points = (o.estimatedExtraClicks / maxExtra) * 40 + (seo === null ? 0 : ((100 - seo) / 100) * 30) + (Math.min(sev, 6) / 6) * 20 + (Math.min(draftable ?? 0, 6) / 6) * 10;
    const audit = `The audit scored it ${seo === null ? 'n/a' : `${seo}/100`} with ${sev} critical or high finding${sev === 1 ? '' : 's'}${draftable === null ? '' : ` and ${draftable} recommendation${draftable === 1 ? '' : 's'} that can be drafted`}.`;
    reasons.push(audit);
    return { o, score: points, w: { url: o.url, reasons, score: seo, impressions: m.impressions, clicks: m.clicks, position: Math.round(m.position * 10) / 10, rank: 0, whyWeak: `It had ${m.impressions} impressions and ${m.clicks} clicks at average position ${f1(m.position)} (about ${o.estimatedExtraClicks} more clicks possible by our rough estimate). ${audit}` } as WeakPage };
  });
  rows.sort((a, b) => b.score - a.score);
  return rows.map((r, i) => ({ ...r.w, rank: i + 1 }));
}
