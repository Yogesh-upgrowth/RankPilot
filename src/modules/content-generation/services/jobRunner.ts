import { logger } from '../../../shared/logger';
import { ContentJob } from '../models';
import { getProvider } from '../providers/factory';
import { failBrief, failOutline, runBriefJob, runOutlineJob } from './briefService';
import { failContent, mustContent, runContentJob, runQualityCheck, runSectionJob } from './generationService';
import { createJob, dispatchJob, JobCancelledError, makeCtx, runnerRegistry, type JobCtx } from './jobs';
import { UsageTracker } from './llm';
import { failRefresh, runRefreshJob } from './refreshService';
import { failStrategy, runStrategyJob } from './strategyService';

/** Removes anything that looks like a credential before an error message is stored or returned. */
export function safeMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/\b(sk|key|pk)-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/(api[_-]?key|authorization|bearer)\s*[:=]?\s*[A-Za-z0-9._-]{8,}/gi, '$1 [redacted]')
    .slice(0, 600);
}

async function runQualityJob(ctx: JobCtx) {
  await ctx.step('quality', 'running');
  const r = await runQualityCheck(String(ctx.job.refs.contentId), { aiReview: !!ctx.job.input?.aiReview }, ctx.job.actor ?? 'api');
  ctx.tracker.usage = { ...ctx.tracker.usage, ...r.usage };
  await ctx.step('quality', 'completed', `${r.quality.status}, score ${r.quality.score}`);
  await ctx.progress(100);
}

/** Starts an asynchronous quality analysis that includes the optional AI editorial review (which costs tokens). */
export async function createQualityJob(contentId: string, opts: { aiReview: boolean }, actor = 'api') {
  const c = await mustContent(contentId);
  const provider = getProvider();
  const { job, deduplicated } = await createJob({ projectId: String(c.projectId), researchId: String(c.researchId), type: 'quality', refs: { contentId }, input: { aiReview: opts.aiReview }, actor, keyParts: [contentId, String(c.version), opts.aiReview], provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic } });
  if (!deduplicated) await dispatchJob(String(job._id));
  return { job, deduplicated };
}

async function failEntity(job: any, message: string, usage: unknown) {
  const r = job.refs ?? {};
  switch (job.type) {
    case 'strategy':
      return failStrategy(String(r.strategyId), message, usage);
    case 'brief':
      return failBrief(String(r.briefId), message, usage);
    case 'outline':
      return failOutline(String(r.briefId), message);
    case 'content':
    case 'section':
      return failContent(String(r.contentId), message, usage);
    case 'refresh':
      return failRefresh(String(r.refreshId), message, usage);
    default:
      return undefined;
  }
}

/**
 * Executes one ContentJob (called by the BullMQ worker or inline). Token usage is persisted on the job whether it
 * succeeds or fails. When a later step fails, everything earlier steps saved is kept (see per-step handling in each
 * service); the job then ends `failed` with the reason, or `completed` + `partial` when the main result exists.
 */
export async function executeContentJob(jobId: string): Promise<void> {
  const job: any = await ContentJob.findOneAndUpdate({ _id: jobId, status: 'queued' }, { $set: { status: 'active', startedAt: new Date(), progress: 1 } }, { new: true }).lean();
  if (!job) return; // already started, cancelled or finished
  const tracker = new UsageTracker();
  const ctx = makeCtx(job, tracker);
  try {
    switch (job.type) {
      case 'strategy':
        await runStrategyJob(ctx);
        break;
      case 'brief':
        await runBriefJob(ctx);
        break;
      case 'outline':
        await runOutlineJob(ctx);
        break;
      case 'content':
        await runContentJob(ctx);
        break;
      case 'section':
        await runSectionJob(ctx);
        break;
      case 'refresh':
        await runRefreshJob(ctx);
        break;
      case 'quality':
        await runQualityJob(ctx);
        break;
      default:
        throw new Error(`Unknown job type ${String(job.type)}`);
    }
    await ContentJob.updateOne({ _id: jobId }, { $set: { status: 'completed', progress: 100, finishedAt: new Date(), usage: tracker.usage, provider: tracker.provider ?? job.provider, model: tracker.model ?? job.model, synthetic: tracker.synthetic || job.synthetic, error: null } });
  } catch (err) {
    const cancelled = err instanceof JobCancelledError;
    const message = cancelled ? 'Cancelled by request' : safeMessage(err);
    if (!cancelled) logger.error({ jobId, type: job.type, err: message }, 'content job failed');
    await failEntity(job, message, tracker.usage).catch((e) => logger.error({ jobId, err: safeMessage(e) }, 'could not mark entity failed'));
    await ContentJob.updateOne({ _id: jobId }, { $set: { status: cancelled ? 'cancelled' : 'failed', error: message, finishedAt: new Date(), usage: tracker.usage, provider: tracker.provider ?? job.provider, model: tracker.model ?? job.model } });
  }
}

runnerRegistry.run = executeContentJob;
