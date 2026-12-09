import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { SystemState } from '../../src/modules/system/models';
import { statusDeps } from '../../src/modules/system/services/status';
import { runTick } from '../../src/modules/system/services/tick';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

/**
 * The Setup list of the status page: the one-time tasks of the pull request, by letter, each checked by the server
 * itself. Everything here is the real app and MongoDB; only the AI provider's model list is faked.
 */
type Item = { id: string; title: string; done: boolean; detail: string };

const app = createApp();
let mongod: MongoMemoryServer;
const prev = { content: { ...config.content, groq: { ...config.content.groq } }, aiEgress: config.privacy.aiEgress, fetch: statusDeps.fetch };
const status = async () => {
  const r = await request(app).get('/api/v1/system/status');
  expect(r.status).toBe(200);
  return r.body as { setup: Item[]; schedule: { lastTick: { source: string } | null } };
};
const item = (setup: Item[], title: RegExp) => setup.find((s) => title.test(s.title))!;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_status_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
});
afterAll(async () => {
  Object.assign(config.content, prev.content);
  config.privacy.aiEgress = prev.aiEgress;
  statusDeps.fetch = prev.fetch;
  await disconnectMongo();
  await mongod?.stop();
});

describe('setup list', () => {
  it('letters the one-time tasks and says, for each, what is still to do', async () => {
    const { setup } = await status();
    expect(setup.map((s) => s.id)).toEqual(['A', 'B', 'C', 'C', 'D', 'E', 'E', 'F', 'G', 'H', 'I', 'J', 'K']);
    expect(setup.every((s) => typeof s.done === 'boolean' && s.title && s.detail)).toBe(true);
    // a fresh test server has done none of them
    expect(setup.filter((s) => s.done)).toEqual([]);
  });

  it('sees the heartbeat even right after the daily cron ran', async () => {
    await runTick('heartbeat');
    await runTick('cron');
    const s = await status();
    expect(s.schedule.lastTick?.source).toBe('cron');
    expect(item(s.setup, /heartbeat/)).toMatchObject({ id: 'E', done: true });
    expect(item(s.setup, /heartbeat/).detail).toMatch(/\(heartbeat\)/);
    expect(await SystemState.countDocuments({ key: { $in: ['tick:heartbeat', 'tick:cron'] } })).toBe(2);
  });

  it('counts the Groq key as done only once it works and was replaced through the setup script', async () => {
    config.privacy.aiEgress = true;
    Object.assign(config.content, { provider: 'groq', groq: { ...config.content.groq, apiKey: 'test-key', model: 'model-a', keySetAt: null } });
    statusDeps.fetch = async () => new Response(JSON.stringify({ data: [{ id: 'model-a' }] }), { status: 200 });
    const before = item((await status()).setup, /AI writing/);
    expect(before).toMatchObject({ id: 'A', done: false });
    expect(before.detail).toMatch(/has not been replaced/);
    config.content.groq.keySetAt = '2026-11-29';
    const after = item((await status()).setup, /AI writing/);
    expect(after).toMatchObject({ id: 'A', done: true });
    expect(after.detail).toMatch(/replaced on 2026-11-29/);
    expect(JSON.stringify(await status())).not.toContain('test-key');
  });
});
