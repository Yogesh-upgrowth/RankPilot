import { Queue, Worker, type Job } from 'bullmq';
import { config } from '../../../config';
import { getRedis } from '../../../shared/database';
import { logger } from '../../../shared/logger';

export const CRAWL_QUEUE = 'rankpilot-crawl';

let queue: Queue | undefined;

function getQueue(): Queue {
  if (!queue) {
    queue = new Queue(CRAWL_QUEUE, {
      connection: getRedis(),
      defaultJobOptions: { attempts: 1, removeOnComplete: { age: 86400, count: 1000 }, removeOnFail: { age: 7 * 86400 } },
    });
  }
  return queue;
}

/**
 * One BullMQ job = one crawl. The crawl engine handles per-URL retries, politeness and concurrency itself,
 * which keeps per-host rate limiting correct (a per-URL queue would need distributed rate limiting).
 * In `inline` mode (dev / no Redis) the job runs inside the API process instead.
 */
export async function enqueueCrawl(crawlJobId: string, inlineRunner: (id: string) => Promise<void>): Promise<void> {
  if (config.queueMode === 'inline') {
    setImmediate(() => {
      inlineRunner(crawlJobId).catch((err) => logger.error({ err, crawlJobId }, 'inline crawl failed'));
    });
    return;
  }
  const job = await getQueue().add('crawl', { crawlJobId }, { jobId: crawlJobId });
  logger.info({ crawlJobId, queueJobId: job.id }, 'crawl enqueued');
}

export function startCrawlWorker(runner: (id: string) => Promise<void>, concurrency = 2): Worker {
  const worker = new Worker(CRAWL_QUEUE, async (job: Job) => runner(job.data.crawlJobId), {
    connection: getRedis(),
    concurrency,
    // crawls can be long; keep the lock alive
    lockDuration: 120000,
  });
  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err.message }, 'crawl worker job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'crawl worker error'));
  return worker;
}

export async function closeQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}
