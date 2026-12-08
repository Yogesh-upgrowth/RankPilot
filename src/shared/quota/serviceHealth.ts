import mongoose, { Schema, type Model } from 'mongoose';
import { logger } from '../logger';

/**
 * Which free services are resting after a limit, and how much each was used today. Shared by every server instance
 * through MongoDB (a serverless deployment runs many), with a short in-memory copy so a request costs at most one read.
 * Without a database connection (scripts, unit tests) it works from memory only.
 *
 * Keys look like "ai:groq:openai/gpt-oss-120b" or "serp:serper".
 */
const opts = { versionKey: false } as const;
type Doc = Record<string, unknown>;
const reg = (name: string, schema: Schema): Model<Doc> => (mongoose.models[name] as Model<Doc>) || mongoose.model<Doc>(name, schema);

const restSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    until: { type: Date, required: true },
    reason: { type: String, default: '' },
    at: { type: Date, default: () => new Date() },
  },
  { ...opts, collection: 'service_rest' },
);
export const ServiceRest = reg('ServiceRest', restSchema);

const usageSchema = new Schema(
  {
    key: { type: String, required: true },
    /** UTC day, YYYY-MM-DD */
    day: { type: String, required: true },
    requests: { type: Number, default: 0 },
    failures: { type: Number, default: 0 },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    lastError: { type: String, default: null },
    lastAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { ...opts, collection: 'service_usage' },
);
usageSchema.index({ key: 1, day: 1 }, { unique: true });
usageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const ServiceUsage = reg('ServiceUsage', usageSchema);

const live = () => mongoose.connection.readyState === 1;
export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

const rests = new Map<string, { until: number; reason: string }>();
let loadedAt = 0;
const REFRESH_MS = 15_000;

/** Replaceable in tests. */
export const healthClock = { now: () => Date.now() };

async function refresh(force = false) {
  const now = healthClock.now();
  if (!live() || (!force && now - loadedAt < REFRESH_MS)) return;
  loadedAt = now;
  try {
    const docs = (await ServiceRest.find({ until: { $gt: new Date(now) } }).lean()) as unknown as { key: string; until: Date; reason: string }[];
    for (const [k, v] of rests) if (v.until <= now) rests.delete(k);
    for (const d of docs) {
      const until = new Date(d.until).getTime();
      const mine = rests.get(d.key);
      if (!mine || mine.until < until) rests.set(d.key, { until, reason: d.reason });
    }
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'service rest list not read');
  }
}

/** When the service may be used again (epoch ms) and why it rests; null when it is free to use now. */
export async function restingUntil(key: string): Promise<{ until: number; reason: string } | null> {
  await refresh();
  const r = rests.get(key);
  return r && r.until > healthClock.now() ? r : null;
}

export async function rest(key: string, forMs: number, reason: string): Promise<void> {
  if (forMs <= 0) return;
  const until = healthClock.now() + forMs;
  const mine = rests.get(key);
  if (!mine || mine.until < until) rests.set(key, { until, reason });
  if (!live()) return;
  await ServiceRest.updateOne({ key }, { $max: { until: new Date(until) }, $set: { reason, at: new Date() } }, { upsert: true }).catch((e) => logger.warn({ err: (e as Error).message, key }, 'service rest not saved'));
}

/** Lifts a rest (a key was replaced, or a person asked to try again). */
export async function clearRest(key: string): Promise<void> {
  rests.delete(key);
  if (live()) await ServiceRest.deleteOne({ key }).catch(() => undefined);
}

export async function recordUse(key: string, u: { ok: boolean; inputTokens?: number; outputTokens?: number; error?: string }): Promise<void> {
  if (!live()) return;
  const now = healthClock.now();
  await ServiceUsage.updateOne(
    { key, day: utcDay(now) },
    {
      $inc: { requests: 1, failures: u.ok ? 0 : 1, inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0 },
      $set: { lastAt: new Date(now), ...(u.ok ? {} : { lastError: (u.error ?? '').slice(0, 300) }) },
      $setOnInsert: { expiresAt: new Date(now + 40 * 86_400_000) },
    },
    { upsert: true },
  ).catch((e) => logger.warn({ err: (e as Error).message, key }, 'service usage not saved'));
}

export interface UsageToday {
  requests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  lastError: string | null;
}

/** Today's (UTC) usage and current rest for each key; zeros without a database. */
export async function healthOf(keys: string[]): Promise<Map<string, { today: UsageToday; restingUntil: string | null; reason: string | null }>> {
  await refresh(true);
  const now = healthClock.now();
  const usage = new Map<string, UsageToday>();
  if (live() && keys.length) {
    const docs = (await ServiceUsage.find({ key: { $in: keys }, day: utcDay(now) }).lean().catch(() => [])) as unknown as (UsageToday & { key: string })[];
    for (const d of docs) usage.set(d.key, { requests: d.requests ?? 0, failures: d.failures ?? 0, inputTokens: d.inputTokens ?? 0, outputTokens: d.outputTokens ?? 0, lastError: d.lastError ?? null });
  }
  const out = new Map<string, { today: UsageToday; restingUntil: string | null; reason: string | null }>();
  for (const k of keys) {
    const r = rests.get(k);
    const resting = r && r.until > now ? r : null;
    out.set(k, { today: usage.get(k) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0, lastError: null }, restingUntil: resting ? new Date(resting.until).toISOString() : null, reason: resting?.reason ?? null });
  }
  return out;
}

/** Tests only. */
export function resetServiceHealth() {
  rests.clear();
  loadedAt = 0;
}
