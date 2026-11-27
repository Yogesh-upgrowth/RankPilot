import { Queue, Worker, type Job } from 'bullmq';
import { config } from '../../../config';
import { getRedis } from '../../../shared/database';
import { logger } from '../../../shared/logger';

export const RESEARCH_QUEUE = 'rankpilot-research';

let queue: Queue | undefined;

/**
 * Same pattern and Redis connection as the crawl queue (shared `getRedis`, shared `QUEUE_MODE`), under its own queue
 * name so research jobs (slow, provider rate-limited) never compete with crawl jobs for worker slots.
 * One job = one research run; steps, partial results and retries-per-request happen inside the runner.
 */
function getQueue(): Queue {
  if (!queue) {
    queue = new Queue(RESEARCH_QUEUE, {
      connection: getRedis(),
      defaultJobOptions: { attempts: 1, removeOnComplete: { age: 86400, count: 1000 }, removeOnFail: { age: 7 * 86400 } },
    });
  }
  return queue;
}

export async function enqueueResearch(jobId: string, inlineRunner: (id: string) => Promise<void>): Promise<void> {
  if (config.queueMode === 'inline') {
    setImmediate(() => {
      inlineRunner(jobId).catch((err) => logger.error({ err, jobId }, 'inline research failed'));
    });
    return;
  }
  const job = await getQueue().add('research', { jobId }, { jobId });
  logger.info({ jobId, queueJobId: job.id }, 'research enqueued');
}

export function startResearchWorker(runner: (id: string) => Promise<void>, concurrency = 2): Worker {
  const worker = new Worker(RESEARCH_QUEUE, async (job: Job) => runner(job.data.jobId), { connection: getRedis(), concurrency, lockDuration: 300000 });
  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err.message }, 'research worker job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'research worker error'));
  return worker;
}

export async function closeResearchQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}
