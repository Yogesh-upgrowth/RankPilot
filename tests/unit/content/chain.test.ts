import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { config } from '../../../src/config';
import { BaseProvider } from '../../../src/modules/content-generation/providers/base';
import { chainFor, entryBlocker, parseChain, roleOf } from '../../../src/modules/content-generation/providers/chain/spec';
import { chainDeps, ChainProvider, chainStatus, classifyFailure } from '../../../src/modules/content-generation/providers/chainProvider';
import { ProviderError, type LLMGenerationRequest, type LLMGenerationResult } from '../../../src/modules/content-generation/providers/interfaces';
import { OpenAiProvider, rateLimitWaitMs } from '../../../src/modules/content-generation/providers/openaiProvider';
import { healthClock, resetServiceHealth, restingUntil } from '../../../src/shared/quota/serviceHealth';
import { OutOfTime, withDeadline } from '../../../src/shared/runtime/background';

/** A service that fails a set number of times with a given error, then answers. */
class Fake extends BaseProvider {
  readonly name: string;
  readonly model: string;
  calls = 0;
  constructor(id: string, private readonly fail: () => Error | null) {
    super();
    [this.name, this.model] = [id.split(':')[0]!, id.slice(id.indexOf(':') + 1)];
    this.retryBaseDelayMs = 1;
  }
  protected async callProvider(req: LLMGenerationRequest): Promise<LLMGenerationResult> {
    this.calls++;
    const e = this.fail();
    if (e) throw e;
    return { text: JSON.stringify({ by: `${this.name}:${this.model}`, task: req.task }), provider: this.name, model: this.model, usage: { inputTokens: 3, outputTokens: 2 }, finishReason: 'stop' };
  }
}

const saved = { ai: { ...config.ai }, content: { anthropic: { ...config.content.anthropic }, groq: { ...config.content.groq }, openai: { ...config.content.openai } }, egress: config.privacy.aiEgress, build: chainDeps.build };
let fakes: Map<string, Fake>;
let behaviour: Record<string, () => Error | null>;

beforeEach(() => {
  resetServiceHealth();
  fakes = new Map();
  behaviour = {};
  chainDeps.build = (e) => {
    const f = new Fake(e.id, () => (behaviour[e.id] ? behaviour[e.id]!() : null));
    fakes.set(e.id, f);
    return f;
  };
  Object.assign(config.ai, { chainBrain: 'anthropic:big, groq:openai/gpt-oss-120b, gemini:gemma-4-31b-it, openrouter:vendor/model:free, ollama:gemma4:e2b', chainWriter: 'groq:openai/gpt-oss-20b, ollama:gemma4:e2b', freeOnly: true, waitMs: 5000, gemini: { apiKey: 'g', baseUrl: 'x' }, openrouter: { apiKey: 'o', baseUrl: 'x' }, ollama: { apiKey: undefined, baseUrl: 'http://127.0.0.1:1/v1' } });
  config.content.anthropic.apiKey = 'a';
  config.content.groq.apiKey = 'q';
  config.privacy.aiEgress = true;
});
afterEach(() => {
  healthClock.now = () => Date.now();
});
afterAll(() => {
  Object.assign(config.ai, saved.ai);
  Object.assign(config.content.anthropic, saved.content.anthropic);
  Object.assign(config.content.groq, saved.content.groq);
  Object.assign(config.content.openai, saved.content.openai);
  config.privacy.aiEgress = saved.egress;
  chainDeps.build = saved.build;
});

const ask = (task: LLMGenerationRequest['task'] = 'seo_strategy') => new ChainProvider().generateText({ task, system: 's', prompt: 'p' });
const by = async (task?: LLMGenerationRequest['task']) => JSON.parse((await ask(task)).text).by as string;
const limit = (wait?: number, msg = 'Rate limit reached') => () => new ProviderError(`x (429): ${msg}`, true, 429, wait);

describe('chain spec', () => {
  it('reads brand:model pairs, keeps colons and slashes in model names, drops repeats and reports junk', () => {
    const r = parseChain(' groq:openai/gpt-oss-120b, ollama:gemma4:e2b ,nope, groq:openai/gpt-oss-120b, openrouter:a/b:free, mystery:x');
    expect(r.entries.map((e) => e.id)).toEqual(['groq:openai/gpt-oss-120b', 'ollama:gemma4:e2b', 'openrouter:a/b:free']);
    expect(r.entries[1]).toMatchObject({ brand: 'ollama', model: 'gemma4:e2b' });
    expect(r.invalid).toEqual(['nope', 'mystery:x']);
  });

  it('sends writing to the writer chain and planning to the brain chain; no writer chain means the brain chain', () => {
    expect(roleOf('content')).toBe('writer');
    expect(roleOf('page_draft')).toBe('writer');
    expect(roleOf('seo_audit')).toBe('brain');
    expect(roleOf('code_edit')).toBe('brain');
    expect(chainFor('writer')[0]!.id).toBe('groq:openai/gpt-oss-20b');
    config.ai.chainWriter = '';
    expect(chainFor('writer')[0]!.id).toBe('anthropic:big');
  });

  it('refuses anything that can charge money while AI_FREE_ONLY is on, and names the missing key', () => {
    config.content.openai.apiKey = 'k';
    expect(entryBlocker({ brand: 'openai', model: 'm', id: 'openai:m' })).toMatch(/no free tier/);
    expect(entryBlocker({ brand: 'openrouter', model: 'vendor/paid', id: 'openrouter:vendor/paid' })).toMatch(/:free/);
    expect(entryBlocker({ brand: 'openrouter', model: 'vendor/m:free', id: 'x' })).toBeNull();
    config.ai.gemini.apiKey = undefined;
    expect(entryBlocker({ brand: 'gemini', model: 'm', id: 'x' })).toBe('GEMINI_API_KEY is not set');
    config.ai.freeOnly = false;
    expect(entryBlocker({ brand: 'openai', model: 'm', id: 'openai:m' })).toBeNull();
  });
});

describe('fallback', () => {
  it('uses the best service while it works', async () => {
    expect(await by()).toBe('anthropic:big');
    expect(await by('content')).toBe('groq:openai/gpt-oss-20b');
  });

  it('moves to the next service at once on a limit, and leaves the limited one alone until the limit clears', async () => {
    behaviour['anthropic:big'] = limit(90_000);
    expect(await by()).toBe('groq:openai/gpt-oss-120b');
    expect(fakes.get('anthropic:big')!.calls).toBe(1); // no wait, no backoff retry
    expect(await by()).toBe('groq:openai/gpt-oss-120b');
    expect(fakes.get('anthropic:big')!.calls).toBe(1); // resting: not asked again
    const r = await restingUntil('ai:anthropic:big');
    expect(r!.reason).toBe('rate limit');
    const now = Date.now();
    healthClock.now = () => now + 91_000;
    behaviour['anthropic:big'] = () => null;
    expect(await by()).toBe('anthropic:big');
  });

  it('waits out a short limit once on the same service instead of falling to a weaker one', async () => {
    let n = 0;
    behaviour['anthropic:big'] = () => (n++ === 0 ? limit(10)() : null);
    expect(await by()).toBe('anthropic:big');
    expect(fakes.get('anthropic:big')!.calls).toBe(2);
  });

  it('rests a used-up service for hours (credits, rejected key) and a daily limit for an hour', () => {
    expect(classifyFailure(new ProviderError('Anthropic request failed (400): Your credit balance is too low to access the API', false, 400))).toEqual({ reason: 'credits used up', restMs: 6 * 3600_000 });
    expect(classifyFailure(new ProviderError('x (402)', false, 402)).reason).toBe('credits used up');
    expect(classifyFailure(new ProviderError('x (401)', false, 401)).reason).toBe('key rejected');
    expect(classifyFailure(new ProviderError('Rate limit exceeded: free-models-per-day', true, 429))).toEqual({ reason: 'daily free limit reached', restMs: 3600_000 });
    expect(classifyFailure(new ProviderError('Rate limit reached for requests per day (RPD)', true, 429, 420_000))).toEqual({ reason: 'daily limit reached', restMs: 420_000 });
    expect(classifyFailure(new ProviderError('Request too large on tokens per minute', false, 413)).restMs).toBe(0);
    expect(classifyFailure(new ProviderError('down', true, 503)).reason).toBe('service unavailable');
  });

  it('skips services without a key and paid ones, down to the last service', async () => {
    config.content.anthropic.apiKey = undefined;
    config.content.groq.apiKey = undefined;
    config.ai.gemini.apiKey = undefined;
    behaviour['openrouter:vendor/model:free'] = () => new ProviderError('x (402): insufficient credits', false, 402);
    expect(await by()).toBe('ollama:gemma4:e2b');
    expect(fakes.has('anthropic:big')).toBe(false);
  });

  it('when every service rests, says which and when the first is free again', async () => {
    for (const id of parseChain(config.ai.chainBrain).entries.map((e) => e.id)) behaviour[id] = limit(120_000);
    const err = (await ask().catch((e) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(429);
    expect(err.retryable).toBe(true);
    expect(err.retryAfterMs).toBeGreaterThan(100_000);
    expect(err.message).toMatch(/anthropic:big: rate limit; groq:openai\/gpt-oss-120b: rate limit/);
    // the next request does not knock on any of them
    const before = [...fakes.values()].reduce((s, f) => s + f.calls, 0);
    await expect(ask()).rejects.toThrow(/resting until/);
    expect([...fakes.values()].reduce((s, f) => s + f.calls, 0)).toBe(before);
  });

  it('stops asking the other keys of a model once two are refused by the same Groq account', async () => {
    Object.assign(config.content.groq, { keys: ['k1', 'k2', 'k3', 'k4', 'k5'], apiKey: 'k1' });
    config.ai.chainWriter = 'groq:openai/gpt-oss-20b,groq:qwen/qwen3.8-27b';
    const sameAccount = () => new ProviderError('groq request failed (429): Rate limit reached for model `openai/gpt-oss-20b` in organization `org_abc` service tier `on_demand` on tokens per minute (TPM)', true, 429, 20_000);
    for (const id of ['groq:openai/gpt-oss-20b', 'groq:openai/gpt-oss-20b#2', 'groq:openai/gpt-oss-20b#3', 'groq:openai/gpt-oss-20b#4', 'groq:openai/gpt-oss-20b#5']) behaviour[id] = sameAccount;
    expect(await by('page_draft')).toBe('groq:qwen/qwen3.8-27b');
    const asked = [...fakes.entries()].filter(([id]) => id.startsWith('groq:openai/gpt-oss-20b')).reduce((s, [, f]) => s + f.calls, 0);
    expect(asked).toBe(2);
    Object.assign(config.content.groq, { keys: saved.content.groq.keys });
  });

  it('stops at once when the data policy forbids AI, without trying the rest', async () => {
    config.privacy.aiEgress = false;
    await expect(ask()).rejects.toMatchObject({ code: 'AI_EGRESS_OFF' });
    expect([...fakes.values()].reduce((s, f) => s + f.calls, 0)).toBe(0);
  });

  it('validates structured output through the chain', async () => {
    const r = await new ChainProvider().generateStructuredOutput({ task: 'seo_audit', system: 's', prompt: 'p', schema: z.object({ by: z.string(), task: z.string() }), shape: '{}' });
    expect(r.data.by).toBe('anthropic:big');
    expect(r.provider).toBe('anthropic');
  });

  it('reports the chain for the status page', async () => {
    config.ai.gemini.apiKey = undefined;
    behaviour['anthropic:big'] = limit(60_000);
    await ask();
    const s = await chainStatus();
    const brain = s.roles.find((r) => r.role === 'brain')!;
    expect(brain.entries.map((e) => e.id)[0]).toBe('anthropic:big');
    expect(brain.entries[0]!.restingUntil).not.toBeNull();
    expect(brain.entries.find((e) => e.brand === 'gemini')!.blocker).toBe('GEMINI_API_KEY is not set');
    expect(brain.usable).toBe(4);
  });
});

describe('rate-limit wait times of the free services', () => {
  it("reads Gemini's retry hints and OpenRouter's reset time", () => {
    expect(rateLimitWaitMs({ message: 'You exceeded your current quota. Please retry in 23.4s.' })).toBe(23400);
    expect(rateLimitWaitMs({ message: '[{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "41s"}]' })).toBe(41000);
    expect(rateLimitWaitMs({ message: 'x', headers: { 'x-ratelimit-reset': String(1_000_000_060_000) } }, 1_000_000_000_000)).toBe(60_000);
  });
});

describe('OpenAI-compatible services that refuse JSON mode or a system message (e.g. Gemma)', () => {
  let server: http.Server;
  let base = '';
  const bodies: { messages: { role: string }[]; response_format?: unknown; max_tokens?: number; max_completion_tokens?: number }[] = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        const body = JSON.parse(data);
        bodies.push(body);
        res.setHeader('content-type', 'application/json');
        if (body.response_format) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'JSON mode is not enabled for models/gemma-4-31b-it', code: 400 } }));
          return;
        }
        res.end(JSON.stringify({ id: '1', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"ok":true}' } }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('asks again once without them, and keeps it that way', async () => {
    const p = new OpenAiProvider({ apiKey: 'k', model: 'gemma-4-31b-it', baseUrl: base }, { name: 'gemini', keyVar: 'GEMINI_API_KEY', modelVar: 'm' }, { maxTokensParam: 'max_tokens' });
    const r = await p.generateText({ task: 'seo_audit', system: 'be brief', prompt: 'hi', json: true, maxTokens: 50 });
    expect(r.text).toBe('{"ok":true}');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.response_format).toBeDefined();
    expect(bodies[0]!.max_tokens).toBe(50);
    expect(bodies[0]!.max_completion_tokens).toBeUndefined();
    expect(bodies[1]!.response_format).toBeUndefined();
    expect(bodies[1]!.messages.map((m) => m.role)).toEqual(['user']);
    await p.generateText({ task: 'seo_audit', system: 's', prompt: 'again', json: true });
    expect(bodies).toHaveLength(3);
  });
});

describe('the time an invocation has', () => {
  const one = 'groq:openai/gpt-oss-120b';
  const inTime = (ms: number, prompt = 'p') => withDeadline(Date.now() + ms, () => new ChainProvider().generateText({ task: 'seo_strategy', system: 's', prompt }));
  beforeEach(() => Object.assign(config.ai, { chainBrain: one }));

  it('waits for a short limit as often as it takes while there is time, and only once when a person waits', async () => {
    let refused = 5; // each round asks twice: the service itself retries once
    behaviour[one] = () => (refused-- > 0 ? limit(10)() : null);
    await expect(inTime(120_000)).resolves.toMatchObject({ provider: 'groq' });
    expect(fakes.get(one)!.calls).toBe(6);
    refused = 5;
    await expect(ask()).rejects.toThrow(/could answer/);
  }, 20_000);

  it('stops before the time is up instead of being cut off: no service is asked, and none is blamed', async () => {
    await expect(inTime(30_000)).rejects.toBeInstanceOf(OutOfTime);
    expect(fakes.size).toBe(0);
    behaviour[one] = limit(90_000);
    await expect(inTime(120_000)).rejects.toBeInstanceOf(OutOfTime);
    expect(fakes.get(one)!.calls).toBe(1);
  });

  it('does not wait for a limit that lasts hours: the work goes on without that service', async () => {
    behaviour[one] = () => new ProviderError('Rate limit reached for requests per day (RPD)', true, 429, 3 * 3600_000);
    await expect(inTime(120_000)).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/daily limit reached/) });
  });

  it('never asks a model again for what is larger than its limit, and still uses it for less', async () => {
    Object.assign(config.ai, { chainBrain: `groq:small, ${one}` });
    behaviour['groq:small'] = () => new ProviderError('Request too large for model `small` on tokens per minute (TPM): Limit 1000, Requested 1800', true, 429, 60_000);
    const long = 'word '.repeat(1000);
    expect((await inTime(120_000, long)).model).toBe('openai/gpt-oss-120b');
    expect(await restingUntil('ai:groq:small')).toBeNull();
    expect((await inTime(120_000, long)).model).toBe('openai/gpt-oss-120b');
    expect(fakes.get('groq:small')!.calls).toBe(1);
    behaviour['groq:small'] = () => null;
    expect((await inTime(120_000)).model).toBe('small');
  });
});
