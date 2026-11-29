import { createApp } from './app';
import { config } from './config';
import { closeRedis, connectMongo, disconnectMongo } from './shared/database';
import { logger } from './shared/logger';
import { closeQueue, startCrawlWorker } from './modules/scraper/queues/crawlQueue';
import { executeCrawlJob } from './modules/scraper/services/crawlService';
import { closeContentQueue, startContentWorker } from './modules/content-generation/queues/contentQueue';
import { executeContentJob } from './modules/content-generation/services/jobRunner';
import { closeValidationQueue, startValidationWorker } from './modules/seo-validator/queues/validationQueue';
import { executeValidationJob } from './modules/seo-validator/services/validationService';
import { closeResearchQueue, startResearchWorker } from './modules/seo-research/queues/researchQueue';
import { executeResearchJob } from './modules/seo-research/services/researchRunner';
import { runTick } from './modules/system/services/tick';
import { services } from './modules/scraper/services/container';

/** On a long-running server the housekeeping tick (recovery, loop schedule) runs here, so no external cron is needed. */
const TICK_EVERY_MS = 60_000;

async function main() {
  await connectMongo();
  // work left by a stopped server is continued (or marked interrupted) once its lease has expired
  const boot = await runTick('boot');
  if (Object.values(boot.recovered).some(Boolean)) logger.warn({ recovered: boot.recovered }, 'recovered work left by a previous run');
  const ticker = setInterval(() => void runTick('interval').catch((err) => logger.warn({ err: (err as Error).message }, 'tick failed')), TICK_EVERY_MS);
  ticker.unref();
  const app = createApp();

  // The worker runs in-process here for convenience; split it into its own process for production scale.
  const worker = config.queueMode === 'bullmq' ? startCrawlWorker(executeCrawlJob) : undefined;
  const researchWorker = config.queueMode === 'bullmq' ? startResearchWorker((id) => executeResearchJob(id)) : undefined;

  const contentWorker = config.queueMode === 'bullmq' ? startContentWorker((id) => executeContentJob(id)) : undefined;

  const validationWorker = config.queueMode === 'bullmq' ? startValidationWorker((id) => executeValidationJob(id)) : undefined;

  const server = app.listen(config.port, () => logger.info({ port: config.port, queueMode: config.queueMode }, 'RankPilot API listening (docs at /docs)'));

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    clearInterval(ticker);
    server.close();
    await worker?.close();
    await researchWorker?.close();
    await contentWorker?.close();
    await validationWorker?.close();
    await closeQueue();
    await closeResearchQueue();
    await closeContentQueue();
    await closeValidationQueue();
    await services.scrape.close().catch((err) => logger.warn({ err: (err as Error).message }, 'closing the headless browser failed'));
    await closeRedis();
    await disconnectMongo();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
