import { Queue, Worker, type Job } from 'bullmq';
import { config } from '../../../config';
import { getRedis } from '../../../shared/database';
import { logger } from '../../../shared/logger';

export const CONTENT_QUEUE = 'rankpilot-content';

let queue: Queue | undefined;

/**
 * Reuses the shared Redis connection and QUEUE_MODE from the crawl/research queues under its own queue name, so slow
 * LLM jobs never compete with crawls for worker slots. One BullMQ job = one ContentJob document; progress, steps,
 * partial results and per-request retries live in the runner. Job-level retries are off: a retry would re-spend tokens.
 */
function getQueue(): Queue {
  if (!queue) {
    queue = new Queue(CONTENT_QUEUE, {
      connection: getRedis(),
      defaultJobOptions: { attempts: 1, removeOnComplete: { age: 86400, count: 1000 }, removeOnFail: { age: 7 * 86400 } },
    });
  }
  return queue;
}

export async function enqueueContent(jobId: string, inlineRunner: (id: string) => Promise<void>): Promise<void> {
  if (config.queueMode === 'inline') {
    setImmediate(() => {
      inlineRunner(jobId).catch((err) => logger.error({ err, jobId }, 'inline content job failed'));
    });
    return;
  }
  const job = await getQueue().add('content', { jobId }, { jobId });
  logger.info({ jobId, queueJobId: job.id }, 'content job enqueued');
}

/** Best-effort removal of a job that has not started yet (cancellation). */
export async function removeQueuedContent(jobId: string): Promise<void> {
  if (config.queueMode === 'inline') return;
  const j = await getQueue().getJob(jobId);
  if (j && (await j.isWaiting())) await j.remove();
}

export function startContentWorker(runner: (id: string) => Promise<void>, concurrency = 2): Worker {
  const worker = new Worker(CONTENT_QUEUE, async (job: Job) => runner(job.data.jobId), { connection: getRedis(), concurrency, lockDuration: 600000 });
  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err.message }, 'content worker job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'content worker error'));
  return worker;
}

export async function closeContentQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}
