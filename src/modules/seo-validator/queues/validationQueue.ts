import { Queue, Worker, type Job } from 'bullmq';
import { config } from '../../../config';
import { getRedis } from '../../../shared/database';
import { logger } from '../../../shared/logger';

export const VALIDATION_QUEUE = 'rankpilot-validation';

let queue: Queue | undefined;

/**
 * Only AI semantic validation uses the queue: rule-based validation is fast and runs inside the request. Shares the
 * Redis connection and QUEUE_MODE of the other modules under its own queue name. Job-level retries are off because a
 * retry would spend tokens again; the provider layer already retries transient errors.
 */
function getQueue(): Queue {
  if (!queue) {
    queue = new Queue(VALIDATION_QUEUE, {
      connection: getRedis(),
      defaultJobOptions: { attempts: 1, removeOnComplete: { age: 86400, count: 1000 }, removeOnFail: { age: 7 * 86400 } },
    });
  }
  return queue;
}

export async function enqueueValidation(jobId: string, inlineRunner: (id: string) => Promise<void>): Promise<void> {
  if (config.queueMode === 'inline') {
    setImmediate(() => {
      inlineRunner(jobId).catch((err) => logger.error({ err, jobId }, 'inline validation job failed'));
    });
    return;
  }
  const job = await getQueue().add('validation', { jobId }, { jobId });
  logger.info({ jobId, queueJobId: job.id }, 'validation job enqueued');
}

export function startValidationWorker(runner: (id: string) => Promise<void>, concurrency = 2): Worker {
  const worker = new Worker(VALIDATION_QUEUE, async (job: Job) => runner(job.data.jobId), { connection: getRedis(), concurrency, lockDuration: config.validation.jobTimeoutMs + 60000 });
  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err.message }, 'validation worker job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'validation worker error'));
  return worker;
}

export async function closeValidationQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}
