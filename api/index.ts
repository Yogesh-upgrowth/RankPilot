import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../src/app';
import { connectMongo } from '../src/shared/database';

// Vercel entry point: wraps the Express app as one serverless function.
// The long-running server (src/server.ts) is not used here: no workers, no listen().
// Run with QUEUE_MODE=inline (there is no Redis worker on Vercel).
let ready: Promise<ReturnType<typeof createApp>> | undefined;

function boot() {
  ready ??= connectMongo()
    .then(() => createApp())
    .catch((err) => {
      ready = undefined; // retry on the next request instead of caching the failure
      throw err;
    });
  return ready;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const app = await boot();
    app(req, res);
  } catch (err) {
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'DB_UNAVAILABLE', message: 'Could not connect to the database. Check MONGODB_URI.' } }));
    console.error('startup failed', (err as Error).message);
  }
}
