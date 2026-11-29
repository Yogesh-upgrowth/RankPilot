import { config } from './config';
import { connectMongo, disconnectMongo } from './shared/database';
import { logger } from './shared/logger';
import { runTick } from './modules/system/services/tick';

/**
 * The always-on worker: no HTTP server, only the housekeeping tick (recovery, the loop schedule and cycles, and the
 * job queue) every WORKER_TICK_SECONDS. Run it next to the Vercel web app on any host that keeps a process alive
 * (Render background worker, Railway, Fly.io, a VM): `npm run build && npm run worker`, or the Docker image with
 * `node dist/worker.js`. It needs the same MONGODB_URI and secrets as the web app; it opens no port.
 *
 * Ticks never overlap: the next one starts after the previous one ended. Every action inside claims its work
 * atomically, so running this beside Vercel Cron, the GitHub Actions heartbeat or a second worker is safe.
 */
let stopping = false;

async function loop(): Promise<void> {
  while (!stopping) {
    const started = Date.now();
    try {
      const r = await runTick('worker');
      if (r.errors.length) logger.warn({ errors: r.errors }, 'worker tick had errors');
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'worker tick failed');
    }
    const wait = Math.max(1000, config.worker.tickMs - (Date.now() - started));
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function main() {
  await connectMongo();
  logger.info({ everyMs: config.worker.tickMs }, 'RankPilot worker started');
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker stopping');
    stopping = true;
    await disconnectMongo();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  await loop();
}

main().catch((err) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
