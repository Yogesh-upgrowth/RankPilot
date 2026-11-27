import mongoose from 'mongoose';
import { config } from '../../../config';
import { AppError, NotFoundError, ServiceUnavailableError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { GeneratedContent } from '../../content-generation/models';
import { mustContent } from '../../content-generation/services/generationService';
import { safeMessage } from '../../content-generation/services/jobRunner';
import { deepSanitize, hash } from '../../content-generation/utils/text';
import { applySemantic } from '../analyzers/ai';
import { SeoValidation, ValidationAuditLog, ValidationJob } from '../models';
import { getValidatorProvider, runSemanticReview, validatorProviderName } from '../providers/semantic';
import { VALIDATION_ENGINE_VERSION, VALIDATION_SCHEMA_VERSION, type Category, type ResolvedRule, type Severity, type ValidationIssue, type ValidationResultContract } from '../types';
import { enqueueValidation } from '../queues/validationQueue';
import { Collector } from '../utils/collector';
import { parseDoc } from '../utils/doc';
import { finalize, runDeterministic, type Finalized } from './engine';
import { buildInput, contextStamp, resolveVersion, type InputRequest } from './inputs';
import { categoryWeights, loadRules, rulesFingerprint } from './rulesService';

const oid = (s: string) => new mongoose.Types.ObjectId(s);

export class ValidationLimitError extends AppError {
  constructor(message: string) {
    super(429, 'VALIDATION_LIMIT', message);
  }
}

export interface RunRequest {
  contentId: string;
  projectId?: string;
  version?: number;
  versionId?: string;
  options?: { aiSemantic?: boolean; linkCheck?: boolean; checkExternalLinks?: boolean };
  force?: boolean;
  actor?: string;
  mode?: 'run' | 'revalidate';
}

export const runnerRegistry: { run?: (jobId: string) => Promise<void> } = {};

// ---------------------------------------------------------------- audit log
export async function audit(action: string, data: { projectId?: string | null; contentId?: string | null; validationId?: string | null; actor?: string; details?: Record<string, unknown> }) {
  try {
    await ValidationAuditLog.create({ action, projectId: data.projectId ? oid(data.projectId) : null, contentId: data.contentId ? oid(data.contentId) : null, validationId: data.validationId ? oid(data.validationId) : null, actor: data.actor ?? 'api', details: data.details ?? {} });
  } catch (err) {
    logger.warn({ err: (err as Error).message, action }, 'validation audit log write failed');
  }
}

// ---------------------------------------------------------------- serialisation
const emptyUsage = () => ({ inputTokens: 0, outputTokens: 0, calls: 0, cacheHits: 0, estimatedCostUsd: 0 });

export function toContract(v: any, currentVersion: number | null): ValidationResultContract {
  const stale = currentVersion !== null && currentVersion !== v.contentVersion;
  const blocking: string[] = [...(v.blockingReasons ?? [])];
  let ready = !!v.readyForNextStage && v.validationStatus === 'completed';
  if (v.validationStatus !== 'completed' && !blocking.some((b) => b.includes('not complete'))) blocking.push(`Validation is ${v.validationStatus === 'partial' ? 'partial (the optional AI review failed; re-run it)' : 'not complete'}`);
  if (stale) {
    ready = false;
    blocking.push(`Content changed after this validation (validated v${v.contentVersion}, current v${currentVersion}); validate the current version`);
  }
  return {
    schemaVersion: VALIDATION_SCHEMA_VERSION,
    contentId: String(v.contentId),
    contentVersionId: v.contentVersionId ? String(v.contentVersionId) : null,
    contentVersion: v.contentVersion,
    validationId: String(v._id),
    projectId: String(v.projectId),
    status: (v.rating ?? 'poor') as ValidationResultContract['status'],
    overallScore: v.overallScore ?? null,
    criticalIssues: v.criticalIssueCount ?? 0,
    highIssues: v.highIssueCount ?? 0,
    mediumIssues: v.mediumIssueCount ?? 0,
    lowIssues: v.lowIssueCount ?? 0,
    readyForNextStage: ready,
    blockingReasons: blocking,
    humanApprovalRequired: true,
    contentStatusAtValidation: v.contentStatusAtValidation ?? 'unknown',
    stale,
    checkCoverage: { evaluated: v.checkCoverage?.evaluated ?? 0, total: v.checkCoverage?.total ?? 0, ratio: v.checkCoverage?.ratio ?? 0 },
    recommendations: v.recommendations ?? [],
    validatedAt: (v.validatedAt ?? v.createdAt ?? new Date()).toISOString?.() ?? String(v.validatedAt),
  };
}

const currentVersionOf = async (contentId: any): Promise<number | null> => {
  const c: any = await GeneratedContent.findById(contentId).select('version').lean();
  return c ? c.version : null;
};

export async function serValidation(v: any) {
  const cur = await currentVersionOf(v.contentId);
  return {
    validationId: String(v._id),
    projectId: String(v.projectId),
    contentId: String(v.contentId),
    contentVersion: v.contentVersion,
    contentVersionId: v.contentVersionId ? String(v.contentVersionId) : null,
    snapshotHash: v.snapshotHash,
    researchId: v.researchId ? String(v.researchId) : null,
    briefId: v.briefId ? String(v.briefId) : null,
    validationStatus: v.validationStatus,
    aiStatus: v.aiStatus,
    rating: v.rating,
    overallScore: v.overallScore,
    readyForNextStage: toContract(v, cur).readyForNextStage,
    blockingReasons: toContract(v, cur).blockingReasons,
    stale: cur !== null && cur !== v.contentVersion,
    currentContentVersion: cur,
    categoryScores: v.categoryScores,
    checkCoverage: v.checkCoverage,
    counts: { critical: v.criticalIssueCount, high: v.highIssueCount, medium: v.mediumIssueCount, low: v.lowIssueCount },
    issues: v.issues,
    recommendations: v.recommendations,
    intent: v.intent,
    briefCompliance: v.briefCompliance,
    claims: v.claims,
    linkChecks: v.linkChecks,
    keywordPlacement: v.keywordPlacement,
    checks: v.checks,
    ai: v.ai,
    providerMetadata: v.providerMetadata,
    usage: v.usage,
    dataNotes: v.dataNotes,
    options: v.options,
    methodology: { engineVersion: v.engineVersion, schemaVersion: v.schemaVersion, note: 'The score is a RankPilot quality heuristic from explainable checks. It is not a Google ranking score and does not predict rankings.', rulesFingerprint: v.rulesFingerprint },
    error: v.error,
    actor: v.actor,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    validatedAt: v.validatedAt,
  };
}

export async function serSummary(v: any) {
  const cur = await currentVersionOf(v.contentId);
  const contract = toContract(v, cur);
  return {
    validationId: String(v._id),
    contentId: String(v.contentId),
    contentVersion: v.contentVersion,
    stale: contract.stale,
    validationStatus: v.validationStatus,
    aiStatus: v.aiStatus,
    rating: v.rating,
    overallScore: v.overallScore,
    readyForNextStage: contract.readyForNextStage,
    blockingReasons: contract.blockingReasons,
    counts: { critical: v.criticalIssueCount, high: v.highIssueCount, medium: v.mediumIssueCount, low: v.lowIssueCount },
    categoryScores: (v.categoryScores ?? []).map((c: any) => ({ category: c.category, score: c.score, effectiveWeight: c.effectiveWeight, coverage: c.coverage })),
    checkCoverage: { evaluated: v.checkCoverage?.evaluated ?? 0, total: v.checkCoverage?.total ?? 0, ratio: v.checkCoverage?.ratio ?? 0, skipped: v.checkCoverage?.skipped ?? 0 },
    topIssues: (v.issues ?? []).slice(0, 5).map((i: ValidationIssue) => ({ issueId: i.issueId, severity: i.severity, category: i.category, title: i.title, requiresHumanReview: i.requiresHumanReview })),
    humanReviewItems: (v.issues ?? []).filter((i: ValidationIssue) => i.requiresHumanReview).length,
    ai: v.ai ? { provider: v.ai.provider, model: v.ai.model, synthetic: v.ai.synthetic } : null,
    estimatedAiCostUsd: v.usage?.estimatedCostUsd ?? null,
    validatedAt: v.validatedAt,
    contract,
  };
}

// ---------------------------------------------------------------- persistence of a finalized report
function reportFields(f: Finalized, extras: { intent?: unknown; briefRequirements?: any[]; claims?: unknown[]; linkChecks?: unknown[]; keywordPlacement?: unknown }, checks: unknown[]) {
  const reqs = extras.briefRequirements ?? [];
  const status = (s: string) => reqs.filter((r) => r.status === s);
  return {
    rating: f.rating,
    overallScore: f.overallScore,
    categoryScores: f.categoryScores,
    checkCoverage: f.checkCoverage,
    checks,
    criticalIssueCount: f.counts.critical,
    highIssueCount: f.counts.high,
    mediumIssueCount: f.counts.medium,
    lowIssueCount: f.counts.low,
    // Report text quotes the content and scraped pages, so any markup in it is stripped before it is stored or rendered.
    issues: deepSanitize(f.issues),
    recommendations: deepSanitize(f.recommendations),
    readyForNextStage: f.readyForNextStage,
    blockingReasons: f.blockingReasons,
    intent: deepSanitize(extras.intent ?? null),
    briefCompliance: reqs.length ? deepSanitize({ summary: { covered: status('covered').length, partial: status('partial').length, missing: status('missing').length, total: reqs.length }, covered: status('covered'), partial: status('partial'), missing: status('missing') }) : null,
    claims: deepSanitize(extras.claims ?? []),
    linkChecks: deepSanitize(extras.linkChecks ?? []),
    keywordPlacement: extras.keywordPlacement ?? null,
  };
}

// ---------------------------------------------------------------- AI limits
export async function assertAiWithinLimits(projectId: string) {
  const c = config.validation;
  if (c.maxAiRunsPerProjectPerDay > 0) {
    const n = await ValidationJob.countDocuments({ projectId: oid(projectId), queuedAt: { $gte: new Date(Date.now() - 86400_000) } });
    if (n >= c.maxAiRunsPerProjectPerDay) throw new ValidationLimitError(`This project reached its limit of ${c.maxAiRunsPerProjectPerDay} AI validation runs per 24 hours (VALIDATION_MAX_AI_RUNS_PER_PROJECT_PER_DAY)`);
  }
  if (c.projectTokenLimit > 0 || c.projectBudgetUsd !== undefined) {
    const [sum]: any[] = await SeoValidation.aggregate([{ $match: { projectId: oid(projectId) } }, { $group: { _id: null, tokens: { $sum: { $add: ['$usage.inputTokens', '$usage.outputTokens'] } }, cost: { $sum: { $ifNull: ['$usage.estimatedCostUsd', 0] } } } }]);
    if (c.projectTokenLimit > 0 && (sum?.tokens ?? 0) >= c.projectTokenLimit) throw new ValidationLimitError(`This project used its AI validation token limit of ${c.projectTokenLimit} (VALIDATION_PROJECT_TOKEN_LIMIT)`);
    if (c.projectBudgetUsd !== undefined && (sum?.cost ?? 0) >= c.projectBudgetUsd) throw new ValidationLimitError(`This project reached its AI validation budget of $${c.projectBudgetUsd} (VALIDATION_PROJECT_BUDGET_USD)`);
  }
}

// ---------------------------------------------------------------- run
export interface RunOutcome {
  validation: any;
  deduplicated: boolean;
  /** Present when the AI step was queued. */
  job: any | null;
}

/**
 * Validates one content version. Rule-based checks run inside the request and are stored immediately; the optional AI
 * semantic review is queued as a job that adds to the stored report. Nothing here edits, approves or publishes content.
 */
export async function runValidation(req: RunRequest): Promise<RunOutcome> {
  const actor = req.actor ?? 'api';
  const content = await mustContent(req.contentId, req.projectId);
  const projectId = String(content.projectId);
  const options = { aiSemantic: !!req.options?.aiSemantic, linkCheck: !!req.options?.linkCheck, checkExternalLinks: !!req.options?.checkExternalLinks };
  const version = await resolveVersion(content, { version: req.version, versionId: req.versionId });
  const rules = await loadRules(projectId);
  const weights = categoryWeights();
  const fingerprint = rulesFingerprint(rules, weights);
  const stamp = await contextStamp(content);
  const paramsHash = hash('seo-validation', VALIDATION_ENGINE_VERSION, req.contentId, version.version, version.snapshotHash, fingerprint, stamp, options, options.aiSemantic ? validatorProviderName() : null);

  if (!req.force) {
    const existing: any = await SeoValidation.findOne({ paramsHash, validationStatus: { $in: ['completed', 'queued', 'running'] } }).sort({ createdAt: -1 }).lean();
    if (existing) {
      const job: any = existing.aiStatus === 'pending' ? await ValidationJob.findOne({ validationId: existing._id, status: { $in: ['queued', 'active'] } }).lean() : null;
      await audit('deduplicated', { projectId, contentId: req.contentId, validationId: String(existing._id), actor, details: { version: version.version } });
      return { validation: existing, deduplicated: true, job };
    }
  }
  if (options.aiSemantic) await assertAiWithinLimits(projectId);

  const input = await buildInput({ contentId: req.contentId, projectId: req.projectId, options } as InputRequest, content, version);
  const ruleSet = new Map(rules.map((r: ResolvedRule) => [r.ruleId, r]));
  const { collector } = await runDeterministic(input, ruleSet);
  const fin = finalize(collector.checks, collector.issues, weights);
  if (options.aiSemantic) {
    fin.readyForNextStage = false;
    fin.blockingReasons.push('AI semantic review has not completed yet');
  }
  const now = new Date();
  const doc = await SeoValidation.create({
    projectId: oid(projectId),
    contentId: oid(req.contentId),
    contentVersion: version.version,
    contentVersionId: version.versionId ? oid(version.versionId) : null,
    snapshotHash: version.snapshotHash,
    researchId: content.researchId,
    briefId: content.briefId,
    contentStatusAtValidation: content.status,
    validationStatus: options.aiSemantic ? 'queued' : 'completed',
    aiStatus: options.aiSemantic ? 'pending' : 'not_requested',
    ...reportFields(fin, collector.extras, collector.checks),
    dataNotes: input.dataNotes,
    options,
    rulesFingerprint: fingerprint,
    usage: emptyUsage(),
    paramsHash,
    engineVersion: VALIDATION_ENGINE_VERSION,
    schemaVersion: VALIDATION_SCHEMA_VERSION,
    actor,
    createdAt: now,
    updatedAt: now,
    validatedAt: options.aiSemantic ? null : now,
  });
  const created: any = doc.toObject();
  await audit(req.mode === 'revalidate' ? 'revalidate' : 'run', { projectId, contentId: req.contentId, validationId: String(created._id), actor, details: { version: version.version, options, score: fin.overallScore, rating: fin.rating, critical: fin.counts.critical } });

  if (!options.aiSemantic) return { validation: created, deduplicated: false, job: null };

  // ---- optional AI semantic step as a job
  const provider = getValidatorProvider();
  const job: any = (
    await ValidationJob.create({ projectId: oid(projectId), contentId: oid(req.contentId), validationId: created._id, type: req.mode === 'revalidate' ? 'revalidation' : 'validation', provider: provider.name, model: provider.model, synthetic: provider.synthetic, paramsHash, actor })
  ).toObject();
  try {
    const run = runnerRegistry.run;
    if (!run) throw new ServiceUnavailableError('Validation job runner is not registered');
    await enqueueValidation(String(job._id), run);
  } catch (err) {
    const msg = `Could not enqueue the AI step: ${safeMessage(err)}`;
    await ValidationJob.updateOne({ _id: job._id }, { $set: { status: 'failed', error: msg, finishedAt: new Date() } });
    await SeoValidation.updateOne({ _id: created._id }, { $set: { validationStatus: 'partial', aiStatus: 'failed', error: msg, validatedAt: new Date(), updatedAt: new Date() } });
    throw new ServiceUnavailableError('Queue unavailable (is Redis running? Set QUEUE_MODE=inline for local runs). The rule-based report was saved as partial.');
  }
  return { validation: created, deduplicated: false, job };
}

// ---------------------------------------------------------------- AI job execution
const withTimeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });

export async function executeValidationJob(jobId: string): Promise<void> {
  const job: any = await ValidationJob.findOneAndUpdate({ _id: jobId, status: 'queued' }, { $set: { status: 'active', startedAt: new Date(), progress: 5 } }, { new: true }).lean();
  if (!job) return;
  const step = (name: string, status: string, detail: string | null = null) => ValidationJob.updateOne({ _id: jobId }, { $push: { steps: { name, status, detail, error: status === 'failed' ? detail : null } } });
  try {
    const v: any = await SeoValidation.findById(job.validationId).lean();
    if (!v) throw new NotFoundError('Validation');
    if (v.aiStatus !== 'pending') {
      await ValidationJob.updateOne({ _id: jobId }, { $set: { status: 'completed', progress: 100, finishedAt: new Date() } });
      return;
    }
    await ValidationJob.updateOne({ _id: jobId }, { $set: { status: 'active' } });
    const content = await mustContent(String(v.contentId));
    const version = await resolveVersion(content, { versionId: v.contentVersionId ? String(v.contentVersionId) : undefined, version: v.contentVersion });
    if (version.snapshotHash !== v.snapshotHash) throw new AppError(409, 'VERSION_MISMATCH', 'The stored content version no longer matches the validated snapshot');
    await step('inputs', 'completed');
    const input = await buildInput({ contentId: String(v.contentId), projectId: String(v.projectId), options: v.options }, content, version);
    const doc = parseDoc(input);
    await ValidationJob.updateOne({ _id: jobId }, { $set: { progress: 30 } });

    await step('semantic_review', 'running');
    const run = await withTimeout(
      runSemanticReview({ input, doc, deterministic: { score: v.overallScore, topIssues: (v.issues ?? []).map((i: ValidationIssue) => `${i.severity}: ${i.title}`), intentMatchScore: v.intent?.matchScore ?? null } }),
      config.validation.jobTimeoutMs,
      'AI semantic review',
    );
    await step('semantic_review', 'completed', `${run.result.provider}/${run.result.model}`);
    await ValidationJob.updateOne({ _id: jobId }, { $set: { progress: 80, usage: run.usage } });

    const rules = new Map((await loadRules(String(v.projectId))).map((r) => [r.ruleId, r]));
    const col = new Collector(rules);
    col.extras.intent = v.intent ?? undefined;
    applySemantic(run.output, run.result, col);
    const checks = [...(v.checks ?? []).filter((c: any) => !String(c.ruleId).startsWith('ai.')), ...col.checks];
    const issues = [...(v.issues ?? []).filter((i: ValidationIssue) => i.source !== 'ai'), ...col.issues];
    const fin = finalize(checks, issues, categoryWeights());
    const reqs = v.briefCompliance;
    const fields = reportFields(fin, { intent: col.extras.intent, claims: v.claims, linkChecks: v.linkChecks, keywordPlacement: v.keywordPlacement }, checks);
    fields.briefCompliance = reqs ?? null; // the AI step does not change brief matching
    await SeoValidation.updateOne({ _id: v._id }, { $set: { ...fields, validationStatus: 'completed', aiStatus: 'completed', ai: run.result, providerMetadata: { provider: run.result.provider, model: run.result.model, synthetic: run.result.synthetic, usage: run.usage }, usage: run.usage, error: null, validatedAt: new Date(), updatedAt: new Date() } });
    await ValidationJob.updateOne({ _id: jobId }, { $set: { status: 'completed', progress: 100, finishedAt: new Date(), usage: run.usage, provider: run.result.provider, model: run.result.model, synthetic: run.result.synthetic, error: null } });
    await audit('ai_completed', { projectId: String(v.projectId), contentId: String(v.contentId), validationId: String(v._id), actor: job.actor, details: { provider: run.result.provider, model: run.result.model, usage: run.usage } });
  } catch (err) {
    const message = safeMessage(err);
    logger.error({ jobId, err: message }, 'validation AI step failed');
    // Keep the rule-based report: it is complete and useful on its own.
    const v: any = await SeoValidation.findById(job.validationId).lean();
    if (v) {
      const blocking = [...new Set([...(v.blockingReasons ?? []).filter((b: string) => !b.includes('has not completed')), 'The optional AI semantic review failed; re-run it for a complete report'])];
      await SeoValidation.updateOne({ _id: v._id }, { $set: { validationStatus: 'partial', aiStatus: 'failed', error: message, readyForNextStage: false, blockingReasons: blocking, validatedAt: new Date(), updatedAt: new Date() } });
      await audit('ai_failed', { projectId: String(v.projectId), contentId: String(v.contentId), validationId: String(v._id), actor: job.actor, details: { error: message } });
    }
    await ValidationJob.updateOne({ _id: jobId }, { $set: { status: 'failed', partial: true, error: message, finishedAt: new Date() } });
  }
}
runnerRegistry.run = executeValidationJob;

// ---------------------------------------------------------------- reads
export async function mustValidation(validationId: string, projectId?: string) {
  const v: any = await SeoValidation.findOne({ _id: validationId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!v) throw new NotFoundError('Validation');
  return v;
}

export async function getValidation(validationId: string, projectId?: string) {
  return serValidation(await mustValidation(validationId, projectId));
}

export async function listForContent(contentId: string, opts: { projectId?: string; version?: number; page: number; limit: number }) {
  await mustContent(contentId, opts.projectId);
  const filter: Record<string, unknown> = { contentId: oid(contentId), ...(opts.version !== undefined ? { contentVersion: opts.version } : {}) };
  const [rows, total] = await Promise.all([SeoValidation.find(filter).sort({ createdAt: -1 }).skip((opts.page - 1) * opts.limit).limit(opts.limit).select('-checks -issues -claims -linkChecks -recommendations').lean(), SeoValidation.countDocuments(filter)]);
  const cur = await currentVersionOf(oid(contentId));
  return {
    items: (rows as any[]).map((v) => ({ validationId: String(v._id), contentVersion: v.contentVersion, contentVersionId: v.contentVersionId ? String(v.contentVersionId) : null, validationStatus: v.validationStatus, aiStatus: v.aiStatus, rating: v.rating, overallScore: v.overallScore, counts: { critical: v.criticalIssueCount, high: v.highIssueCount, medium: v.mediumIssueCount, low: v.lowIssueCount }, readyForNextStage: toContract(v, cur).readyForNextStage, stale: cur !== null && cur !== v.contentVersion, options: v.options, createdAt: v.createdAt, validatedAt: v.validatedAt })),
    total,
    page: opts.page,
    limit: opts.limit,
    currentContentVersion: cur,
  };
}

export async function latestForContent(contentId: string, opts: { projectId?: string; version?: number }) {
  await mustContent(contentId, opts.projectId);
  const filter: Record<string, unknown> = { contentId: oid(contentId), validationStatus: { $in: ['completed', 'partial', 'queued', 'running'] }, ...(opts.version !== undefined ? { contentVersion: opts.version } : {}) };
  const v: any = await SeoValidation.findOne(filter).sort({ createdAt: -1 }).lean();
  if (!v) throw new AppError(404, 'NO_VALIDATION', 'This content has not been validated yet');
  return serValidation(v);
}

export async function listIssues(validationId: string, opts: { projectId?: string; severity?: Severity[]; category?: Category[]; requiresHumanReview?: boolean; source?: 'rule' | 'ai'; page: number; limit: number }) {
  const v = await mustValidation(validationId, opts.projectId);
  let items: ValidationIssue[] = v.issues ?? [];
  if (opts.severity?.length) items = items.filter((i) => opts.severity?.includes(i.severity));
  if (opts.category?.length) items = items.filter((i) => opts.category?.includes(i.category));
  if (opts.requiresHumanReview !== undefined) items = items.filter((i) => i.requiresHumanReview === opts.requiresHumanReview);
  if (opts.source) items = items.filter((i) => i.source === opts.source);
  const total = items.length;
  const start = (opts.page - 1) * opts.limit;
  return { validationId: String(v._id), items: items.slice(start, start + opts.limit), total, page: opts.page, limit: opts.limit, counts: { critical: v.criticalIssueCount, high: v.highIssueCount, medium: v.mediumIssueCount, low: v.lowIssueCount } };
}

export async function getSummary(validationId: string, projectId?: string) {
  return serSummary(await mustValidation(validationId, projectId));
}

export async function getContract(validationId: string, projectId?: string) {
  const v = await mustValidation(validationId, projectId);
  if (!['completed', 'partial'].includes(v.validationStatus)) throw new AppError(409, 'VALIDATION_NOT_READY', `Validation is ${v.validationStatus}; the result contract is available once it finishes`);
  return toContract(v, await currentVersionOf(v.contentId));
}

export async function getJob(jobId: string, projectId?: string) {
  const j: any = await ValidationJob.findOne({ _id: jobId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!j) throw new NotFoundError('Validation job');
  return { jobId: String(j._id), validationId: String(j.validationId), contentId: String(j.contentId), projectId: String(j.projectId), type: j.type, status: j.status, progress: j.progress, partial: j.partial, steps: j.steps, usage: j.usage, provider: j.provider, model: j.model, synthetic: j.synthetic, error: j.error, queuedAt: j.queuedAt, startedAt: j.startedAt, finishedAt: j.finishedAt };
}

/** Runs the checks again on the content's current version, always as a fresh report (never deduplicated). Options default to those of the latest report. */
export async function revalidateContent(contentId: string, req: { projectId?: string; options?: RunRequest['options']; actor?: string }) {
  await mustContent(contentId, req.projectId);
  const last: any = await SeoValidation.findOne({ contentId: oid(contentId) }).sort({ createdAt: -1 }).select('options').lean();
  const options = req.options ?? last?.options ?? {};
  return runValidation({ contentId, projectId: req.projectId, options, force: true, actor: req.actor, mode: 'revalidate' });
}
