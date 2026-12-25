import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { OutOfTime, backgroundIdle, hasTime, msLeft, needTime, runInBackground, runtimeTest, withDeadline, workDeadline } from '../../../src/shared/runtime/background';
import { hasCronSecret, selfTarget } from '../../../src/shared/runtime/continuation';
import { isUnheld, newLease, orphanFilter, releasedLease } from '../../../src/shared/runtime/lease';

const savedRuntime = { ...config.runtime };
const savedBase = config.github.publicBaseUrl;
const savedCron = config.auth.cronSecret;
afterEach(() => {
  Object.assign(config.runtime, savedRuntime);
  config.github.publicBaseUrl = savedBase;
  config.auth.cronSecret = savedCron;
  runtimeTest.deadline = null;
});

describe('deadlines', () => {
  it('has no deadline off a serverless platform, and a margin-adjusted one on Vercel without a request deadline', () => {
    config.runtime.onVercel = false;
    expect(workDeadline()).toBe(Number.POSITIVE_INFINITY);
    config.runtime.onVercel = true;
    config.runtime.deadlineMarginMs = 25_000;
    const d = workDeadline();
    expect(d - Date.now()).toBeGreaterThan(270_000);
    expect(d - Date.now()).toBeLessThanOrEqual(275_000);
  });
  it('can be shortened by tests, and hasTime compares the remaining budget', () => {
    runtimeTest.deadline = () => Date.now() + 1000;
    expect(hasTime(workDeadline(), 500)).toBe(true);
    expect(hasTime(workDeadline(), 5000)).toBe(false);
    expect(hasTime(Number.POSITIVE_INFINITY, 1e12)).toBe(true);
  });
});

describe('background work', () => {
  it('runs after the caller returns, never throws to it, and can be awaited in tests', async () => {
    const order: string[] = [];
    void runInBackground('a', async () => { order.push('work'); });
    void runInBackground('b', async () => { throw new Error('boom'); });
    order.push('caller');
    await backgroundIdle();
    expect(order).toEqual(['caller', 'work']);
  });
});

describe('continuations', () => {
  it('continue a preview only on itself, and only with a protection bypass secret', () => {
    Object.assign(config.runtime, { vercelEnv: 'preview', vercelUrl: 'rankpilot-abc.vercel.app', bypassSecret: undefined });
    expect(selfTarget()).toBeNull();
    config.runtime.bypassSecret = 'bypass';
    expect(selfTarget()).toEqual({ baseUrl: 'https://rankpilot-abc.vercel.app', headers: { 'x-vercel-protection-bypass': 'bypass' } });
  });
  it('continue production on the public address, else the production host, else nowhere', () => {
    Object.assign(config.runtime, { vercelEnv: 'production', bypassSecret: undefined, productionHost: 'rankpilot-inky.vercel.app' });
    config.github.publicBaseUrl = 'https://rp.example';
    expect(selfTarget()!.baseUrl).toBe('https://rp.example');
    config.github.publicBaseUrl = 'http://localhost:3000';
    expect(selfTarget()!.baseUrl).toBe('https://rankpilot-inky.vercel.app');
    config.runtime.productionHost = undefined;
    expect(selfTarget()).toBeNull();
  });
  it('authenticate with CRON_SECRET only, compared in constant time', () => {
    const req = (auth?: string) => ({ header: (n: string) => (n === 'authorization' ? auth : undefined) }) as never;
    config.auth.cronSecret = undefined;
    expect(hasCronSecret(req('Bearer anything'))).toBe(false);
    config.auth.cronSecret = 's3cret';
    expect(hasCronSecret(req('Bearer s3cret'))).toBe(true);
    expect(hasCronSecret(req('s3cret'))).toBe(true);
    expect(hasCronSecret(req('Bearer s3cret2'))).toBe(false);
    expect(hasCronSecret(req(undefined))).toBe(false);
  });
});

describe('leases', () => {
  it('are unique per claim, and an expired, released or missing lease means nobody holds the job', () => {
    const a = newLease(), b = newLease();
    expect(a.owner).not.toBe(b.owner);
    expect(isUnheld({ lease: a })).toBe(false);
    expect(isUnheld({ lease: releasedLease() })).toBe(true);
    expect(isUnheld({ lease: { owner: 'x', until: new Date(Date.now() - 1) } })).toBe(true);
    expect(isUnheld({ lease: null })).toBe(true);
    expect(isUnheld({})).toBe(true);
  });
  it('select orphans as unfinished jobs with no live lease', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(orphanFilter(['queued', 'running'], now)).toEqual({ status: { $in: ['queued', 'running'] }, $or: [{ lease: null }, { 'lease.until': { $lt: now } }] });
  });
});

describe('work that can be carried on', () => {
  it('knows how much time is left, everywhere it goes, and stops by itself', async () => {
    expect(msLeft()).toBeNull();
    expect(() => needTime(1_000_000)).not.toThrow();
    await withDeadline(Date.now() + 10_000, async () => {
      await new Promise((r) => setTimeout(r, 5));
      expect(msLeft()).toBeGreaterThan(9_000);
      expect(() => needTime(5_000)).not.toThrow();
      expect(() => needTime(20_000)).toThrow(OutOfTime);
      // what it starts in the background has a time of its own
      let inside: number | null = -1;
      void runInBackground('t', async () => {
        inside = msLeft();
      });
      await backgroundIdle();
      expect(inside).toBeNull();
    });
    expect(msLeft()).toBeNull();
  });
});
