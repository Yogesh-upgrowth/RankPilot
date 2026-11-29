import type { Model } from 'mongoose';
import { logger } from '../logger';
import { INSTANCE_ID } from './background';

/**
 * Leases make long-running jobs safe on serverless hosts, where the process doing the work can be frozen or killed
 * without warning.
 *
 * Every job document carries `lease: { owner, until }` from the moment it is created. Whoever works on the job holds
 * the lease and renews it every RENEW_EVERY_MS (one batched update per model, see LeaseKeeper). If the process dies,
 * renewals stop and the lease expires within LEASE_TTL_MS. A job that is not finished and has no live lease (expired,
 * released, or missing because older code wrote it) is an orphan: any later reader, cron tick or continuation can take
 * it over atomically (`claim`), so exactly one worker continues it. Owners are unique per claim, so two invocations
 * sharing one warm instance never mistake each other's leases.
 */

export const LEASE_TTL_MS = 90_000;
export const RENEW_EVERY_MS = 30_000;

export interface Lease {
  owner: string;
  until: Date;
}

type AnyModel = Model<any>;

let claimSeq = 0;
/** A fresh lease owned by this process. */
export function newLease(ttlMs = LEASE_TTL_MS): Lease {
  claimSeq += 1;
  return { owner: `${INSTANCE_ID}#${claimSeq}`, until: new Date(Date.now() + ttlMs) };
}

/** An already-expired lease: the job is free to be continued by anyone immediately (used when work hands off). */
export const releasedLease = (): Lease => ({ owner: 'released', until: new Date(0) });

/** Mongo clause: nobody holds the job (no lease, or it expired). */
export const unheldClause = (now = new Date()) => ({ $or: [{ lease: null }, { 'lease.until': { $lt: now } }] });

/** Mongo filter: jobs in one of `statuses` that nobody is working on. */
export const orphanFilter = (statuses: string[], now = new Date()) => ({ status: { $in: statuses }, ...unheldClause(now) });

/** The same test on a document already read. */
export function isUnheld(doc: Record<string, any>, now = Date.now()): boolean {
  const until = (doc.lease as { until?: Date | string } | null | undefined)?.until;
  return !until || new Date(until).getTime() < now;
}

/**
 * Atomically takes a job nobody holds that also matches `filter`. Returns the updated document and the new lease, or
 * null when a live worker holds it, it does not match, or someone else claimed it first.
 */
export async function claim<T = any>(model: AnyModel, id: unknown, filter: Record<string, unknown> = {}, update: { set?: Record<string, unknown>; inc?: Record<string, number> } = {}): Promise<{ doc: T; lease: Lease } | null> {
  const lease = newLease();
  const doc = await model
    .findOneAndUpdate({ _id: id, ...filter, ...unheldClause() }, { $set: { lease, ...(update.set ?? {}) }, ...(update.inc ? { $inc: update.inc } : {}) }, { new: true })
    .lean();
  if (!doc) return null;
  leaseKeeper.hold(model, id, lease);
  return { doc: doc as T, lease };
}

/** True while `lease` is still the one stored on the document (nobody took the job over). */
export async function stillHeld(model: AnyModel, id: unknown, lease: Lease): Promise<boolean> {
  return Boolean(await model.exists({ _id: id, 'lease.owner': lease.owner }));
}

/** Ends this worker's hold. `handOff` leaves an expired lease so the next reader or continuation resumes at once. */
export async function releaseLease(model: AnyModel, id: unknown, lease: Lease, handOff = false, set: Record<string, unknown> = {}): Promise<void> {
  leaseKeeper.drop(model, id);
  await model.updateOne({ _id: id, 'lease.owner': lease.owner }, { $set: { lease: handOff ? releasedLease() : null, ...set } }).catch((err) => logger.warn({ err: (err as Error).message }, 'lease release failed'));
}

/**
 * Renews every lease this process holds, in one update per model, until the job drops it. The timer is unref'd so it
 * never keeps a script or test process alive.
 */
class LeaseKeeper {
  private held = new Map<AnyModel, Map<string, string>>();
  private timer: NodeJS.Timeout | null = null;

  hold(model: AnyModel, id: unknown, lease: Lease): void {
    let m = this.held.get(model);
    if (!m) this.held.set(model, (m = new Map()));
    m.set(String(id), lease.owner);
    if (!this.timer) {
      this.timer = setInterval(() => void this.renew(), RENEW_EVERY_MS);
      this.timer.unref();
    }
  }

  drop(model: AnyModel, id: unknown): void {
    const m = this.held.get(model);
    m?.delete(String(id));
    if (m && !m.size) this.held.delete(model);
    if (!this.held.size && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Visible for tests. */
  async renew(): Promise<void> {
    const until = new Date(Date.now() + LEASE_TTL_MS);
    for (const [model, ids] of this.held) {
      const pairs = [...ids].map(([id, owner]) => ({ _id: id, 'lease.owner': owner }));
      if (!pairs.length) continue;
      await model.updateMany({ $or: pairs }, { $set: { 'lease.until': until } }).catch((err) => logger.warn({ err: (err as Error).message, model: model.modelName }, 'lease renewal failed'));
    }
  }

  get size(): number {
    let n = 0;
    for (const m of this.held.values()) n += m.size;
    return n;
  }
}

export const leaseKeeper = new LeaseKeeper();

/** Creates `doc` already leased to this process and keeps the lease renewed. */
export async function createLeased<T = any>(model: AnyModel, doc: Record<string, unknown>): Promise<{ doc: T; lease: Lease }> {
  const lease = newLease();
  const created = await model.create({ ...doc, lease });
  leaseKeeper.hold(model, created._id, lease);
  return { doc: created.toObject() as T, lease };
}
