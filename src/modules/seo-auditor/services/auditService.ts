import mongoose from 'mongoose';
import { config } from '../../../config';
import { AppError, FetchError, NotFoundError, UnsafeUrlError, ValidationError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { AI_RULE_IDS, runAiAssist, type AiRun } from '../ai/aiAssist';
import { evaluateRules } from '../evaluators/engine';
import { getKnowledgeBase } from '../knowledge';
import { GoogleSeoAudit, type LeanDoc } from '../models';
import { buildReport, reportToMarkdown } from '../report/builder';
import { scanPage } from '../scanner/pageScanner';
import { validateAuditUrl } from '../scanner/urlValidation';
import { computeScores } from '../scoring/engine';
import { STAGES, type AiUsageSummary, type AuditInput, type AuditOptions, type ContentType, type SeoAuditReport, type StageName, type StageState } from '../types';
import { keepAlive, runInBackground } from '../../../shared/runtime/background';
import { claim, createLeased, isUnheld, leaseKeeper, orphanFilter, releaseLease, type Lease } from '../../../shared/runtime/lease';

const STAGE_LABELS: Record<StageName, string> = {
  validating_url: 'Validating URL',
  fetching_page: 'Fetching webpage',
  extracting_content: 'Extracting page content',
  analyzing_technical: 'Analyzing technical SEO',
  retrieving_rules: 'Retrieving Google rules',
  evaluating_rules: 'Evaluating rules',
  calculating_scores: 'Calculating scores',
  generating_report: 'Generating report',
};

const MAX_WAITING = 50;

// ---------------------------------------------------------------- bounded in-process queue
/**
 * Audits run in this process, at most AUDIT_MAX_CONCURRENT at a time; extra audits wait. A single audit cannot
 * overload the server: it fetches one page, one robots.txt, one sitemap and a capped set of links.
 */
class AuditQueue {
  private running = 0;
  private waiting: (() => void)[] = [];
  private idleWaiters: (() => void)[] = [];

  get load() {
    return this.running + this.waiting.length;
  }

  push(job: () => Promise<void>): void {
    if (this.load >= MAX_WAITING) throw new AppError(429, 'AUDIT_QUEUE_FULL', 'Too many audits are in progress. Try again shortly.');
    let finished!: () => void;
    const done = new Promise<void>((r) => (finished = r));
    const start = () => {
      this.running++;
      job()
        .catch((err) => logger.error({ err }, 'audit job crashed'))
        .finally(() => {
          this.running--;
          finished();
          const next = this.waiting.shift();
          if (next) next();
          else if (this.running === 0) this.idleWaiters.splice(0).forEach((r) => r());
        });
    };
    // On a serverless host the invocation that queued the audit stays alive until it has run (or the deadline hits;
    // then its lease expires and recoverInterruptedAudits re-runs it elsewhere).
    keepAlive(done);
    if (this.running < config.audit.maxConcurrent) start();
    else this.waiting.push(start);
  }

  /** Resolves when nothing is running or waiting (used by tests and scripts). */
  idle(): Promise<void> {
    return this.running === 0 && this.waiting.length === 0 ? Promise.resolve() : new Promise((r) => this.idleWaiters.push(r));
  }
}
export const auditQueue = new AuditQueue();

// ---------------------------------------------------------------- input normalisation
export interface AuditRequest {
  url: string;
  targetKeyword?: string;
  targetAudience?: string;
  contentType?: ContentType;
  options?: Partial<AuditOptions>;
}

const clean = (s: string | undefined) => (s && s.trim() ? s.replace(/\s+/g, ' ').trim().slice(0, 200) : undefined);

export function normalizeInput(req: AuditRequest, url: string): AuditInput {
  return {
    url,
    targetKeyword: clean(req.targetKeyword),
    targetAudience: clean(req.targetAudience),
    contentType: req.contentType,
    options: {
      aiAssist: req.options?.aiAssist ?? false,
      linkCheck: req.options?.linkCheck ?? config.audit.linkCheckEnabled,
      pageSpeed: req.options?.pageSpeed ?? config.audit.psiEnabled,
    },
  };
}

// ---------------------------------------------------------------- lifecycle
const initialStages = (): StageState[] => STAGES.map((name) => ({ name, label: STAGE_LABELS[name], status: 'pending' as const }));

async function setStage(id: mongoose.Types.ObjectId, name: StageName, status: StageState['status'], detail?: string) {
  const now = new Date();
  const set: Record<string, unknown> = { 'stages.$[s].status': status };
  if (status === 'running') set['stages.$[s].startedAt'] = now;
  if (status === 'done' || status === 'failed' || status === 'skipped') set['stages.$[s].finishedAt'] = now;
  if (detail !== undefined) set['stages.$[s].detail'] = detail.slice(0, 300);
  await GoogleSeoAudit.updateOne({ _id: id }, { $set: set }, { arrayFilters: [{ 's.name': name }] });
}

/**
 * Validates the URL (so bad or unsafe URLs are rejected immediately with a 4xx), stores the audit and queues it.
 * Returns the stored audit in its initial state; poll getAudit for progress.
 */
export async function startAudit(req: AuditRequest, actor = 'anonymous'): Promise<LeanDoc> {
  const validated = await validateAuditUrl(req.url);
  const input = normalizeInput(req, validated.url);
  const now = new Date();
  const stages = initialStages();
  stages[0] = { ...stages[0]!, status: 'done', startedAt: now, finishedAt: now, detail: validated.schemeAssumed ? 'Scheme omitted; https assumed' : 'URL is a public http(s) address' };
  const { doc, lease } = await createLeased<LeanDoc>(GoogleSeoAudit, {
    status: 'queued',
    input,
    submittedUrl: input.url,
    stages,
    actor,
    attempts: 1,
    expiresAt: config.audit.retentionDays > 0 ? new Date(now.getTime() + config.audit.retentionDays * 86_400_000) : null,
  });
  try {
    auditQueue.push(() => executeAudit(doc._id, lease));
  } catch (err) {
    await GoogleSeoAudit.deleteOne({ _id: doc._id });
    leaseKeeper.drop(GoogleSeoAudit, doc._id);
    throw err;
  }
  return doc;
}

/** Convenience for tests and scripts: start an audit and wait for it to finish. */
export async function runAuditToCompletion(req: AuditRequest, actor = 'script'): Promise<LeanDoc> {
  const doc = await startAudit(req, actor);
  await auditQueue.idle();
  return (await GoogleSeoAudit.findById(doc._id).lean()) as LeanDoc;
}

const safeMessage = (err: unknown): { code: string; message: string } => {
  if (err instanceof UnsafeUrlError) return { code: 'UNSAFE_URL', message: err.message };
  if (err instanceof ValidationError) return { code: 'VALIDATION_ERROR', message: err.message };
  if (err instanceof FetchError) {
    const m = err.kind === 'timeout' ? 'The page did not respond in time.' : err.kind === 'too_large' ? 'The page is larger than the size limit.' : err.kind === 'redirect' ? 'The page redirected too many times or to an invalid address.' : `The page could not be fetched (${err.message.slice(0, 160)}).`;
    return { code: `FETCH_${err.kind.toUpperCase()}`, message: m };
  }
  return { code: 'AUDIT_FAILED', message: 'The audit failed unexpectedly. Check the server logs.' };
};

async function executeAudit(id: mongoose.Types.ObjectId, lease: Lease): Promise<void> {
  try {
    await runAudit(id, lease);
  } finally {
    leaseKeeper.drop(GoogleSeoAudit, id);
  }
}

async function runAudit(id: mongoose.Types.ObjectId, lease: Lease): Promise<void> {
  const doc = (await GoogleSeoAudit.findById(id).lean()) as LeanDoc | null;
  // gone, or another worker took it over (this one was frozen past its lease): leave it to them
  if (!doc || doc.lease?.owner !== lease.owner) return;
  const input = doc.input as AuditInput;
  await GoogleSeoAudit.updateOne({ _id: id }, { $set: { status: 'running', startedAt: new Date() } });
  let current: StageName = 'fetching_page';
  const auditedAt = new Date();
  try {
    // ---------------------------------------------------- scan (fetching, extracting, technical)
    const scan = await scanPage(input.url, input, async (stage, state, detail) => {
      current = stage;
      await setStage(id, stage, state === 'running' ? 'running' : 'done', detail);
    });

    // ---------------------------------------------------- rules
    current = 'retrieving_rules';
    await setStage(id, current, 'running');
    const kb = getKnowledgeBase();
    const enabled = kb.rules.filter((r) => r.enabled);
    const aiRules = enabled.filter((r) => r.validationType === 'ai_assisted' && AI_RULE_IDS.includes(r.id as never) && (!r.applicability.requires?.includes('targetKeyword') || input.targetKeyword) && (!r.applicability.requires?.includes('targetAudience') || input.targetAudience));
    await setStage(id, current, 'done', `${enabled.length} enabled rules from knowledge base v${kb.version} (${kb.rules.length - enabled.length} disabled)`);

    current = 'evaluating_rules';
    await setStage(id, current, 'running');
    let aiRun: AiRun | null = null;
    let ai: AiUsageSummary = { requested: input.options.aiAssist, ran: false, provider: null, model: null, synthetic: false, inputTokens: 0, outputTokens: 0, estimatedCostUsd: null, note: input.options.aiAssist ? null : 'AI-assisted checks were not requested.' };
    const mainWords = scan.page.content.article.wordCount;
    if (input.options.aiAssist) {
      if (!scan.isHtml || scan.accessBlocked || mainWords < 30) ai = { ...ai, note: 'There was not enough readable page text for an AI review.' };
      else {
        aiRun = await runAiAssist(input, scan, aiRules);
        ai = aiRun.usage;
      }
    }
    const { results, disabled } = evaluateRules(kb, input, scan, aiRun);
    await setStage(id, current, 'done', `${results.length} rules evaluated${input.options.aiAssist ? (ai.ran ? '; AI review completed' : '; AI review did not run') : ''}`);

    // ---------------------------------------------------- scores and report
    current = 'calculating_scores';
    await setStage(id, current, 'running');
    const scores = computeScores(kb, results);
    await setStage(id, current, 'done', `SEO ${scores.overall.score ?? 'n/a'}, AIO ${scores.aio.score ?? 'n/a'}, coverage ${scores.coverage.coveragePct ?? 'n/a'}%`);

    current = 'generating_report';
    await setStage(id, current, 'running');
    const report = buildReport({ auditId: String(id), input, scan, kb, results, scores, ai, disabledRules: disabled, auditedAt });
    await GoogleSeoAudit.updateOne(
      { _id: id },
      {
        $set: {
          status: 'completed',
          lease: null,
          finalUrl: scan.finalUrl,
          pageTitle: scan.page.seo.title,
          httpStatus: scan.statusCode,
          knowledgeBaseVersion: kb.version,
          scoringVersion: kb.scoring.version,
          overallSeoScore: scores.overall.score,
          aioReadinessScore: scores.aio.score,
          coveragePct: scores.coverage.coveragePct,
          counts: { critical: report.criticalFindings.length, failed: scores.coverage.failed, warnings: scores.coverage.warning, passed: scores.coverage.passed, notVerifiable: scores.coverage.notVerifiable, notApplicable: scores.coverage.notApplicable },
          report,
          finishedAt: new Date(),
        },
      },
    );
    await setStage(id, current, 'done', 'Audit saved');
  } catch (err) {
    logger.warn({ err: (err as Error).message, auditId: String(id), stage: current }, 'audit failed');
    const e = safeMessage(err);
    await setStage(id, current, 'failed', e.message).catch(() => undefined);
    await GoogleSeoAudit.updateOne({ _id: id }, { $set: { status: 'failed', lease: null, error: e, finishedAt: new Date() } });
  }
}

const ACTIVE = ['queued', 'running'];
/** An interrupted audit is run again only while the request is fresh, and at most this many times in all. */
const RERUN_WITHIN_MS = 60 * 60_000;
export const MAX_AUDIT_ATTEMPTS = 3;

/**
 * Audits nobody is working on any more (their worker's lease expired: a stopped server, or a serverless invocation
 * that hit its time limit) are run again here, at most MAX_AUDIT_ATTEMPTS times in all and only while still fresh;
 * otherwise they are marked failed so they do not look stuck forever. Safe to call from any instance at any time:
 * each audit is claimed atomically. Pass `ids` to look only at those audits.
 */
export async function recoverInterruptedAudits(ids?: string[]): Promise<number> {
  const filter = { ...orphanFilter(ACTIVE), ...(ids ? { _id: { $in: ids.filter((i) => mongoose.isValidObjectId(i)) } } : {}) };
  const orphans = (await GoogleSeoAudit.find(filter, { _id: 1, attempts: 1, createdAt: 1 }).limit(100).lean()) as LeanDoc[];
  let n = 0;
  for (const o of orphans) {
    const fresh = Date.now() - new Date(o.createdAt).getTime() < RERUN_WITHIN_MS;
    if (fresh && (o.attempts ?? 1) < MAX_AUDIT_ATTEMPTS) {
      const c = await claim(GoogleSeoAudit, o._id, { status: { $in: ACTIVE } }, { set: { status: 'queued' }, inc: { attempts: 1 } });
      if (!c) continue;
      try {
        auditQueue.push(() => executeAudit(o._id, c.lease));
        n++;
      } catch {
        await releaseLease(GoogleSeoAudit, o._id, c.lease, true); // queue full: a later reader or tick retries
      }
      continue;
    }
    const r = await GoogleSeoAudit.updateOne(
      { _id: o._id, ...orphanFilter(ACTIVE) },
      { $set: { status: 'failed', lease: null, error: { code: 'INTERRUPTED', message: 'The server stopped while this audit was running and it could not be finished. Submit it again.' }, finishedAt: new Date() } },
    );
    n += r.modifiedCount;
  }
  return n;
}

// ---------------------------------------------------------------- reads
const toId = (id: string) => {
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Audit not found');
  return id;
};

function progressOf(stages: StageState[]): number {
  return Math.round((stages.filter((s) => s.status === 'done' || s.status === 'skipped').length / STAGES.length) * 100);
}

export function serializeAudit(doc: LeanDoc, includeReport = false) {
  return {
    id: String(doc._id),
    status: doc.status as string,
    progress: doc.status === 'completed' ? 100 : progressOf(doc.stages),
    submittedUrl: doc.submittedUrl as string,
    finalUrl: doc.finalUrl ?? null,
    pageTitle: doc.pageTitle ?? null,
    httpStatus: doc.httpStatus ?? null,
    input: doc.input,
    stages: (doc.stages as StageState[]).map((s) => ({ name: s.name, label: s.label, status: s.status, startedAt: s.startedAt ?? null, finishedAt: s.finishedAt ?? null, detail: s.detail ?? null })),
    scores: { overallSeoScore: doc.overallSeoScore ?? null, aioReadinessScore: doc.aioReadinessScore ?? null, coveragePct: doc.coveragePct ?? null },
    counts: doc.counts ?? null,
    knowledgeBaseVersion: doc.knowledgeBaseVersion ?? null,
    scoringVersion: doc.scoringVersion ?? null,
    error: doc.error ?? null,
    createdAt: doc.createdAt,
    startedAt: doc.startedAt ?? null,
    finishedAt: doc.finishedAt ?? null,
    reportUrl: doc.status === 'completed' ? `/api/v1/seo-audits/${doc._id}/report` : null,
    ...(includeReport ? { report: (doc.report as SeoAuditReport | null) ?? null } : {}),
  };
}

export async function getAudit(id: string, includeReport = false) {
  const doc = (await GoogleSeoAudit.findById(toId(id)).lean()) as LeanDoc | null;
  if (!doc) throw new NotFoundError('Audit not found');
  // someone is watching an audit whose worker is gone: take it over now rather than at the next cron tick
  if (ACTIVE.includes(doc.status) && isUnheld(doc)) void runInBackground('recover-audit', () => recoverInterruptedAudits([id]));
  return serializeAudit(doc, includeReport);
}

export async function getReport(id: string, format: 'json' | 'markdown'): Promise<{ report: SeoAuditReport; markdown?: string }> {
  const doc = (await GoogleSeoAudit.findById(toId(id)).lean()) as LeanDoc | null;
  if (!doc) throw new NotFoundError('Audit not found');
  if (doc.status !== 'completed' || !doc.report) throw new AppError(409, 'AUDIT_NOT_READY', doc.status === 'failed' ? 'This audit failed and has no report.' : 'The audit is still running; its report is not ready yet.');
  const report = doc.report as SeoAuditReport;
  return format === 'markdown' ? { report, markdown: reportToMarkdown(report) } : { report };
}

export async function listAudits(q: { page: number; limit: number; url?: string; status?: string }) {
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  if (q.url) filter.submittedUrl = { $regex: q.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const [items, total] = await Promise.all([
    GoogleSeoAudit.find(filter, { report: 0 }).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    GoogleSeoAudit.countDocuments(filter),
  ]);
  return { items: (items as LeanDoc[]).map((d) => serializeAudit(d)), page: q.page, limit: q.limit, total };
}
