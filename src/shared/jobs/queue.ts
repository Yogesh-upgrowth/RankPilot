import mongoose, { Schema, type Model } from 'mongoose';
import { logger } from '../logger';
import { hasTime } from '../runtime/background';
import { leaseKeeper, newLease, unheldClause } from '../runtime/lease';

/**
 * A durable job queue in MongoDB, for work that must happen on a schedule or after an event, whatever the host does:
 * a serverless function that freezes after answering, a container that restarts, two instances running at once.
 *
 *   - enqueue(kind, payload, { key }) is idempotent: one unfinished job per key, so "refresh the inventory of site X
 *     today" can be asked for any number of times and runs once;
 *   - a job is claimed atomically with a lease that this process renews (src/shared/runtime/lease.ts); a job whose
 *     worker died is picked up again when its lease expires;
 *   - failures retry with exponential backoff up to maxAttempts, then the job is "dead" and kept for a person to see;
 *   - a handler that is not ready yet calls ctx.later(ms), which reschedules without counting an attempt;
 *   - drainJobs() runs due jobs until the time budget is spent. The cron tick, the GitHub Actions heartbeat, the
 *     always-on worker (npm run worker) and a long-running server all call it, so the queue moves on any host.
 *
 * Redis is not needed (BullMQ remains only for the older research and content modules).
 */

export type LeanJob = Record<string, any> & { _id: mongoose.Types.ObjectId };

const jobSchema = new Schema(
  {
    kind: { type: String, required: true },
    key: { type: String, required: true },
    /** equals `key` while the job is queued or running, absent once it finished: the unique index allows one open job per key */
    openKey: { type: String },
    payload: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['queued', 'running', 'done', 'dead'], default: 'queued' },
    runAt: { type: Date, default: () => new Date() },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    lease: { type: Schema.Types.Mixed, default: null },
    lastError: { type: String, default: null },
    note: { type: String, default: null },
    result: { type: Schema.Types.Mixed, default: null },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
jobSchema.index({ openKey: 1 }, { unique: true, sparse: true });
jobSchema.index({ status: 1, runAt: 1 });
jobSchema.index({ kind: 1, createdAt: -1 });
// finished jobs are kept 30 days for the status page, then removed
jobSchema.index({ finishedAt: 1 }, { expireAfterSeconds: 30 * 86_400 });

export const Job: Model<LeanJob> = (mongoose.models.RpJob as Model<LeanJob>) || (mongoose.model('RpJob', jobSchema, 'rp_jobs') as unknown as Model<LeanJob>);

export interface JobContext {
  jobId: string;
  attempt: number;
  /** epoch ms by which the handler should return (it may hand the rest to a later job) */
  deadline: number;
  /** reschedule this job `ms` from now without counting an attempt (the thing it waits for is not ready) */
  later(ms: number, note?: string): never;
}

export interface JobDefinition<P = any> {
  kind: string;
  run: (payload: P, ctx: JobContext) => Promise<unknown>;
  /** time the handler needs; a job is not started with less time left */
  reserveMs?: number;
  maxAttempts?: number;
  /** delay before retry `attempt` (1-based); default 1 min, 4 min, 16 min, ... capped at 6 h */
  backoffMs?: (attempt: number) => number;
}

class Later extends Error {
  constructor(public readonly ms: number, public readonly note?: string) {
    super('later');
  }
}

const registry = new Map<string, JobDefinition>();

export function defineJob<P>(def: JobDefinition<P>): void {
  registry.set(def.kind, def as JobDefinition);
}

export const registeredKinds = () => [...registry.keys()];

const defaultBackoff = (attempt: number) => Math.min(6 * 3600_000, 60_000 * 4 ** (attempt - 1));

/** Adds a job unless one with the same key is still queued or running. Returns the open job either way. */
export async function enqueue<P extends Record<string, unknown>>(kind: string, payload: P, opts: { key?: string; runAt?: Date; maxAttempts?: number } = {}): Promise<{ id: string; created: boolean }> {
  const key = opts.key ?? `${kind}:${JSON.stringify(payload)}`.slice(0, 400);
  try {
    const doc = await Job.create({ kind, key, openKey: key, payload, runAt: opts.runAt ?? new Date(), maxAttempts: opts.maxAttempts ?? registry.get(kind)?.maxAttempts ?? 5 });
    return { id: String(doc._id), created: true };
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    const open = (await Job.findOne({ openKey: key }, { _id: 1 }).lean()) as LeanJob | null;
    return { id: open ? String(open._id) : '', created: false };
  }
}

/**
 * Periodic work: adds the job for the current period of `everyMs` (e.g. "today") unless that period's job already exists
 * in any state. Called on every tick; the work runs once per period however many ticks there are.
 */
export async function enqueuePeriodic<P extends Record<string, unknown>>(kind: string, payload: P, opts: { scope: string; everyMs: number; now?: number; offsetMs?: number }): Promise<{ id: string; created: boolean } | null> {
  const now = opts.now ?? Date.now();
  const period = Math.floor((now - (opts.offsetMs ?? 0)) / opts.everyMs);
  const key = `${kind}:${opts.scope}:${period}`.slice(0, 400);
  if (await Job.exists({ key })) return null;
  return enqueue(kind, payload, { key });
}

/** Takes the next due job nobody holds, of a kind this process knows. */
async function claimNext(kinds: string[]): Promise<LeanJob | null> {
  const lease = newLease();
  const now = new Date();
  const doc = (await Job.findOneAndUpdate(
    { status: { $in: ['queued', 'running'] }, kind: { $in: kinds }, runAt: { $lte: now }, ...unheldClause(now) },
    { $set: { status: 'running', lease, startedAt: now }, $inc: { attempts: 1 } },
    { sort: { runAt: 1 }, new: true },
  ).lean()) as LeanJob | null;
  if (doc) leaseKeeper.hold(Job, doc._id, lease);
  return doc;
}

async function finish(job: LeanJob, set: Record<string, unknown>, open: boolean): Promise<void> {
  leaseKeeper.drop(Job, job._id);
  await Job.updateOne({ _id: job._id, 'lease.owner': job.lease?.owner }, { $set: { ...set, lease: null }, ...(open ? {} : { $unset: { openKey: 1 } }) }).catch((err) => logger.warn({ err: (err as Error).message }, 'job state not saved'));
}

export interface DrainResult {
  ran: number;
  done: number;
  retried: number;
  dead: number;
  later: number;
}

/**
 * Runs due jobs one after another until none is due, `max` have run, or the deadline is near. A job that was running
 * when its worker died is claimed again (its attempt counts). Never throws.
 */
export async function drainJobs(opts: { deadline: number; max?: number; kinds?: string[] }): Promise<DrainResult> {
  const out: DrainResult = { ran: 0, done: 0, retried: 0, dead: 0, later: 0 };
  const kinds = (opts.kinds ?? registeredKinds()).filter((k) => registry.has(k));
  if (!kinds.length) return out;
  const max = opts.max ?? 25;
  while (out.ran < max) {
    const minReserve = Math.min(...kinds.map((k) => registry.get(k)!.reserveMs ?? 30_000));
    if (!hasTime(opts.deadline, minReserve)) break;
    let job: LeanJob | null;
    try {
      job = await claimNext(kinds);
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'job claim failed');
      break;
    }
    if (!job) break;
    const def = registry.get(job.kind)!;
    if (!hasTime(opts.deadline, def.reserveMs ?? 30_000)) {
      // not enough time for this one: give it back untouched for the next drain
      await finish(job, { status: 'queued', attempts: Math.max(0, job.attempts - 1) }, true);
      break;
    }
    out.ran++;
    const ctx: JobContext = {
      jobId: String(job._id),
      attempt: job.attempts,
      deadline: opts.deadline,
      later: (ms: number, note?: string) => {
        throw new Later(ms, note);
      },
    };
    try {
      const result = await def.run(job.payload ?? {}, ctx);
      await finish(job, { status: 'done', finishedAt: new Date(), result: result ?? null, lastError: null }, false);
      out.done++;
    } catch (e) {
      if (e instanceof Later) {
        await finish(job, { status: 'queued', runAt: new Date(Date.now() + Math.max(1000, e.ms)), attempts: Math.max(0, job.attempts - 1), note: e.note ?? null }, true);
        out.later++;
        continue;
      }
      const message = (e as Error).message?.slice(0, 500) ?? 'failed';
      if (job.attempts >= (job.maxAttempts ?? def.maxAttempts ?? 5)) {
        await finish(job, { status: 'dead', finishedAt: new Date(), lastError: message }, false);
        logger.warn({ kind: job.kind, key: job.key, err: message }, 'job gave up');
        out.dead++;
      } else {
        await finish(job, { status: 'queued', runAt: new Date(Date.now() + (def.backoffMs ?? defaultBackoff)(job.attempts)), lastError: message }, true);
        out.retried++;
      }
    }
  }
  return out;
}

export interface QueueStats {
  queued: number;
  due: number;
  running: number;
  dead: number;
  recent: { kind: string; key: string; status: string; attempts: number; lastError: string | null; note: string | null; runAt: Date; finishedAt: Date | null }[];
}

export async function queueStats(): Promise<QueueStats> {
  const now = new Date();
  const [queued, due, running, dead, recent] = await Promise.all([
    Job.countDocuments({ status: 'queued' }),
    Job.countDocuments({ status: 'queued', runAt: { $lte: now } }),
    Job.countDocuments({ status: 'running' }),
    Job.countDocuments({ status: 'dead' }),
    Job.find({}, { kind: 1, key: 1, status: 1, attempts: 1, lastError: 1, note: 1, runAt: 1, finishedAt: 1 }).sort({ updatedAt: -1 }).limit(15).lean(),
  ]);
  return { queued, due, running, dead, recent: (recent as LeanJob[]).map((j) => ({ kind: j.kind, key: j.key, status: j.status, attempts: j.attempts, lastError: j.lastError ?? null, note: j.note ?? null, runAt: j.runAt, finishedAt: j.finishedAt ?? null })) };
}

/** Test seam: forget every registered handler. */
export function clearJobRegistry(): void {
  registry.clear();
}
