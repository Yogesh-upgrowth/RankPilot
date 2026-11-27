import { AppError, NotFoundError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { createReaudit, REAUDIT_MAX_PAGES as REAUDIT_CEILING } from '../../draft-reauditor/services/reauditService';
import { AI_MAX_PAGES, createDraft, setChangeStatus } from '../../page-draft-generator/services/draftService';import { PageDraftDoc } from '../../page-draft-generator/models';
import type { DraftReport } from '../../page-draft-generator/types';
import { rankOpportunities, type Opportunity, type PageMetrics } from '../../search-console/engine/opportunities';
import * as gsc from '../../search-console/services/gscService';
import { GoogleSeoAudit, GoogleSeoSiteAudit } from '../../seo-auditor/models';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import { startSiteAudit } from '../../seo-auditor/services/siteAuditService';
import { normUrl } from '../../seo-improvement-strategist/engine/searchConsole';
import type { PageInput } from '../../seo-improvement-strategist/engine/util';
import { loadSiteAudit } from '../../seo-improvement-strategist/services/inputLoader';
import { createPlan, getPlanDoc, setStatus } from '../../seo-improvement-strategist/services/planService';
import { createPlanBody, type ImprovementPlanReport, type Recommendation } from '../../seo-improvement-strategist/types';
import { AutopilotRun, type LeanDoc } from '../models';
import { STEP_LABELS, STEP_NAMES, type AutopilotBody, type Step, type StepName, type WeakPage } from '../types';

/** Replaceable in tests. */
export const autopilotDeps = { startSiteAudit, pollMs: 1000, auditTimeoutMs: 15 * 60_000, /** pause before retrying pages that timed out in the audit step */ auditRetryPauseMs: 5000, /** pause before the one retry of a re-audit whose page did not answer */ reauditRetryPauseMs: 20_000 };

/** Module 3 sends at most this many recommendations of one page to the model per call (it chunks by itself; we cap what we approve). */
const AI_RECS_PER_PAGE = 6;
/** Module 4 checks at most this many pages at a time. */
const REAUDIT_MAX_PAGES = REAUDIT_CEILING;
/** Categories Module 3 can turn into a text change (metadata is drafted from the page; the rest by rules or, with AI, by the model). */
const DRAFTABLE = new Set(['metadata_improvement', 'heading_improvement', 'table_addition', 'content_addition', 'content_update', 'content_rewrite', 'aio_improvement', 'user_experience', 'internal_linking']);
/** Drafted change types that only a person can carry out: never auto-accepted. */
const NOT_ACCEPTED = new Set(['developer_task', 'add_visual_spec']);

const running = new Map<string, Promise<void>>();
/** Resolves when no autopilot run is active (tests). */
export async function autopilotIdle(): Promise<void> {
  while (running.size) await Promise.allSettled([...running.values()]);
}

const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof AppError ? e.message : e instanceof Error && !/mongo|ECONN/i.test(e.message) ? e.message : 'An unexpected error occurred. Check the server logs.');

export async function startAutopilot(body: AutopilotBody, actor = 'anonymous'): Promise<string> {
  const steps: Step[] = STEP_NAMES.map((name) => ({ name, label: STEP_LABELS[name], status: 'pending', detail: null, startedAt: null, finishedAt: null }));
  const doc = await AutopilotRun.create({ status: 'queued', stage: 'queued', request: body, steps, actor });
  const id = String(doc._id);
  const p = execute(id, body).catch((err) => logger.error({ err, autopilotId: id }, 'autopilot run crashed')).finally(() => running.delete(id));
  running.set(id, p);
  return id;
}

/**
 * Continues a failed or interrupted run from the first step that is not done, reusing the stored ids and the ranked pages.
 * A completed run whose re-audit step failed (the site did not answer) can be resumed too, to retry that step.
 */
export async function resumeAutopilot(id: string): Promise<string> {
  const d = (await AutopilotRun.findById(id).lean().catch(() => null)) as LeanDoc | null;
  if (!d) throw new NotFoundError('Autopilot run');
  if (running.has(id)) throw new AppError(409, 'RUN_ACTIVE', 'This run is still in progress.');
  const steps = (d.steps ?? []) as Step[];
  const reauditFailed = d.status === 'completed' && steps.find((s) => s.name === 'reaudit')?.status === 'failed';
  if (!(d.status === 'failed' || d.stage === 'interrupted' || reauditFailed)) throw new AppError(409, 'NOT_RESUMABLE', 'Only a failed or interrupted run can be resumed.');
  if (!steps.some((s) => s.status !== 'done')) throw new AppError(409, 'NOTHING_TO_RESUME', 'Every step of this run is already done.');
  const req = d.request as AutopilotBody;
  await AutopilotRun.updateOne({ _id: id }, { $set: { status: 'running', error: null, finishedAt: null } });
  const p = execute(id, req, true).catch((err) => logger.error({ err, autopilotId: id }, 'autopilot resume crashed')).finally(() => running.delete(id));
  running.set(id, p);
  return id;
}

/** Runs left queued/running by a stopped process cannot continue: mark them failed (same idea as recoverInterruptedAudits). */
export async function recoverInterruptedRuns(): Promise<number> {
  const res = await AutopilotRun.updateMany({ status: { $in: ['queued', 'running'] } }, { $set: { status: 'failed', stage: 'interrupted', error: { code: 'INTERRUPTED', message: 'The server restarted while this run was in progress. Start it again.' }, finishedAt: new Date() } });
  return res.modifiedCount;
}

export async function getRun(id: string) {
  const d = (await AutopilotRun.findById(id).lean().catch(() => null)) as LeanDoc | null;
  if (!d) throw new NotFoundError('Autopilot run');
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
    summary: d.summary ?? {},
    error: d.error ?? null,
    createdAt: d.createdAt,
    finishedAt: d.finishedAt ?? null,
  };
}

class StopRun extends Error {}

const TIMEOUT_RE = /time(d)?[ -]?out|did not (respond|answer)|ETIMEDOUT|aborted/i;

async function execute(id: string, req: AutopilotBody, resume = false): Promise<void> {
  const stored = (await AutopilotRun.findById(id).lean()) as LeanDoc;
  const steps = stored.steps as Step[];
  const ids: Record<string, string | null> = { snapshotId: stored.snapshotId ?? null, siteAuditId: stored.siteAuditId ?? null, planId: stored.planId ?? null, draftId: stored.draftId ?? null, reauditId: stored.reauditId ?? null };
  let weakPages: WeakPage[] = resume ? ((stored.weakPages ?? []) as WeakPage[]) : [];
  const summary: Record<string, unknown> = resume && stored.summary?.notes ? { ...stored.summary } : { notes: ['Nothing was published or written to any website. Recommendation statuses were only set to approved; none was marked implemented or verified.'] };
  const notes = summary.notes as string[];
  if (resume) {
    // steps that are not done start again from scratch (a failed step, the steps skipped after it, one interrupted while running)
    for (const s of steps) if (s.status !== 'done') Object.assign(s, { status: 'pending', detail: null, startedAt: null, finishedAt: null });
    notes.push(`Resumed at ${now()}: steps already done were not repeated.`);
  }
  const redo = (n: StepName) => steps.find((s) => s.name === n)!.status !== 'done';
  const save = (extra: Record<string, unknown> = {}) => AutopilotRun.updateOne({ _id: id }, { $set: { steps, weakPages, summary, ...ids, ...extra } });
  const step = (n: StepName) => steps.find((s) => s.name === n)!;
  const begin = async (n: StepName) => {
    const s = step(n);
    s.status = 'running';
    s.startedAt = now();
    await save({ status: 'running', stage: n });
  };
  const end = async (n: StepName, status: 'done' | 'skipped', detail: string) => {
    const s = step(n);
    s.status = status;
    s.detail = detail;
    s.finishedAt = now();
    if (status === 'skipped') s.startedAt ??= s.finishedAt;
    await save();
  };
  const skipRest = async (reason: string) => {
    for (const s of steps) if (s.status === 'pending') await end(s.name, 'skipped', reason);
  };
  const finish = async (status: 'completed' | 'failed', stage: string, error: unknown = null) => {
    await save({ status, stage, error, finishedAt: new Date() });
  };
  const failStep = async (n: StepName, e: unknown): Promise<never> => {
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
    if (!redo('sync_gsc')) pagesData = (await gsc.getSnapshot(ids.snapshotId!)).pages as PageMetrics[];
    else await begin('sync_gsc');
    if (redo('sync_gsc')) try {
      const snap = await gsc.sync({ siteUrl: req.siteUrl, days: req.days });
      ids.snapshotId = String(snap.id);
      pagesData = (await gsc.getSnapshot(ids.snapshotId)).pages as PageMetrics[];
      await end('sync_gsc', 'done', `Read ${pagesData.length} page${pagesData.length === 1 ? '' : 's'} with search data for the last ${req.days} days (${(snap.totals as any)?.impressions ?? 0} impressions in total).`);
    } catch (e) {
      await failStep('sync_gsc', e);
    }

    // ---------------------------------------------------------------- 2. rank
    const opps = rankOpportunities(pagesData, { minImpressions: req.minImpressions, limit: req.top });
    if (redo('rank_pages')) {
    await begin('rank_pages');
    if (!opps.length) {
      await end('rank_pages', 'done', `No page has at least ${req.minImpressions} impressions and a low click rate, a position just off page one, or falling clicks. There is nothing to improve from this data.`);
      summary.note = 'No page qualified, so nothing was audited or drafted.';
      await stopCompleted('done', 'No page qualified, so there was nothing to do.');
    }
    weakPages = opps.map((o, i) => baseWeak(o, i + 1));
    await end('rank_pages', 'done', `${opps.length} page${opps.length === 1 ? '' : 's'} chosen out of ${pagesData.length}, ordered by estimated extra clicks.`);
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
      const waitFor = async (siteId: string): Promise<LeanDoc> => {
        const started = Date.now();
        for (;;) {
          const d = (await GoogleSeoSiteAudit.findById(siteId).lean()) as LeanDoc | null;
          if (!d) throw new AppError(500, 'SITE_AUDIT_MISSING', 'The site audit disappeared.');
          if (d.status === 'completed' || d.status === 'failed') return d;
          if (Date.now() - started > autopilotDeps.auditTimeoutMs) throw new AppError(504, 'AUDIT_TIMEOUT', 'The audits did not finish in time.');
          await sleep(autopilotDeps.pollMs);
        }
      };
      const reusable = ids.siteAuditId ? ((await GoogleSeoSiteAudit.findById(ids.siteAuditId).lean().catch(() => null)) as LeanDoc | null) : null;
      let doc: LeanDoc;
      if (resume && reusable?.status === 'completed') doc = reusable; // resumed: the site audit finished before the run stopped
      else {
        const site = await autopilotDeps.startSiteAudit({ urls: valid }, 'autopilot');
        ids.siteAuditId = String(site._id);
        await save();
        doc = await waitFor(ids.siteAuditId);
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
      const timedOut = failedEntries.filter((u) => TIMEOUT_RE.test(errors.get(normUrl(u)) ?? ''));
      if (pages.length && timedOut.length) {
        await sleep(autopilotDeps.auditRetryPauseMs);
        const recovered: string[] = [];
        const still: string[] = [];
        for (const u of timedOut) {
          try {
            const one = await waitFor(String((await autopilotDeps.startSiteAudit({ urls: [u] }, 'autopilot'))._id));
            const ok = one.status === 'completed' && ((one.pages ?? []) as { auditId?: string | null }[]).some((x) => x.auditId);
            (ok ? recovered : still).push(u);
          } catch {
            still.push(u);
          }
        }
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
      const { doc } = await createPlan(createPlanBody.parse({ siteAuditId: ids.siteAuditId, gscSnapshotId: ids.snapshotId, regenerate: true }), 'autopilot');
      ids.planId = String(doc._id);
      recs = ((doc.report as ImprovementPlanReport).recommendations ?? []) as Recommendation[];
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
      for (const r of chosen) {
        if (r.status !== 'approved') await setStatus(ids.planId!, r.id, 'approved', 'Approved automatically by autopilot (a draftable, non-research recommendation on a weak page).', 'autopilot');
        approved.push(r.id);
      }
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
    await begin('draft');
    try {
      const d = await createDraft({ planId: ids.planId!, recommendationIds: approved, useAi: req.useAi }, 'autopilot');
      ids.draftId = String(d._id);
      draftReport = d.report as DraftReport;
    } catch (e) {
      await failStep('draft', e);
    }
    const drafted = draftReport!.pages.flatMap((p) => p.changes);
    summary.changesDrafted = drafted.length;
    summary.notDrafted = draftReport!.notDrafted.length;
    await end('draft', 'done', `${drafted.length} change${drafted.length === 1 ? '' : 's'} drafted for ${draftReport!.coverage.drafted} recommendation${draftReport!.coverage.drafted === 1 ? '' : 's'}; ${draftReport!.notDrafted.length} could not be drafted safely${req.useAi ? '' : ' without AI'}.${req.useAi ? ` AI ${draftReport!.ai.ran ? 'ran' : 'did not run'}.` : ''}`);
    }
    const all = draftReport!.pages.flatMap((p) => p.changes);

    // ---------------------------------------------------------------- 7. accept
    let accepted: string[] = Array.isArray(summary.acceptedChangeIds) ? (summary.acceptedChangeIds as string[]) : [];
    if (redo('accept')) {
    await begin('accept');
    // on resume, changes an interrupted run had already accepted are kept
    const acceptable = draftReport!.pages.map((p) => ({ url: p.pageUrl, changes: p.changes.filter((c) => (c.status === 'proposed' || (resume && c.status === 'accepted')) && !NOT_ACCEPTED.has(c.type) && !c.unconfirmedFacts?.length) })).filter((p) => p.changes.length);
    const rankIn = (u: string) => rankOf.get(normUrl(u)) ?? 99;
    acceptable.sort((a, b) => rankIn(a.url) - rankIn(b.url));
    const accPages = acceptable.slice(0, REAUDIT_MAX_PAGES);
    accepted = [];
    try {
      for (const p of accPages) for (const c of p.changes) {
        if (c.status !== 'accepted') {
          try {
            await setChangeStatus(ids.draftId!, c.id, 'accepted', 'Accepted automatically by autopilot.');
          } catch (e) {
            if ((e as { code?: string }).code === 'FACTS_NOT_CONFIRMED') continue; // figures a person must confirm: never auto-accepted
            throw e;
          }
        }
        accepted.push(c.id);
      }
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
      let r = await createReaudit({ draftId: ids.draftId!, include: 'accepted', aiAssist: false }, 'autopilot');
      let retried = false;
      if (didNotAnswer(r)) {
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
    if (e instanceof StopRun) return;
    logger.error({ err: e, autopilotId: id }, 'autopilot failed');
    await finish('failed', 'failed', { code: e instanceof AppError ? e.code : 'AUTOPILOT_FAILED', message: msg(e) });
  }
}

const isDraftable = (r: Recommendation) => r.scope === 'page' && !r.requiresResearch && !r.developerAction && DRAFTABLE.has(r.category);

const f1 = (n: number) => (Math.round(n * 10) / 10).toString();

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

