import crypto from 'node:crypto';
import type { Request } from 'express';
import { config } from '../../config';
import { logger } from '../logger';

/**
 * Continuations let one long job span several serverless invocations. When a job nears its invocation deadline it
 * checkpoints, releases its lease and asks this same deployment (over HTTPS, authenticated with CRON_SECRET) to carry on
 * in a fresh invocation. If the request cannot be made, nothing is lost: the job is left unheld and the next reader,
 * cron tick or manual resume picks it up.
 */

export type ContinuationKind = 'autopilot' | 'cycle' | 'benchmark';

/** The address of this deployment, plus any header needed to pass Vercel deployment protection. Null when unknown. */
export function selfTarget(): { baseUrl: string; headers: Record<string, string> } | null {
  const r = config.runtime;
  const headers: Record<string, string> = {};
  if (r.bypassSecret) headers['x-vercel-protection-bypass'] = r.bypassSecret;
  // A preview must continue on itself (its own code and settings), which is protected unless a bypass secret exists.
  if (r.vercelEnv === 'preview') return r.vercelUrl && r.bypassSecret ? { baseUrl: `https://${r.vercelUrl}`, headers } : null;
  const pub = config.github.publicBaseUrl;
  if (pub && !/^http:\/\/localhost[:/]/.test(pub)) return { baseUrl: pub, headers };
  if (r.productionHost) return { baseUrl: `https://${r.productionHost}`, headers };
  return null;
}

/** Replaceable in tests, which run the continuation in-process instead of over the network. */
export const continuationDeps = {
  send: async (kind: ContinuationKind, id: string): Promise<boolean> => {
    const target = selfTarget();
    const secret = config.auth.cronSecret;
    if (!target || !secret) {
      logger.warn({ kind, id, reason: !secret ? 'CRON_SECRET is not set' : 'the public address is unknown' }, 'cannot request a continuation; the job waits for the next reader or cron tick');
      return false;
    }
    try {
      const res = await fetch(`${target.baseUrl}/api/v1/internal/continue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}`, ...target.headers },
        body: JSON.stringify({ kind, id }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) logger.warn({ kind, id, status: res.status }, 'continuation request was refused');
      return res.ok;
    } catch (err) {
      logger.warn({ kind, id, err: (err as Error).message }, 'continuation request failed');
      return false;
    }
  },
};

/** Asks a fresh invocation to continue the job. Never throws. */
export function requestContinuation(kind: ContinuationKind, id: string): Promise<boolean> {
  return continuationDeps.send(kind, id).catch(() => false);
}

const digest = (s: string) => crypto.createHash('sha256').update(s).digest();

/** True when the request carries `Authorization: Bearer <CRON_SECRET>` (constant-time comparison). */
export function hasCronSecret(req: Request): boolean {
  const secret = config.auth.cronSecret;
  if (!secret) return false;
  const got = (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
  return got.length > 0 && crypto.timingSafeEqual(digest(got), digest(secret));
}
