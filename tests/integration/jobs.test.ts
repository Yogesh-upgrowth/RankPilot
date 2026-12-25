import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectMongo, disconnectMongo } from '../../src/shared/database';
import { Job, defineJob, drainJobs, enqueue, enqueuePeriodic, queueStats } from '../../src/shared/jobs/queue';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

/** The durable job queue against a real MongoDB: idempotent enqueue, retries, reschedule, dead jobs, orphans. */
let mongod: MongoMemoryServer;
const ran: string[] = [];
let failTimes = 0;
let laterOnce = true;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_jobs_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  defineJob<{ n: number }>({ kind: 'test.ok', reserveMs: 0, run: async ({ n }) => { ran.push(`ok:${n}`); return { doubled: n * 2 }; } });
  defineJob({ kind: 'test.flaky', reserveMs: 0, maxAttempts: 3, backoffMs: () => 0, run: async () => { if (failTimes-- > 0) throw new Error('boom'); ran.push('flaky'); } });
  defineJob({ kind: 'test.later', reserveMs: 0, run: async (_p, ctx) => { if (laterOnce) { laterOnce = false; ctx.later(0, 'not ready'); } ran.push('later'); } });
  defineJob({ kind: 'test.dead', reserveMs: 0, maxAttempts: 2, backoffMs: () => 0, run: async () => { throw new Error('always'); } });
});
afterAll(async () => {
  await disconnectMongo();
  await mongod?.stop();
});
beforeEach(async () => {
  ran.length = 0;
  await Job.deleteMany({});
});
const soon = () => Date.now() + 60_000;

describe('durable job queue', () => {
  it('enqueues one open job per key, runs it once and keeps the result', async () => {
    const a = await enqueue('test.ok', { n: 2 }, { key: 'same' });
    const b = await enqueue('test.ok', { n: 2 }, { key: 'same' });
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false });
    const r = await drainJobs({ deadline: soon() });
    expect(r).toMatchObject({ ran: 1, done: 1 });
    expect(ran).toEqual(['ok:2']);
    const doc = await Job.findById(a.id).lean();
    expect(doc).toMatchObject({ status: 'done', result: { doubled: 4 }, attempts: 1 });
    expect(doc!.openKey).toBeUndefined();
    // the key is free again once the job finished
    expect((await enqueue('test.ok', { n: 2 }, { key: 'same' })).created).toBe(true);
  });
  it('retries with backoff, and gives up after maxAttempts', async () => {
    failTimes = 1;
    await enqueue('test.flaky', {}, { key: 'f' });
    expect(await drainJobs({ deadline: soon() })).toMatchObject({ retried: 1, done: 1 });
    expect(ran).toEqual(['flaky']);
    const dead = await enqueue('test.dead', {}, { key: 'd' });
    const r = await drainJobs({ deadline: soon() });
    expect(r).toMatchObject({ retried: 1, dead: 1 });
    expect(await Job.findById(dead.id).lean()).toMatchObject({ status: 'dead', lastError: 'always', attempts: 2 });
    expect((await queueStats()).dead).toBe(1);
  });
  it('reschedules a job that is not ready without counting an attempt (and never re-runs it in a hot loop)', async () => {
    const j = await enqueue('test.later', {}, { key: 'l' });
    const r = await drainJobs({ deadline: soon() });
    expect(r).toMatchObject({ later: 1, done: 0 });
    expect(await Job.findById(j.id).lean()).toMatchObject({ status: 'queued', attempts: 0, note: 'not ready' });
    await Job.updateOne({ _id: j.id }, { $set: { runAt: new Date(Date.now() - 1000) } }); // its time has come
    expect(await drainJobs({ deadline: soon() })).toMatchObject({ done: 1 });
    expect(await Job.findById(j.id).lean()).toMatchObject({ status: 'done', attempts: 1 });
  });
  it('takes over a job whose worker died (its lease expired)', async () => {
    const j = await enqueue('test.ok', { n: 7 }, { key: 'orphan' });
    await Job.updateOne({ _id: j.id }, { $set: { status: 'running', lease: { owner: 'dead-instance#1', until: new Date(Date.now() - 1000) }, attempts: 1 } });
    await drainJobs({ deadline: soon() });
    expect(ran).toEqual(['ok:7']);
    expect(await Job.findById(j.id).lean()).toMatchObject({ status: 'done', attempts: 2 });
  });
  it('adds periodic work once per period however many ticks ask', async () => {
    const now = Date.parse('2026-11-29T10:00:00Z');
    const first = await enqueuePeriodic('test.ok', { n: 1 }, { scope: 'site', everyMs: 86_400_000, now });
    await drainJobs({ deadline: soon() });
    const again = await enqueuePeriodic('test.ok', { n: 1 }, { scope: 'site', everyMs: 86_400_000, now: now + 3600_000 });
    const tomorrow = await enqueuePeriodic('test.ok', { n: 1 }, { scope: 'site', everyMs: 86_400_000, now: now + 86_400_000 });
    expect(first?.created).toBe(true);
    expect(again).toBeNull();
    expect(tomorrow?.created).toBe(true);
  });
  it('does not start a job without the time it needs', async () => {
    await enqueue('test.ok', { n: 3 }, { key: 'late' });
    expect(await drainJobs({ deadline: Date.now() - 1 })).toMatchObject({ ran: 0 });
    expect(await Job.countDocuments({ status: 'queued' })).toBe(1);
  });
  it('a long job at the front that no longer fits does not hold up the short ones behind it', async () => {
    defineJob({ kind: 'test.long', reserveMs: 150_000, run: async () => void ran.push('long') });
    const long = await enqueue('test.long', {}, { key: 'long', runAt: new Date(Date.now() - 60_000) });
    await enqueue('test.ok', { n: 4 }, { key: 'short' });
    expect(await drainJobs({ deadline: soon() })).toMatchObject({ ran: 1, done: 1 });
    expect(ran).toEqual(['ok:4']);
    expect(await Job.findById(long.id).lean()).toMatchObject({ status: 'queued', attempts: 0 }); // untouched, still first in line
    await drainJobs({ deadline: Date.now() + 200_000 });
    expect(ran).toEqual(['ok:4', 'long']);
  });
});
