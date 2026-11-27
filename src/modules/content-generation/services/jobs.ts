import { config } from '../../../config';
import { AppError, NotFoundError, ServiceUnavailableError } from '../../../shared/errors';
import { ContentJob } from '../models';
import { enqueueContent, removeQueuedContent } from '../queues/contentQueue';
import type { JobStatus, JobStep, JobType, TokenUsage } from '../types';
import { hash } from '../utils/text';
import { oid } from './context';
import type { UsageTracker } from './llm';

/** Set by jobRunner on import; avoids a cycle between the services that start jobs and the runner that executes them. */
export const runnerRegistry: { run?: (jobId: string) => Promise<void> } = {};

export class GenerationLimitError extends AppError {
  constructor(message: string) {
    super(429, 'GENERATION_LIMIT', message);
  }
}

export class JobCancelledError extends Error {
  constructor() {
    super('Job cancelled');
    this.name = 'JobCancelledError';
  }
}

export const ser = {
  job: (j: any) => ({
    jobId: String(j._id),
    projectId: String(j.projectId),
    researchId: j.researchId ? String(j.researchId) : null,
    type: j.type as JobType,
    status: j.status as JobStatus,
    progress: j.progress,
    partial: j.partial,
    steps: j.steps as JobStep[],
    refs: j.refs ?? {},
    usage: j.usage as TokenUsage,
    estimate: j.estimate ?? null,
    provider: j.provider,
    model: j.model,
    synthetic: !!j.synthetic,
    error: j.error,
    queuedAt: j.queuedAt,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
  }),
};

/** Per-project guard rails: daily job cap, optional token ceiling and optional USD budget. 0/unset = unlimited. */
export async function assertWithinLimits(projectId: string) {
  const c = config.content;
  const since = new Date(Date.now() - 86400_000);
  if (c.maxJobsPerProjectPerDay > 0) {
    const n = await ContentJob.countDocuments({ projectId: oid(projectId), queuedAt: { $gte: since } });
    if (n >= c.maxJobsPerProjectPerDay) throw new GenerationLimitError(`This project reached its limit of ${c.maxJobsPerProjectPerDay} generation jobs per 24 hours (CONTENT_MAX_JOBS_PER_PROJECT_PER_DAY)`);
  }
  if (c.projectTokenLimit > 0 || c.projectBudgetUsd !== undefined) {
    const [sum]: any[] = await ContentJob.aggregate([
      { $match: { projectId: oid(projectId) } },
      { $group: { _id: null, tokens: { $sum: { $add: ['$usage.inputTokens', '$usage.outputTokens'] } }, cost: { $sum: { $ifNull: ['$usage.estimatedCostUsd', 0] } } } },
    ]);
    if (c.projectTokenLimit > 0 && (sum?.tokens ?? 0) >= c.projectTokenLimit) throw new GenerationLimitError(`This project used its token limit of ${c.projectTokenLimit} (CONTENT_PROJECT_TOKEN_LIMIT)`);
    if (c.projectBudgetUsd !== undefined && (sum?.cost ?? 0) >= c.projectBudgetUsd) throw new GenerationLimitError(`This project reached its budget of $${c.projectBudgetUsd} (CONTENT_PROJECT_BUDGET_USD)`);
  }
}

export interface CreateJobArgs {
  projectId: string;
  researchId?: string | null;
  type: JobType;
  input?: Record<string, unknown>;
  refs?: Record<string, unknown>;
  actor?: string;
  /** Everything that makes two requests "the same work"; used to prevent duplicate in-flight generation. */
  keyParts: unknown[];
  estimate?: unknown;
  provider?: { name: string; model: string | null; synthetic: boolean };
}

/** Creates a queued job unless an identical one is already queued/active (then that job is returned). */
export async function createJob(a: CreateJobArgs): Promise<{ job: any; deduplicated: boolean }> {
  const paramsHash = hash(a.type, a.projectId, ...a.keyParts);
  const existing: any = await ContentJob.findOne({ paramsHash, status: { $in: ['queued', 'active'] } }).lean();
  if (existing) return { job: existing, deduplicated: true };
  await assertWithinLimits(a.projectId);
  const job = await ContentJob.create({
    projectId: oid(a.projectId),
    researchId: a.researchId ? oid(a.researchId) : null,
    type: a.type,
    input: a.input ?? {},
    refs: a.refs ?? {},
    actor: a.actor ?? 'api',
    estimate: a.estimate ?? null,
    provider: a.provider?.name ?? null,
    model: a.provider?.model ?? null,
    synthetic: a.provider?.synthetic ?? false,
    paramsHash,
  });
  return { job: job.toObject(), deduplicated: false };
}

export async function dispatchJob(jobId: string): Promise<void> {
  const run = runnerRegistry.run;
  if (!run) throw new ServiceUnavailableError('Content job runner is not registered');
  try {
    await enqueueContent(jobId, run);
  } catch (err) {
    await ContentJob.findByIdAndUpdate(jobId, { status: 'failed', error: `Could not enqueue: ${(err as Error).message}`, finishedAt: new Date() });
    throw new ServiceUnavailableError('Queue unavailable (is Redis running? Set QUEUE_MODE=inline for local runs)');
  }
}

export async function getJob(jobId: string, projectId?: string) {
  const j: any = await ContentJob.findOne({ _id: jobId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!j) throw new NotFoundError('Content job');
  return ser.job(j);
}

export async function cancelJob(jobId: string) {
  const j: any = await ContentJob.findById(jobId).lean();
  if (!j) throw new NotFoundError('Content job');
  if (['completed', 'failed', 'cancelled'].includes(j.status)) return ser.job(j);
  await ContentJob.updateOne({ _id: jobId }, { $set: { cancelRequested: true } });
  if (j.status === 'queued') {
    await removeQueuedContent(jobId).catch(() => undefined);
    // A queued job has not started, so it can be closed immediately; the runner also skips non-queued jobs.
    await ContentJob.updateOne({ _id: jobId, status: 'queued' }, { $set: { status: 'cancelled', finishedAt: new Date(), error: 'Cancelled before it started' } });
  }
  return ser.job((await ContentJob.findById(jobId).lean()) as any);
}

// ---------------------------------------------------------------- execution context handed to each job type
export interface JobCtx {
  job: any;
  tracker: UsageTracker;
  progress(n: number): Promise<void>;
  step(name: string, status: JobStep['status'], detail?: string | null, error?: string | null): Promise<void>;
  checkCancel(): Promise<void>;
  setRefs(refs: Record<string, unknown>): Promise<void>;
  markPartial(): Promise<void>;
}

export function makeCtx(job: any, tracker: UsageTracker): JobCtx {
  const id = job._id;
  return {
    job,
    tracker,
    async progress(n) {
      await ContentJob.updateOne({ _id: id }, { $set: { progress: Math.max(0, Math.min(100, Math.round(n))) } });
    },
    async step(name, status, detail = null, error = null) {
      const upd = await ContentJob.updateOne({ _id: id, 'steps.name': name }, { $set: { 'steps.$.status': status, 'steps.$.detail': detail, 'steps.$.error': error } });
      if (upd.matchedCount === 0) await ContentJob.updateOne({ _id: id }, { $push: { steps: { name, status, detail, error } } });
    },
    async checkCancel() {
      const j: any = await ContentJob.findById(id).select('cancelRequested').lean();
      if (j?.cancelRequested) throw new JobCancelledError();
    },
    async setRefs(refs) {
      const $set: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(refs)) $set[`refs.${k}`] = v;
      await ContentJob.updateOne({ _id: id }, { $set });
    },
    async markPartial() {
      await ContentJob.updateOne({ _id: id }, { $set: { partial: true } });
    },
  };
}
