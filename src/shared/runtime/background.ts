import crypto from 'node:crypto';
import { getDeadline, waitUntil } from '@vercel/functions';
import { config } from '../../config';
import { logger } from '../logger';

/**
 * Background work that must survive serverless hosting.
 *
 * On Vercel a function invocation may be frozen as soon as its response is sent. `runInBackground` registers the work
 * with `waitUntil`, which keeps the invocation alive until the work settles or the invocation reaches its deadline. In a
 * long-running server (src/server.ts) and in tests the promise simply runs in this process. Work that can outlive one
 * invocation must also checkpoint itself: see `workDeadline` and `src/shared/runtime/lease.ts`.
 */

/** Identifies this process; leases add a per-claim suffix. */
export const INSTANCE_ID = `${process.env.VERCEL_REGION ?? 'local'}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;

const pending = new Set<Promise<void>>();

/** Starts `work` without waiting for it. Errors are logged, never thrown. Returns a promise that settles with the work. */
export function runInBackground(label: string, work: () => Promise<unknown>): Promise<void> {
  const p: Promise<void> = Promise.resolve()
    .then(work)
    .then(
      () => undefined,
      (err) => {
        logger.error({ err, label }, 'background work failed');
      },
    );
  pending.add(p);
  void p.finally(() => pending.delete(p));
  waitUntil(p);
  return p;
}

/** Keeps the invocation alive until an already-running promise settles (for work started by a queue, not by us). */
export function keepAlive(p: Promise<unknown>): void {
  const settled: Promise<void> = p.then(
    () => undefined,
    () => undefined,
  );
  pending.add(settled);
  void settled.finally(() => pending.delete(settled));
  waitUntil(settled);
}

/** Resolves when no background work started by this process is still running (tests and scripts). */
export async function backgroundIdle(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

/** Vercel's ceiling for this project (vercel.json `maxDuration`), used only when the platform gives no deadline. */
const FALLBACK_MAX_DURATION_MS = 300_000;

/** Tests shorten the budget through this seam to exercise hand-offs between invocations. */
export const runtimeTest: { deadline: (() => number) | null } = { deadline: null };

/**
 * The time (epoch ms) by which work in the current invocation must have reached a checkpoint. Infinity outside a
 * serverless platform. Inside a request on Vercel it is the invocation's real deadline minus a safety margin.
 */
export function workDeadline(): number {
  if (runtimeTest.deadline) return runtimeTest.deadline();
  const d = getDeadline();
  if (d) return d.getTime() - config.runtime.deadlineMarginMs;
  if (config.runtime.onVercel) return Date.now() + FALLBACK_MAX_DURATION_MS - config.runtime.deadlineMarginMs;
  return Number.POSITIVE_INFINITY;
}

/** True when at least `ms` remain before `deadline`. */
export const hasTime = (deadline: number, ms: number) => deadline - Date.now() >= ms;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
