import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BaseProvider, extractJson, InvalidModelOutputError } from '../../../src/modules/content-generation/providers/base';
import { MockProvider } from '../../../src/modules/content-generation/providers/mockProvider';
import { rateLimitWaitMs } from '../../../src/modules/content-generation/providers/openaiProvider';
import { ProviderError, type LLMGenerationResult, type ResponseCache } from '../../../src/modules/content-generation/providers/interfaces';
import { costUsd, UsageTracker } from '../../../src/modules/content-generation/services/llm';
import { config } from '../../../src/config';

const schema = z.object({ answer: z.string().min(1), n: z.number().int() });
const req = (extra: Record<string, unknown> = {}) => ({ task: 'faq_answer' as const, system: 'sys', prompt: 'p', schema, shape: '{"answer": string, "n": int}', context: { question: 'q?', primaryKeyword: 'k' }, ...extra });
const good = JSON.stringify({ answer: 'ok', n: 1 });

describe('extractJson (safe parsing)', () => {
  it('parses plain JSON, fenced JSON and JSON surrounded by prose', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here you go: {"a":{"b":"}"}} thanks')).toEqual({ a: { b: '}' } });
  });
  it('throws on text without JSON', () => {
    expect(() => extractJson('no json here')).toThrow(/not valid JSON/);
  });
});

describe('structured output validation and retries', () => {
  it('returns schema-validated data and counts usage', async () => {
    const p = new MockProvider({ responder: () => good });
    const r = await p.generateStructuredOutput(req());
    expect(r.data).toEqual({ answer: 'ok', n: 1 });
    expect(r.attempts).toBe(1);
    expect(r.usage.inputTokens).toBeGreaterThan(0);
  });

  it('accepts JSON wrapped in code fences', async () => {
    const p = new MockProvider({ responder: () => `\`\`\`json\n${good}\n\`\`\`` });
    expect((await p.generateStructuredOutput(req())).data.answer).toBe('ok');
  });

  it('retries invalid output with a correction prompt and then succeeds', async () => {
    const seen: string[] = [];
    const p = new MockProvider({ responder: (r, n) => { seen.push(r.prompt); return n === 1 ? 'not json at all' : n === 2 ? '{"answer": "", "n": 1.5}' : good; } });
    const r = await p.generateStructuredOutput(req());
    expect(r.attempts).toBe(3);
    expect(seen[1]).toContain('previous reply was rejected');
    expect(seen[2]).toContain('answer');
    // usage accumulates over every attempt
    expect(r.usage.inputTokens).toBeGreaterThan(seen[0].length / 8);
  });

  it('gives up after the strict retry limit and never returns malformed data', async () => {
    const p = new MockProvider({ responder: () => '{"answer": 5}' });
    p.maxStructuredRetries = 2;
    await expect(p.generateStructuredOutput(req())).rejects.toBeInstanceOf(InvalidModelOutputError);
    expect(p.calls.length).toBe(3); // 1 try + 2 corrections, no more
  });

  it('does not retry correction at all when the limit is 0', async () => {
    const p = new MockProvider({ responder: () => 'nope' });
    p.maxStructuredRetries = 0;
    await expect(p.generateStructuredOutput(req())).rejects.toThrow(/after 1 attempt/);
    expect(p.calls.length).toBe(1);
  });
});

describe('transient provider failures', () => {
  it('retries retryable errors with backoff and succeeds', async () => {
    const p = new MockProvider({ transientFailures: 2, responder: () => good });
    p.maxRetries = 2;
    const r = await p.generateStructuredOutput(req());
    expect(r.data.n).toBe(1);
    expect(p.calls.length).toBe(3);
  });

  it('stops after the retry limit', async () => {
    const p = new MockProvider({ transientFailures: 5, responder: () => good });
    p.maxRetries = 1;
    await expect(p.generateText({ task: 'faq_answer', system: 's', prompt: 'p' })).rejects.toBeInstanceOf(ProviderError);
    expect(p.calls.length).toBe(2);
  });

  it('does not retry non-retryable errors', async () => {
    const p = new MockProvider({ alwaysFail: 'bad request' });
    await expect(p.generateText({ task: 'faq_answer', system: 's', prompt: 'p' })).rejects.toThrow('bad request');
    expect(p.calls.length).toBe(1);
  });
});

describe('rate limits (429) that say how long to wait', () => {
  class Limited extends BaseProvider {
    readonly name = 'limited';
    readonly model = 'm';
    calls = 0;
    constructor(private failures: number, private waitMs: number | undefined) {
      super();
    }
    protected async callProvider(): Promise<LLMGenerationResult> {
      this.calls++;
      if (this.calls <= this.failures) throw new ProviderError('OpenAI request failed (429): Rate limit reached', true, 429, this.waitMs);
      return { text: 'ok', provider: 'limited', model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' };
    }
  }
  const ask = (p: Limited) => p.generateText({ task: 'page_draft', system: 's', prompt: 'p' });

  it('waits as asked and retries, even beyond the generic retry limit', async () => {
    const p = new Limited(3, 0);
    p.maxRetries = 0;
    expect((await ask(p)).text).toBe('ok');
    expect(p.calls).toBe(4);
  }, 15000);

  it('does not wait out a limit longer than the cap (e.g. a daily limit)', async () => {
    const p = new Limited(1, 3_600_000);
    p.maxRetries = 0;
    await expect(ask(p)).rejects.toBeInstanceOf(ProviderError);
    expect(p.calls).toBe(1);
  });

  it('falls back to the generic backoff when no wait time is given', async () => {
    const p = new Limited(1, undefined);
    p.maxRetries = 1;
    p.retryBaseDelayMs = 1;
    expect((await ask(p)).text).toBe('ok');
    expect(p.calls).toBe(2);
  });

  it('reads the wait time from the header or from the message text', () => {
    expect(rateLimitWaitMs({ message: 'x', headers: { 'retry-after': '7' } })).toBe(7000);
    expect(rateLimitWaitMs({ message: 'x', headers: new Headers({ 'retry-after': '2' }) })).toBe(2000);
    expect(rateLimitWaitMs({ message: 'Please try again in 10.3875s. Need more tokens?' })).toBe(10388);
    expect(rateLimitWaitMs({ message: 'Please try again in 1m2.5s.' })).toBe(62500);
    expect(rateLimitWaitMs({ message: 'Please try again in 250ms.' })).toBe(250);
    expect(rateLimitWaitMs({ message: 'Too many requests' })).toBeUndefined();
  });
});

describe('response cache', () => {
  const memory = (): ResponseCache & { store: Map<string, any> } => {
    const store = new Map<string, any>();
    return { store, get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v) };
  };

  it('serves identical cacheable requests without calling the provider again, and bypass skips it', async () => {
    const p = new MockProvider({ responder: () => good });
    p.cache = memory();
    const a = await p.generateStructuredOutput(req({ cacheable: true }));
    const b = await p.generateStructuredOutput(req({ cacheable: true }));
    expect(a.fromCache).toBe(false);
    expect(b.fromCache).toBe(true);
    expect(b.usage.inputTokens).toBe(0);
    expect(p.calls.length).toBe(1);
    const c = await p.generateStructuredOutput(req({ cacheable: true, bypassCache: true }));
    expect(c.fromCache).toBe(false);
    expect(p.calls.length).toBe(2);
  });

  it('does not cache requests that are not marked cacheable', async () => {
    const p = new MockProvider({ responder: () => good });
    p.cache = memory();
    await p.generateStructuredOutput(req());
    await p.generateStructuredOutput(req());
    expect(p.calls.length).toBe(2);
  });

  it('ignores a cached payload that no longer matches the schema', async () => {
    const p = new MockProvider({ responder: () => good });
    const cache = memory();
    p.cache = cache;
    await p.generateStructuredOutput(req({ cacheable: true }));
    for (const k of cache.store.keys()) cache.store.set(k, { data: { wrong: true }, model: 'm', provider: 'mock' });
    const again = await p.generateStructuredOutput(req({ cacheable: true }));
    expect(again.fromCache).toBe(false);
  });
});

describe('token usage and cost tracking', () => {
  it('accumulates tokens, counts calls and cache hits, and costs synthetic output at zero', () => {
    const t = new UsageTracker();
    t.record({ usage: { inputTokens: 100, outputTokens: 50 }, fromCache: false, provider: 'mock', model: 'm', attempts: 2 }, true);
    t.record({ usage: { inputTokens: 0, outputTokens: 0 }, fromCache: true, provider: 'mock', model: 'm', attempts: 0 }, true);
    expect(t.usage).toMatchObject({ inputTokens: 100, outputTokens: 50, calls: 2, cacheHits: 1, estimatedCostUsd: 0 });
  });

  it('reports unknown cost (null), never a guess, when no price is configured', () => {
    const c = config.content as any;
    const [i, o] = [c.usdPerMTokInput, c.usdPerMTokOutput];
    c.usdPerMTokInput = undefined;
    c.usdPerMTokOutput = undefined;
    expect(costUsd(1000, 1000, false)).toBeNull();
    const t = new UsageTracker();
    t.record({ usage: { inputTokens: 10, outputTokens: 10 }, fromCache: false, provider: 'openai', model: 'm', attempts: 1 }, false);
    expect(t.usage.estimatedCostUsd).toBeNull();
    c.usdPerMTokInput = 2;
    c.usdPerMTokOutput = 10;
    expect(costUsd(1_000_000, 1_000_000, false)).toBe(12);
    c.usdPerMTokInput = i;
    c.usdPerMTokOutput = o;
  });
});
